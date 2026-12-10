/**
 * SSR render against a real database: a compiled UI page whose Router query reads PostgreSQL renders
 * through the host bootstrap route, the default render port and the host's query snapshot
 * producer. A query source that attempts a write during SSR is refused by the read-only snapshot
 * and the table is unchanged.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

import { createMemoryJournal, mintInvocationId } from "@karst/server-operation/host";
import { UI_NATIVE_FRAME_ROOT_ID_V1, type UiDeliveryFrameV1 } from "@karst/atlas";
import { afterEach, describe, expect, test } from "vitest";

import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import {
  ServerHost,
  querySnapshotAttemptForHost,
  querySnapshotFaultForHost,
  querySnapshotProducerForHost,
  type HostConfig,
} from "../src/host.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import {
  createOperationInvocationService,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import { createServerOperationRuntime } from "../src/server-operation-runtime.js";
import {
  UI_BOOTSTRAP_PATHS_V1,
  UI_BOOTSTRAP_RENDER_DEADLINE_MS,
  type UiBootstrapAttemptIdV1,
  type UiBootstrapFrameV1,
} from "../src/ui-bootstrap-protocol.js";
import { readUiBootstrapTestAnswer } from "./ui-bootstrap-answer-support.js";
import { UiBootstrapLease } from "../src/ui-bootstrap-lease.js";
import type { UiBootstrapHost } from "../src/ui-bootstrap.js";
import { UiFrameDeliveryHost } from "../src/ui-frame-delivery.js";
import type { PinnedVersion } from "../src/serving-state.js";
import { CHANGE_JOURNAL_TEST_DDL } from "./fixtures/physical-change-journal.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";
import { buildUiArtifact, UI_RENDER_PINS, UI_RENDER_TENANT } from "./ui-render-worker-support.js";

const TOKEN = "ui-render-database-bearer-000";
const TASK_ID = "00000000-0000-8000-8000-000000000001";
const TASK_DDL = `
  create table public.task (
    id uuid constraint task_pkey primary key,
    title text
  );
`;
/**
 * A write the compiler cannot see: the admitted query is a plain drizzle select, and one selected
 * column calls this function, which inserts. The compiler refuses a visible write in a query
 * source (KST_ROUTER_QUERY_SOURCE_INVALID `effectful`, also for nested "use server" calls and `drizzle.execute`), so only
 * the database's read-only snapshot stands between this render read and a write.
 */
const PROBE_WRITE_DDL = `
  create function public.karst_probe_write() returns text language plpgsql as $$
  begin
    insert into public.task (id, title) values (gen_random_uuid(), 'written-during-ssr');
    return 'wrote';
  end $$;
`;
const READ_ONLY_BEGIN = "begin isolation level repeatable read read only";
const BUDGETS = {
  allocPerRequest: 20_000,
  residueDeadlineMs: 5_000,
} as const;

const hosts: ServerHost[] = [];
const roots: string[] = [];
const databases: PostgresTestDatabase[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  for (const database of databases.splice(0)) await database.close().catch(() => undefined);
});

const attempt = (fill: string): UiBootstrapAttemptIdV1 =>
  `pba1_${fill.repeat(32)}` as UiBootstrapAttemptIdV1;

/** The document's hydration records as the browser's `_$HY.r` receives them (plain data). */
function hydrationRecords(html: string): Record<string, unknown> {
  // Streamed chunks also carry Solid's swap scripts; with no DOM they find no placeholder.
  // rc.15 fragment scripts also register document load/error listeners for asset tracking.
  const context: Record<string, unknown> = {
    _$HY: { r: {} },
    document: { getElementById: () => null, addEventListener: () => undefined },
  };
  context.self = context;
  for (const match of html.matchAll(/<script>([\s\S]*?)<\/script>/gu))
    runInNewContext(match[1]!, context);
  const records: Record<string, unknown> = {};
  for (const [key, value] of Object.entries((context._$HY as { r: Record<string, unknown> }).r)) {
    const settled = value as { s?: unknown; v?: unknown } | null;
    const plain =
      settled !== null && typeof settled === "object" && "then" in settled && settled.s === 1
        ? settled.v
        : value;
    records[key] = plain === undefined ? undefined : (JSON.parse(JSON.stringify(plain)) as unknown);
  }
  return records;
}

const SCHEMA = {
  path: "app/schema.ts",
  source:
    'import { collection } from "karst/db";\nexport const Task = collection("task", { title: { type: "text", required: true } });\n',
};
const PAGE = {
  path: "app/main.tsx",
  source: `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
import { selectTask } from "./load";
const tasks = query(selectTask, "tasks");
export function Tasks() { const rows = createMemo(() => tasks("alpha")); return <p id="tasks">{rows()}</p>; }
export default function App() { return <main><Loading fallback={<i>wait</i>}><Tasks /></Loading></main>; }`,
};
const loader = (column: string) => ({
  path: "app/load.tsx",
  source: `"use esm";
import { GET } from "@solidjs/web/server-functions";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
export const selectTask = GET(async (title: string): Promise<string> => {
  "use server";
  const rows = await drizzle.select({ title: task.title, probe: ${column} })
    .from(task).where(eq(task.title, title));
  return rows.map((row) => "row " + row.title + ":" + String(row.probe)).join(",");
});
`,
});
/** A plain read: the probe column is a constant. */
const SELECT_PAGE = [PAGE, loader("sql.raw(\"'read'\")"), SCHEMA];
/** The same admitted read-shaped query, whose select calls a function that inserts. */
const WRITE_PAGE = [PAGE, loader('sql.raw("public.karst_probe_write()")'), SCHEMA];

/** The same read inside `transaction`, which a read snapshot runs without a boundary. */
const GROUPED_WRITE_PAGE = [
  PAGE,
  {
    path: "app/load.tsx",
    source: `"use esm";
import { GET } from "@solidjs/web/server-functions";
import { eq, sql } from "drizzle-orm";
import { drizzle, transaction } from "karst/db";
import { task } from "karst/db/schema";
export const selectTask = GET(async (title: string): Promise<string> => {
  "use server";
  const rows = await transaction(async () =>
    drizzle.select({ title: task.title, probe: sql.raw("public.karst_probe_write()") })
      .from(task).where(eq(task.title, title)),
  );
  return rows.map((row) => "row " + row.title + ":" + String(row.probe)).join(",");
});
`,
  },
  SCHEMA,
];

/**
 * A query source that writes through `create`: with effects analysis on, publication refuses it
 * (KST_ROUTER_QUERY_SOURCE_INVALID `effectful`); with it off, the Worker refuses the write at run time.
 */
const CREATE_PAGE = [
  PAGE,
  {
    path: "app/load.tsx",
    source: `import { GET } from "@solidjs/web/server-functions";
import { create } from "karst/db";
export const selectTask = GET(async (title: string): Promise<string> => {
  "use server";
  await create({ collection: "task", data: { title: "written-during-ssr" } });
  return title;
});
`,
  },
  SCHEMA,
];

/**
 * A page with two independent queries. `slow` blocks on a real Postgres advisory-lock wait (the
 * test holds the lock in its own transaction); `fast` has nothing to wait on. `fast`'s
 * binding must survive the normal pending-attachment grace while `slow` keeps the whole buffered
 * render (and so the whole document) from completing.
 */
const TWO_QUERY_LOCK_KEY = 482_910;
const TWO_QUERY_PAGE = [
  {
    path: "app/main.tsx",
    source: `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
import { selectFast, selectSlow } from "./load";
const fast = query(selectFast, "fast");
const slow = query(selectSlow, "slow");
export function Fast() { const value = createMemo(() => fast("alpha")); return <p id="fast">{value()}</p>; }
export function Slow() { const value = createMemo(() => slow("alpha")); return <p id="slow">{value()}</p>; }
export default function App() { return <main><Loading fallback={<i>wait</i>}><Fast /><Slow /></Loading></main>; }`,
  },
  {
    path: "app/load.tsx",
    source: `"use esm";
import { GET } from "@solidjs/web/server-functions";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
export const selectFast = GET(async (title: string): Promise<string> => {
  "use server";
  const rows = await drizzle.select({ title: task.title }).from(task).where(eq(task.title, title));
  return "fast " + rows.map((row) => row.title).join(",");
});
export const selectSlow = GET(async (title: string): Promise<string> => {
  "use server";
  const rows = await drizzle.select({ title: task.title, gate: sql.raw("(select pg_advisory_xact_lock(${TWO_QUERY_LOCK_KEY}))") })
    .from(task).where(eq(task.title, title));
  return "slow " + rows.map((row) => row.title).join(",");
});
`,
  },
  SCHEMA,
];

/** The transaction around the statements that contain `marker`: its opening and closing SQL. */
function snapshotOf(statements: readonly string[], marker: string) {
  const at = statements.flatMap((statement, index) => (statement.includes(marker) ? [index] : []));
  const last = at.at(-1) ?? -1;
  const begin = statements
    .slice(0, last + 1)
    .map((statement) => statement.startsWith("begin"))
    .lastIndexOf(true);
  const end = statements
    .slice(last + 1)
    .findIndex((statement) => statement === "commit" || statement === "rollback");
  return {
    selects: at.length,
    readOnly: begin >= 0 && statements[begin] === READ_ONLY_BEGIN,
    committed: end >= 0 && statements[last + 1 + end] === "commit",
  };
}

async function unusedLoopbackPort(): Promise<number> {
  const reservation = createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", resolve);
  });
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) =>
    reservation.close((error) => (error === undefined ? resolve() : reject(error))),
  );
  return port;
}

/** Records every operation-invocation request, then forwards to the real service. */
function recordingService(): {
  readonly service: OperationInvocationService;
  readonly requests: unknown[];
  bind(target: OperationInvocationService): void;
} {
  let target: OperationInvocationService | undefined;
  const requests: unknown[] = [];
  return {
    requests,
    service: {
      invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
      owns: (serverReferenceId, pinned) => target?.owns(serverReferenceId, pinned) ?? false,
      invoke(...args) {
        requests.push(args[0]);
        if (target === undefined) throw new Error("invocation service is not bound");
        return target.invoke(...args);
      },
    },
    bind(next) {
      target = next;
    },
  };
}

async function openDatabaseHost(
  sources: typeof SELECT_PAGE,
  extra: Partial<HostConfig> = {},
  s4 = false,
  effectsAnalysis?: false,
) {
  const database = await openPostgresTestDatabase();
  databases.push(database);
  await database.exec(CHANGE_JOURNAL_TEST_DDL);
  await database.exec(TASK_DDL);
  await database.exec(PROBE_WRITE_DDL);
  await database.query("insert into public.task (id, title) values ($1, 'alpha')", [TASK_ID]);
  const sql: string[] = [];

  const { published } = await buildUiArtifact(sources, s4, false, undefined, effectsAnalysis);
  const root = await mkdtemp(join(tmpdir(), "karst-ui-render-database-"));
  roots.push(root);
  await new FsArtifactStore(root).publish(published);
  const listenPort = await unusedLoopbackPort();
  const origin = `http://127.0.0.1:${listenPort}`;
  const perimeter = validateAnonymousPerimeterConfig({
    localAppId: `local-app:${UI_RENDER_TENANT}`,
    bindAddress: "127.0.0.1",
    advertisedBaseUrl: origin,
    origin,
    cors: { kind: "none" },
    zeroVehicle: "none",
  });
  if ("refusal" in perimeter) throw new Error(perimeter.refusal.message);
  const invocation = recordingService();
  // No `uiRenderPort`: the host's default production port renders in the module-executor Worker.
  const host = new ServerHost({
    tenantId: UI_RENDER_TENANT,
    artifactRoot: root,
    port: listenPort,
    authToken: TOKEN,
    anonymousPerimeter: perimeter.ok,
    anonymousPerimeterRecordSink: () => undefined,
    pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
    budgets: BUDGETS,
    enableUiPlanBinding: true,
    artifactPins: UI_RENDER_PINS,
    runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    applicationDatabasePort: database.port((statement) => {
      sql.push(statement);
    }),
    operationInvocation: invocation.service,
    ...extra,
  });
  hosts.push(host);
  let next = 0;
  invocation.bind(
    createOperationInvocationService({
      serving: host.operationServingAuthority(),
      runtime: createServerOperationRuntime({
        tenantId: UI_RENDER_TENANT,
        serving: host.operationServingAuthority(),
        querySnapshotAttemptFor: (releaseImageId) =>
          querySnapshotAttemptForHost(host, releaseImageId),
        querySnapshotFaultFor: (releaseImageId) => querySnapshotFaultForHost(host, releaseImageId),
        sessionStore: { currentSession: () => host.anonymousSessionIncarnation() },
        invocationStore: { currentHandle: () => undefined },
        journal: createMemoryJournal(),
        budgets: BUDGETS,
        mintInvocationId: () => mintInvocationId(`inv:ui-render-database:${++next}`),
      }),
    }),
  );
  await host.listen();
  await host.activate(published.v);
  const releaseImageId = await releaseImageIdOfArtifact(published);

  const open = async (
    id: UiBootstrapAttemptIdV1,
    onFrame?: (frame: UiBootstrapFrameV1) => void,
  ) => {
    const response = await fetch(`http://127.0.0.1:${host.port()}${UI_BOOTSTRAP_PATHS_V1.open}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({
        revision: 1,
        kind: "open",
        attemptId: id,
        versionId: published.v,
        url: `${origin}/`,
        reserved: false,
        renderBudgetMs: UI_BOOTSTRAP_RENDER_DEADLINE_MS,
      }),
    });
    expect(response.status).toBe(200);
    return readUiBootstrapTestAnswer(response, id, onFrame);
  };
  const titles = async () =>
    (
      await database.query<{ title: string }>("select title from public.task order by title")
    ).rows.map((row) => row.title);
  return { host, database, sql, invocation, releaseImageId, open, titles };
}

/** A levelled mount at `/projects/7/tasks` over `opened`'s routed image, driven through its host. */
function routedDelivery(opened: Awaited<ReturnType<typeof openDatabaseHost>>, fill: string) {
  const serving = opened.host.operationServingAuthority();
  const pin = (): PinnedVersion => serving.pin();
  const pinned = pin();
  const plan = pinned.selected!.uiPlan!.plan;
  const routeOf = (name: string) => {
    const site = plan.sites.find((row) => row.server?.declarationSlot === `app/main.tsx#${name}`)!;
    expect(site.placement).toBe("server");
    return plan.routes!.find(
      (route) => JSON.stringify(route.component) === JSON.stringify(site.site),
    )!.routeId;
  };
  const created = UiBootstrapLease.create({
    attemptId: attempt(fill),
    versionId: pinned.v,
    ordinal: 1,
    pinned,
    tenantId: UI_RENDER_TENANT,
    session: opened.host.anonymousSessionIncarnation(),
    me: null,
    scopeSource: { kind: "operations", pins: UI_RENDER_PINS },
    state: "open",
    ports: { pinImage: pin, retainPending: () => () => undefined },
  });
  if (!created.ok) throw new Error("lease fixture refused");
  const origin = `http://127.0.0.1:${opened.host.port()}`;
  const delivery = new UiFrameDeliveryHost({
    tenantId: UI_RENDER_TENANT,
    bootstrap: {
      mountedDocument: () => ({
        lease: created.lease,
        url: `${origin}/projects/7/tasks`,
        route: { pathname: "/projects/7/tasks", search: "", routeId: routeOf("Tasks") },
      }),
    } as unknown as UiBootstrapHost,
    serving: { pinImage: pin, releaseImageIdFor: () => opened.releaseImageId },
    scopeSource: () => ({ kind: "operations", pins: UI_RENDER_PINS }),
    retainPending: () => () => undefined,
    renderPort: opened.host.uiRenderWorkerPort(),
    // As the host does: the journal head accepted before rendering, from a fresh snapshot.
    acceptHead: async (selected) => {
      await querySnapshotProducerForHost(opened.host, selected.releaseImageId)!.initialize();
      const captured = await querySnapshotAttemptForHost(
        opened.host,
        selected.releaseImageId,
      )!.transactQuerySnapshotAttempt(async (ops) => {
        await ops.readHead();
        return null;
      });
      return captured.head!;
    },
  });
  const attached = delivery.attach({
    revision: 1,
    kind: "attach",
    browserClientId: `pbc1_${fill.repeat(32)}`,
    attemptId: attempt(fill),
    versionId: pinned.v,
    releaseImageId: opened.releaseImageId,
    url: `${origin}/projects/7/tasks`,
    cursor: { epoch: "epoch-1", seq: 1 },
  });
  if (attached.kind !== "attached") throw new Error("mount fixture refused");
  const mountId = attached.mountId;
  const navigate = (epoch: number, pathname: string) =>
    delivery.navigate({
      revision: 1,
      kind: "navigate",
      mountId,
      intent: {
        revision: 1,
        kind: "navigation-intent",
        epoch,
        url: { pathname, search: "" },
        adopt: [],
      },
    });
  const level = async (epoch: number, routeId: string) => {
    const issued = await delivery.issue({
      revision: 1,
      kind: "issue",
      mountId,
      trigger: { kind: "navigation", epoch, routeId },
    });
    if (issued.kind !== "issued") throw new Error(`level refused: ${JSON.stringify(issued)}`);
    return issued.deliveryId;
  };
  return { routeOf, created, delivery, mountId, navigate, level };
}

describe("SSR render reads a real database through the host query snapshot", () => {
  test("a whole-root Frame read at a different journal head refuses before emitting the managed value", async () => {
    const opened = await openDatabaseHost(SELECT_PAGE, {}, true);
    const pinned = opened.host.operationServingAuthority().pin();
    const attemptAuthority = querySnapshotAttemptForHost(opened.host, opened.releaseImageId)!;
    await querySnapshotProducerForHost(opened.host, opened.releaseImageId)!.initialize();
    const captured = await attemptAuthority.transactQuerySnapshotAttempt(async (ops) => {
      await ops.readHead();
      return null;
    });
    expect(captured.head).toBeDefined();
    const created = UiBootstrapLease.create({
      attemptId: attempt("d"),
      versionId: pinned.v,
      ordinal: 1,
      pinned,
      tenantId: UI_RENDER_TENANT,
      session: opened.host.anonymousSessionIncarnation(),
      me: null,
      scopeSource: { kind: "operations", pins: UI_RENDER_PINS },
      state: "open",
      ports: {
        pinImage: () => opened.host.operationServingAuthority().pin(),
        retainPending: () => () => undefined,
      },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const lease = created.lease;
    const records: unknown[] = [];
    let pastHead = 0;
    try {
      const result = await opened.host.uiRenderWorkerPort().refreshFrame({
        deliveryId: "mismatched-head-test",
        releaseImageId: opened.releaseImageId,
        pinned,
        uiPlan: pinned.selected!.uiPlan!,
        url: `http://127.0.0.1:${opened.host.port()}/`,
        session: lease.session,
        me: null,
        scope: lease.scope,
        acceptedHead: { ...captured.head!, position: captured.head!.position + 1 },
        target: { kind: "entry" },
        frameId: UI_NATIVE_FRAME_ROOT_ID_V1,
        version: 1,
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          record: async (record) => {
            records.push(record);
          },
        },
        retainQueryBinding: (handle) => lease.retainBinding(handle),
        readPastHead: () => {
          pastHead += 1;
        },
      });
      expect(result.kind).not.toBe("complete");
      expect(JSON.stringify(records)).not.toContain("row alpha:read");
      // The coded refusal is what classifies a navigation level as superseded.
      expect(pastHead).toBe(1);
    } finally {
      lease.release("released");
    }
  }, 300_000);

  test("a query read runs once on the read-only snapshot and its row and binding reach the document", async () => {
    const opened = await openDatabaseHost(SELECT_PAGE);
    const answer = await opened.open(attempt("a"));
    expect(answer).toMatchObject({ kind: "ssr", failedFragments: [] });
    if (answer.kind !== "ssr") return;
    expect(answer.html).toContain("row alpha:read");

    // Exactly one producer read, on the query transport, for the rendered query's arguments.
    expect(opened.invocation.requests).toHaveLength(1);
    expect(opened.invocation.requests[0]).toMatchObject({ transport: "query", args: ["alpha"] });
    // The one task select ran inside a read-only repeatable-read snapshot that then committed.
    expect(snapshotOf(opened.sql, 'from "task"')).toEqual({
      selects: 1,
      readOnly: true,
      committed: true,
    });

    // The minted binding rides in the document and is still owned by the host producer.
    const binding = /binding:"([A-Za-z0-9_-]+)"/u.exec(answer.html)?.[1];
    expect(binding).toBeDefined();
    const producer = querySnapshotProducerForHost(opened.host, opened.releaseImageId);
    const record = producer?.lookup(binding!);
    expect(record?.identity.sessionId).toBe(opened.host.anonymousSessionIncarnation()?.sessionId);
    // The render read's binding carries its route's dependency: the `sql.raw` column reads `db.*`.
    const taskReads = { kind: "unknown" };
    expect(record?.dependency).toEqual(taskReads);
    expect(await opened.titles()).toEqual(["alpha"]);

    // Envelope parity: the same query over HTTP GET /_server answers the same value and the same
    // metadata for it (only the freshly minted binding differs).
    const records = hydrationRecords(answer.html);
    const metadataKey = Object.keys(records).find((key) =>
      key.startsWith("_$karst.query-binding:"),
    )!;
    const carried = records[metadataKey] as {
      queryKey: string;
      sourceServerReferenceId: string;
      binding: string;
    };
    expect(carried.binding).toBe(binding);
    expect(records[carried.queryKey]).toBe("row alpha:read");
    const response = await fetch(
      `http://127.0.0.1:${opened.host.port()}/_server/data/${encodeURIComponent(
        carried.sourceServerReferenceId,
      )}?args=${encodeURIComponent(JSON.stringify(["alpha"]))}`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("x-karst-query-envelope")).toBe("3");
    const http = (await response.json()) as { value: unknown; karstQuery: { binding: string } };
    expect(http.value).toBe(records[carried.queryKey]);
    expect(http.karstQuery.binding).toBe(response.headers.get("x-karst-query-binding"));
    expect(http.karstQuery.binding).not.toBe(carried.binding);
    expect(producer?.lookup(http.karstQuery.binding)?.dependency).toEqual(taskReads);
    const { binding: _httpBinding, ...httpRest } = http.karstQuery;
    const { binding: _ssrBinding, ...ssrRest } = carried;
    expect(ssrRest).toEqual(httpRest);
  }, 300_000);

  test("a write attempted inside a query read during SSR is refused and the table is unchanged", async () => {
    const opened = await openDatabaseHost(WRITE_PAGE);
    // The attempted write is real: a read-only transaction refuses the same function (25006).
    await expect(
      opened.database.transaction(async (client) => {
        await client.query("set transaction read only");
        await client.query("select public.karst_probe_write()");
      }),
    ).rejects.toMatchObject({ code: "25006" });
    expect(await opened.titles()).toEqual(["alpha"]);

    const answer = await opened.open(attempt("b"));
    // The host maps the database's read-only refusal (25006) to the query-snapshot write refusal.
    // The query reads inside its Loading section, after the shell left: a refusal after the shell stops the
    // render there and ends the answer with the refused frame; no byte of the section follows.
    expect(answer).toMatchObject({
      kind: "ssr",
      terminal: {
        kind: "refused",
        diagnostic: {
          code: "KST_QUERY_HOST_AUTHORITY_FAILED",
          fault: "system",
          params: { reason: "query-snapshot-write" },
        },
      },
    });
    if (answer.kind !== "ssr") return;
    expect(answer.writes).toHaveLength(1);
    expect(answer.html).toContain("wait");
    expect(answer.html).not.toContain("row alpha");
    // One producer read, inside a read-only snapshot; nothing was written.
    expect(opened.invocation.requests).toHaveLength(1);
    expect(snapshotOf(opened.sql, "karst_probe_write()")).toMatchObject({
      selects: 1,
      readOnly: true,
    });
    expect(await opened.titles()).toEqual(["alpha"]);
  }, 300_000);

  test("with effects analysis off, a query that writes refuses the document after the shell", async () => {
    const opened = await openDatabaseHost(CREATE_PAGE, {}, false, false);
    const answer = await opened.open(attempt("c"));
    // The Worker refuses the query's write as the user's; the query reads inside its Loading
    // section, after the shell left, so the refusal stops the render and refuses the document.
    expect(answer).toMatchObject({
      kind: "ssr",
      terminal: {
        kind: "refused",
        diagnostic: {
          code: "KST_WRITE_IN_QUERY",
          fault: "user",
          params: { reason: "query-snapshot-write", query: "selectTask" },
        },
      },
    });
    if (answer.kind !== "ssr") return;
    expect(answer.html).toContain("wait");
    expect(await opened.titles()).toEqual(["alpha"]);
  }, 300_000);

  // A query that completes early must keep its pending binding through a
  // sibling that blocks the buffered render past the normal 15 s grace. `queryRefreshDisconnectGraceMs`
  // is the host's test-only seam for that grace (`QUERY_REFRESH_DISCONNECT_GRACE_MS` in production);
  // shortening it here, then genuinely outliving it with a real blocked query, proves retention
  // is not a timing accident.
  test("a write inside a query's transaction is refused and the table is unchanged", async () => {
    const opened = await openDatabaseHost(GROUPED_WRITE_PAGE);
    const answer = await opened.open(attempt("b"));
    expect(answer).toMatchObject({
      kind: "ssr",
      terminal: {
        kind: "refused",
        diagnostic: {
          code: "KST_QUERY_HOST_AUTHORITY_FAILED",
          fault: "system",
          params: { reason: "query-snapshot-write" },
        },
      },
    });
    expect(await opened.titles()).toEqual(["alpha"]);
  }, 300_000);

  test("a query's pending binding survives the disconnect grace while a sibling query still blocks the render", async () => {
    const opened = await openDatabaseHost(TWO_QUERY_PAGE, { queryRefreshDisconnectGraceMs: 100 });

    // Hold the advisory lock the `slow` query waits on, in a real separate transaction, until the
    // test releases it. This is a genuine controlled gate, not a sleep: the render cannot progress
    // past `slow`'s read until this promise settles.
    let releaseGate!: () => void;
    const gateReleased = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let lockAcquired!: () => void;
    const lockAcquiredPromise = new Promise<void>((resolve) => {
      lockAcquired = resolve;
    });
    const holding = opened.database.transaction(async (client) => {
      await client.query(`select pg_advisory_xact_lock(${TWO_QUERY_LOCK_KEY})`);
      lockAcquired();
      await gateReleased;
    });
    await lockAcquiredPromise;

    const arrived: UiBootstrapFrameV1["kind"][] = [];
    const opening = opened.open(attempt("9"), (frame) => {
      arrived.push(frame.kind);
    });
    // Progressive release: the shell (and `fast`'s streamed value) reaches the reader while `slow` blocks its
    // section on the held lock. Its arrival, not a fixed delay, starts the grace measurement: a
    // loaded worker can take longer than the grace to render the shell.
    await expect.poll(() => arrived.length, { timeout: 120_000 }).toBeGreaterThan(0);
    expect(arrived[0]).toBe("shell");
    // Well past the shortened 100 ms grace, `fast`'s already-completed binding must still be alive.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(arrived.every((kind) => kind === "shell" || kind === "chunk")).toBe(true);
    releaseGate();
    const answer = await opening;
    await holding;

    expect(answer).toMatchObject({ kind: "ssr", failedFragments: [] });
    if (answer.kind !== "ssr") return;
    expect(answer.html).toContain("fast alpha");
    expect(answer.html).toContain("slow alpha");

    const records = hydrationRecords(answer.html);
    const metadata = Object.keys(records)
      .filter((key) => key.startsWith("_$karst.query-binding:"))
      .map(
        (key) =>
          records[key] as { queryKey: string; sourceServerReferenceId: string; binding: string },
      );
    const fastMeta = metadata.find((entry) => entry.queryKey.startsWith("fast"));
    expect(fastMeta).toBeDefined();

    // Exactly one invocation of the fast query: the grace elapsing mid-render never triggered a
    // disposal-and-refetch.
    const fastInvocations = opened.invocation.requests.filter(
      (request) =>
        (request as { serverReferenceId: string }).serverReferenceId ===
        fastMeta!.sourceServerReferenceId,
    );
    expect(fastInvocations).toHaveLength(1);

    // The retained binding is still resolvable: attaching to it (as the browser would) succeeds.
    const record = querySnapshotProducerForHost(opened.host, opened.releaseImageId)?.lookup(
      fastMeta!.binding,
    );
    expect(record).toBeDefined();
  }, 300_000);

  test("retiring a level releases its held read's snapshot connection before its handler ends; C proceeds", async () => {
    // B's query reads the database, then awaits a loopback gate the test holds: on PostgreSQL its
    // read-only snapshot and pooled connection stay open for the handler's whole run unless the
    // retirement's abort reaches the snapshot.
    let reached!: () => void;
    const gateReached = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let releaseGate!: () => void;
    const gateReleased = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const gate = createHttpServer((_request, response) => {
      reached();
      void gateReleased.then(() => response.end("open"));
    });
    await new Promise<void>((resolve) => gate.listen(0, "127.0.0.1", resolve));
    const gateUrl = `http://127.0.0.1:${(gate.address() as AddressInfo).port}/`;
    const ROUTED = [
      {
        path: "app/main.tsx",
        source: `import { createRouter, query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
import { selectFast, selectHeld } from "./load";
const fast = query(selectFast, "fast");
const held = query(selectHeld, "held");
export function Project(props: { params: { id: string }; children?: unknown }) {
  return <section>project {props.params.id}<div>{props.children}</div></section>; }
export function Tasks() { const value = createMemo(() => fast("alpha"));
  return <Loading fallback={<i>wait</i>}><p id="fast">{value()}</p></Loading>; }
export function Settings() { const value = createMemo(() => held("alpha"));
  return <Loading fallback={<i>wait</i>}><p id="held">{value()}</p></Loading>; }
const Router = createRouter({ routes: [{ path: "/projects/:id", component: Project, children: [
  { path: "/tasks", component: Tasks }, { path: "/settings", component: Settings },
] }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`,
      },
      {
        path: "app/load.tsx",
        source: `"use esm";
import { GET } from "@solidjs/web/server-functions";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
export const selectFast = GET(async (title: string): Promise<string> => {
  "use server";
  const rows = await drizzle.select({ title: task.title }).from(task).where(eq(task.title, title));
  return "fast " + rows.map((row) => row.title).join(",");
});
export const selectHeld = GET(async (title: string): Promise<string> => {
  "use server";
  const rows = await drizzle.select({ title: task.title, marker: sql.raw("'held-read'") })
    .from(task).where(eq(task.title, title));
  await fetch(${JSON.stringify(gateUrl)});
  return "held " + rows.map((row) => row.title).join(",");
});
`,
      },
      SCHEMA,
    ];
    const opened = await openDatabaseHost(ROUTED, {}, true);
    const { routeOf, created, delivery, navigate, level } = routedDelivery(opened, "f");
    const rollbacks = () => opened.sql.filter((statement) => statement === "rollback").length;
    try {
      expect(await navigate(1, "/projects/7/settings")).toMatchObject({
        kind: "navigation-accepted",
      });
      const b = await level(1, routeOf("Settings"));
      const bFrames: UiDeliveryFrameV1[] = [];
      const bOpen = delivery
        .open(
          { revision: 1, kind: "open", deliveryId: b },
          new AbortController().signal,
          async (frame) => {
            bFrames.push(frame);
          },
        )
        .catch((error: unknown) => error);
      // B's snapshot has read its row and is idle in its transaction, awaiting the gate.
      await gateReached;
      expect(opened.sql.some((statement) => statement.includes("held-read"))).toBe(true);
      const before = rollbacks();

      expect(await navigate(2, "/projects/8/tasks")).toMatchObject({ kind: "navigation-accepted" });
      // Retirement rolls back B's snapshot and returns its connection while the handler is still
      // parked on the gate.
      await expect.poll(rollbacks, { timeout: 30_000 }).toBe(before + 1);
      const cLevels = [await level(2, routeOf("Project")), await level(2, routeOf("Tasks"))];
      for (const id of cLevels) {
        const frames: UiDeliveryFrameV1[] = [];
        expect(
          await delivery.open(
            { revision: 1, kind: "open", deliveryId: id },
            new AbortController().signal,
            async (frame) => {
              frames.push(frame);
            },
          ),
        ).toBe(true);
        expect(frames.at(-1)?.kind).toBe("delivery-complete");
        if (id === cLevels[1]) expect(JSON.stringify(frames)).toContain("fast alpha");
      }
      const bBefore = bFrames.length;
      releaseGate();
      // B's producer ends without another write; the handler's late value never reached B's stream.
      expect(await bOpen).toBeInstanceOf(Error);
      expect(bFrames).toHaveLength(bBefore);
      expect(JSON.stringify(bFrames)).not.toContain("held alpha");
      expect(await opened.titles()).toEqual(["alpha"]);
    } finally {
      releaseGate();
      delivery.closeAll();
      created.lease.release("released");
      await new Promise<void>((resolve) => gate.close(() => resolve()));
    }
  }, 300_000);
});
