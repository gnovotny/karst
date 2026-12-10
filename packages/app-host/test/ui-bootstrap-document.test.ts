/**
 * SSR documents over the real render path: compiled pages render through the host bootstrap route,
 * the default render port, the module-executor Worker and the host's read-only query snapshot;
 * the gateway's document assembly then writes the streamed document from those frames.
 *
 * Proves: no scope label, artifact pins or session material in any document or hydration byte
 * (the client-scope epoch appears only as the host's opaque digest); authored text and query
 * values carrying `</script>`, `<!--`, U+2028 and `_$HY` round-trip as data; outside the shell's
 * `headHtml` the only executable inline scripts are Solid's hydration script and its streamed
 * scripts. `headHtml` is Solid's head markup: a page's `<Title>` there is one title script whose
 * text is data (a `<Title>` in a later section is applied by Solid's streamed head script), and an
 * authored `<Script>` body would be written there as authored. Progressive release: the shell and
 * each section leave as they render, in completion order; a managed operation refused inside a
 * delayed section stops the answer with the refused frame, and nothing is written.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { createMemoryJournal, mintInvocationId } from "@karst/server-operation/host";
import { afterEach, describe, expect, test } from "vitest";

import {
  ownBootstrapRefusalRecordV1,
  ownBootstrapTerminalWitnessV1,
  ownProjectBrowserBootstrapV1,
} from "../../browser-shell/src/project-bootstrap-protocol.js";
import { ProjectShellAssets } from "../../browser-shell/src/project-shell-assets.js";
import {
  ssrDocumentEnd,
  ssrDocumentStart,
  type SsrDocumentTerminal,
} from "../../project-service/src/project-bootstrap-document.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import {
  ServerHost,
  querySnapshotAttemptForHost,
  querySnapshotFaultForHost,
  type HostConfig,
} from "../src/host.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import { createOperationInvocationService } from "../src/operation-ingress.js";
import { createServerOperationRuntime } from "../src/server-operation-runtime.js";
import {
  UI_BOOTSTRAP_HYDRATION_SCRIPT_V1,
  UI_BOOTSTRAP_PATHS_V1,
  UI_BOOTSTRAP_RENDER_DEADLINE_MS,
  uiBootstrapRefusedAfterShell,
  type UiBootstrapAttemptIdV1,
  type UiBootstrapFrameV1,
} from "../src/ui-bootstrap-protocol.js";
import { CHANGE_JOURNAL_TEST_DDL } from "./fixtures/physical-change-journal.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";
import { readUiBootstrapTestAnswer } from "./ui-bootstrap-answer-support.js";
import { buildUiArtifact, UI_RENDER_PINS, UI_RENDER_TENANT } from "./ui-render-worker-support.js";

const TOKEN = "ui-bootstrap-document-bearer";
const BUDGETS = {
  allocPerRequest: 20_000,
  residueDeadlineMs: 5_000,
} as const;
const TASK_DDL = `
  create table public.task (
    id uuid constraint task_pkey primary key,
    title text
  );
`;
const SCHEMA = {
  path: "app/schema.ts",
  source:
    'import { collection } from "karst/db";\nexport const Task = collection("task", { title: { type: "text", required: true } });\n',
};

/** Authored and query-value text that would end a script, open a comment or break a JS line. */
const AUTHORED = "</script><script>globalThis.pwned=1</script><!--   _$HY.r={}";
const QUERY_TAIL = "</script><script>globalThis.pwned=2</script><!-- _$HY.done=1";

const PAGE = [
  {
    path: "app/main.tsx",
    source: `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
import { selectTask } from "./load";
const tasks = query(selectTask, "tasks");
const AUTHORED = ${JSON.stringify(AUTHORED)};
export function Tasks() { const rows = createMemo(() => tasks("alpha")); return <p id="tasks">{rows()}</p>; }
export default function App() { return <main><p id="authored">{AUTHORED}</p><Loading fallback={<i>wait</i>}><Tasks /></Loading></main>; }`,
  },
  {
    path: "app/load.tsx",
    source: `"use esm";
import { GET } from "@solidjs/web/server-functions";
import { eq } from "drizzle-orm";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
export const selectTask = GET(async (title: string): Promise<string> => {
  "use server";
  const rows = await drizzle.select({ title: task.title }).from(task).where(eq(task.title, title));
  return rows.map((row) => "row " + row.title).join(",") + ${JSON.stringify(QUERY_TAIL)};
});
`,
  },
  SCHEMA,
];

/** A select that first waits on a Postgres advisory lock the test holds: a controlled promise. */
const gatedSelect = (name: string, lockKey: number, prefix: string) => `
export const ${name} = GET(async (title: string): Promise<string> => {
  "use server";
  const rows = await drizzle.select({ title: task.title, gate: sql.raw("(select pg_advisory_xact_lock(${lockKey}))") })
    .from(task).where(eq(task.title, title));
  return rows.map((row) => "${prefix} " + row.title).join(",");
});`;
const LOADER_HEAD = `"use esm";
import { GET } from "@solidjs/web/server-functions";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
`;

const FIRST_LOCK = 5_182_101;
const SECOND_LOCK = 5_182_102;
/** Two independent sections, no authored Loading around the page: each resolves on its own gate. */
const TWO_SECTION_PAGE = [
  {
    path: "app/main.tsx",
    source: `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
import { selectFirst, selectSecond } from "./load";
const first = query(selectFirst, "first");
const second = query(selectSecond, "second");
export function First() { const value = createMemo(() => first("alpha")); return <p id="first">{value()}</p>; }
export function Second() { const value = createMemo(() => second("alpha")); return <p id="second">{value()}</p>; }
export default function App() {
  return <main><h1 id="title">SHELL_TITLE</h1>
    <Loading fallback={<i>first-wait</i>}><First /></Loading>
    <Loading fallback={<i>second-wait</i>}><Second /></Loading></main>;
}`,
  },
  {
    path: "app/load.tsx",
    source:
      LOADER_HEAD +
      gatedSelect("selectFirst", FIRST_LOCK, "FIRST_ROW") +
      gatedSelect("selectSecond", SECOND_LOCK, "SECOND_ROW"),
  },
  SCHEMA,
];

const LATE_LOCK = 5_182_103;
/**
 * A delayed section that reads a gated query and then calls a managed operation that inserts. The
 * render authority refuses the operation (KST_ACTION_DURING_RENDER) after the shell has left.
 */
const LATE_REFUSAL_PAGE = [
  {
    path: "app/main.tsx",
    source: `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
import { save, selectLate } from "./load";
const late = query(selectLate, "late");
export function Late() { const value = createMemo(async () => save(await late("alpha"))); return <p id="late">{value()}</p>; }
export default function App() {
  return <main><h1 id="title">SHELL_TITLE</h1><Loading fallback={<i>late-wait</i>}><Late /></Loading></main>;
}`,
  },
  {
    path: "app/load.tsx",
    source:
      LOADER_HEAD +
      gatedSelect("selectLate", LATE_LOCK, "LATE_ROW") +
      `
export async function save(title: string): Promise<string> {
  "use server";
  await drizzle.insert(task).values({ id: crypto.randomUUID(), title: "written-during-ssr " + title });
  return "SAVED_" + title;
}`,
  },
  SCHEMA,
];

/** A page's head tags through `@solidjs/meta`; the title carries text that would end a script. */
const TITLE = "Tasks </script><!-- & more";
const TITLE_PAGE = [
  {
    path: "app/main.tsx",
    source: `import { Meta, Title } from "@solidjs/meta";
const TITLE = ${JSON.stringify(TITLE)};
export default function App() {
  return <main><Title>{TITLE}</Title><Meta name="description" content="Task list" /><h1 id="heading">Tasks</h1></main>;
}`,
  },
];

const hosts: ServerHost[] = [];
const roots: string[] = [];
const databases: PostgresTestDatabase[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  for (const database of databases.splice(0)) await database.close().catch(() => undefined);
});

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

function decodeText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/gu, "")
    .replace(
      /&(lt|gt|amp|quot|#39|#x27);/gu,
      (_match, name: string) =>
        ({ lt: "<", gt: ">", amp: "&", quot: '"', "#39": "'", "#x27": "'" })[name]!,
    );
}

async function taskDatabase(): Promise<PostgresTestDatabase> {
  const database = await openPostgresTestDatabase();
  databases.push(database);
  await database.exec(CHANGE_JOURNAL_TEST_DDL);
  await database.exec(TASK_DDL);
  await database.query("insert into public.task (id, title) values ($1, 'alpha')", [
    "00000000-0000-8000-8000-000000000001",
  ]);
  return database;
}

/**
 * A real ServerHost for `page` on the default render port. With `database`, reads go through the
 * real operation runtime and read-only query snapshot; otherwise a stub invocation service.
 */
async function realHost(
  page: Parameters<typeof buildUiArtifact>[0],
  database?: PostgresTestDatabase,
  statements?: string[],
) {
  const { compiled, published } = await buildUiArtifact(page);
  const root = await mkdtemp(join(tmpdir(), "karst-ui-bootstrap-document-"));
  roots.push(root);
  const serverImageId = await new FsArtifactStore(root).publish(published);
  const port = await unusedLoopbackPort();
  const origin = `http://127.0.0.1:${port}`;
  const perimeter = validateAnonymousPerimeterConfig({
    localAppId: `local-app:${UI_RENDER_TENANT}`,
    bindAddress: "127.0.0.1",
    advertisedBaseUrl: origin,
    origin,
    cors: { kind: "none" },
    zeroVehicle: "none",
  });
  if ("refusal" in perimeter) throw new Error(perimeter.refusal.message);
  let bound: ReturnType<typeof createOperationInvocationService> | undefined;
  const operationInvocation: NonNullable<HostConfig["operationInvocation"]> =
    database === undefined
      ? {
          // A stub read/write binder (never called): the render authority refuses first.
          owns: () => false,
          invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
          invoke: async () => ({
            ok: false as const,
            code: "KST_SERVER_TRANSPORT_UNAVAILABLE" as const,
            fault: "system" as const,
            message: "stub invocation service",
            repair: { id: "retry-after", params: { phase: "pre-accept" } },
          }),
        }
      : {
          owns: (serverReferenceId, pinned) => bound?.owns(serverReferenceId, pinned) ?? false,
          invoke: (...args) => bound!.invoke(...args),
          invokeRecorded: (...args) => bound!.invokeRecorded(...args),
        };
  // No `uiRenderPort`: the host's default production port renders in the module-executor Worker.
  const host = new ServerHost({
    tenantId: UI_RENDER_TENANT,
    artifactRoot: root,
    port,
    authToken: TOKEN,
    anonymousPerimeter: perimeter.ok,
    anonymousPerimeterRecordSink: () => undefined,
    pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
    budgets: BUDGETS,
    enableUiPlanBinding: true,
    artifactPins: UI_RENDER_PINS,
    runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    ...(database === undefined
      ? {}
      : {
          applicationDatabasePort: database.port((statement) => {
            statements?.push(statement);
          }),
        }),
    operationInvocation,
  });
  hosts.push(host);
  let next = 0;
  bound = createOperationInvocationService({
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
      mintInvocationId: () => mintInvocationId(`inv:ui-bootstrap-document:${++next}`),
    }),
  });
  await host.listen();
  await host.activate(published.v);
  const openResponse = (attemptId: UiBootstrapAttemptIdV1) =>
    fetch(`http://127.0.0.1:${host.port()}${UI_BOOTSTRAP_PATHS_V1.open}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({
        revision: 1,
        kind: "open",
        attemptId,
        versionId: published.v,
        url: `${origin}/`,
        reserved: false,
        renderBudgetMs: UI_BOOTSTRAP_RENDER_DEADLINE_MS,
      }),
    });
  return { host, compiled, published, serverImageId, origin, openResponse };
}

/** Frames as they arrive, with a wait for the first frame matching a predicate. */
function frameWatch() {
  const frames: UiBootstrapFrameV1[] = [];
  const waiters: {
    readonly match: (frame: UiBootstrapFrameV1) => boolean;
    readonly resolve: () => void;
  }[] = [];
  return {
    frames,
    push(frame: UiBootstrapFrameV1) {
      frames.push(frame);
      for (const waiter of [...waiters]) {
        if (!waiter.match(frame)) continue;
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    },
    until(match: (frame: UiBootstrapFrameV1) => boolean): Promise<void> {
      if (frames.some(match)) return Promise.resolve();
      return new Promise((resolve) => {
        waiters.push({ match, resolve });
      });
    },
  };
}

/** Holds a Postgres advisory lock in its own real transaction until `release()`. */
async function holdLock(database: PostgresTestDatabase, key: number) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let acquired!: () => void;
  const acquiredPromise = new Promise<void>((resolve) => {
    acquired = resolve;
  });
  const holding = database.transaction(async (client) => {
    await client.query(`select pg_advisory_xact_lock(${key})`);
    acquired();
    await released;
  });
  await acquiredPromise;
  return {
    release: async () => {
      release();
      await holding;
    },
  };
}

const SHELL_ASSETS = new ProjectShellAssets({
  javascript: new TextEncoder().encode("globalThis.__projectShell=true;"),
  stylesheet: new TextEncoder().encode("[inert]{cursor:progress}"),
  uiStylesheet: new TextEncoder().encode("[data-helm]{display:block}"),
  graphJavascript: new TextEncoder().encode("export class Graph {}"),
  highlighterJavascript: new TextEncoder().encode(
    "export async function highlightCode(){return '<pre>test</pre>'}",
  ),
  sansFontLatin: new Uint8Array([1]),
  sansFontLatinExt: new Uint8Array([2]),
  programRuntimeJavascript: new TextEncoder().encode(
    "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
  ),
});
const BASE = (origin: string) => ({
  revision: 2 as const,
  browserOrigin: origin,
  browserClientId: `pbc1_${"7".repeat(32)}` as const,
  paths: {
    events: "/__karst/project/events",
    snapshot: "/__karst/project/snapshot",
    clientState: "/__karst/project/client-state",
    renderReport: "/__karst/project/render-report",
  } as const,
  bounds: {
    sseMaxEventBytes: 32_768,
    sseMaxFieldBytes: 32_768,
    immutableCacheEntries: 2,
    immutableCacheBytes: 1_024,
    immutableAssetBytes: 512,
  },
});
const releaseFor = (versionId: string) =>
  ({
    projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    versionId: versionId as `b3:${string}`,
    publicationRef: `pp1_b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    revision: {
      path: "/assets/client-revision.json",
      digest: `b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      bytes: 10,
      mediaType: "application/json",
    },
    stylesheet: {
      path: `/__karst/stylesheet/${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      digest: `b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      bytes: 10,
      mediaType: "text/css",
    },
  }) as const;

/** The gateway's streamed document for a real host answer: start, each chunk verbatim, terminal. */
function gatewayDocument(
  frames: readonly UiBootstrapFrameV1[],
  attemptId: UiBootstrapAttemptIdV1,
  origin: string,
  versionId: string,
): string {
  const shell = frames[0];
  if (shell?.kind !== "shell") throw new Error("answer has no shell");
  const start = ssrDocumentStart({
    base: BASE(origin),
    attemptId,
    release: releaseFor(versionId),
    cursor: { epoch: "project-epoch", seq: 0 },
    route: { pathname: "/", search: "" },
    shell,
    assets: SHELL_ASSETS,
  });
  const decoder = new TextDecoder();
  let text = decoder.decode(start.bytes);
  for (const frame of frames.slice(1, -1)) if (frame.kind === "chunk") text += frame.html;
  const last = frames.at(-1)!;
  let terminal: SsrDocumentTerminal;
  if (last.kind === "final" || last.kind === "deadline") {
    terminal = {
      kind: "witness",
      outcome: last.kind === "final" ? "complete" : "deadline",
      fragments: [
        ...last.failedFragments,
        ...(last.kind === "deadline" ? last.pendingFragments : []),
      ],
    };
  } else if (last.kind === "refused") {
    terminal = {
      kind: "refusal",
      diagnostic: uiBootstrapRefusedAfterShell(last.diagnostic),
      boundary: last.boundary,
    };
  } else {
    throw new Error(`answer ended ${last.kind}`);
  }
  return text + decoder.decode(ssrDocumentEnd(start, terminal, SHELL_ASSETS));
}

describe("SSR document over the real render path", () => {
  test("carries no scope, pin or session material and keeps hostile text and query values as data", async () => {
    const database = await taskDatabase();
    const { host, compiled, published, serverImageId, origin, openResponse } = await realHost(
      PAGE,
      database,
    );
    const session = host.anonymousSessionIncarnation();
    expect(session).toBeDefined();

    const attemptId = `pba1_${"a".repeat(32)}` as UiBootstrapAttemptIdV1;
    const response = await openResponse(attemptId);
    expect(response.status).toBe(200);
    const wire = new Uint8Array(await response.clone().arrayBuffer());
    const frames: UiBootstrapFrameV1[] = [];
    const answer = await readUiBootstrapTestAnswer(response, attemptId, (frame) => {
      frames.push(frame);
    });
    expect(answer).toMatchObject({
      kind: "ssr",
      terminal: { kind: "final" },
      failedFragments: [],
      handledErrors: [],
    });
    if (answer.kind !== "ssr") return;
    expect(answer.hydrationScript).toBe(UI_BOOTSTRAP_HYDRATION_SCRIPT_V1);

    const document = gatewayDocument(frames, attemptId, origin, published.v);
    const hostBytes = new TextDecoder().decode(wire);

    // 0. Grant binding (Blocker B). The browser installs exactly `grant.release` and requires its
    //    digest-checked revision to name `grant.release.versionId`: that is the version the host
    //    rendered. `grant.releaseImageId` is the host's server image for that version, a different
    //    identity from the client revision's image (the cold module hash), so it is never the
    //    browser's comparison target.
    const carrier =
      /<script type="application\/json" data-project-bootstrap>([\s\S]*?)<\/script>/u.exec(
        document,
      )?.[1];
    const selection = ownProjectBrowserBootstrapV1(JSON.parse(carrier!)).selection;
    if (selection?.kind !== "ssr") throw new Error("SSR document carries no grant");
    expect(selection.grant.release.versionId).toBe(published.v);
    expect(selection.grant.releaseImageId).toBe(serverImageId);
    expect(selection.grant.releaseImageId).not.toBe(compiled.browser.cold.hash);

    // 1. No scope label, pins or session material in the document or the host's hydration bytes.
    const secrets = [
      "query-scope-",
      "QueryScope",
      "programId",
      "activationId",
      `"${UI_RENDER_PINS.programId}"`,
      session!.sessionId,
      "anonymous-session",
      // Session fields as a record (the change-journal stream id `project-changes-incarnation-N`
      // is public query metadata, not the anonymous session).
      "incarnation:",
      '"incarnation"',
      "sessionId",
    ];
    for (const secret of secrets) {
      expect(document, secret).not.toContain(secret);
      expect(hostBytes, secret).not.toContain(secret);
    }
    // The epoch appears only as the opaque digest in the bootstrap carrier.
    const epoch = answer.shell.clientScopeEpoch;
    expect(epoch).toMatch(/^cse1_b3:[0-9a-f]+$/u);
    expect(document.split(epoch)).toHaveLength(2);
    expect(answer.html).not.toContain(epoch);

    // 2. Authored text round-trips as text; nothing hostile is live markup.
    expect(document).not.toContain("<script>globalThis.pwned");
    const authored = /<p[^>]*\bid="authored"[^>]*>([\s\S]*?)<\/p>/u.exec(answer.html)?.[1];
    expect(decodeText(authored!)).toBe(AUTHORED);

    // 3. Inline scripts: exactly the hydration script in <head>, then only Solid's scripts inside
    //    the root or streamed after it, before the terminal record; running all of them assigns
    //    data and executes nothing authored.
    const inline = [...document.matchAll(/<script>([\s\S]*?)<\/script>/gu)];
    expect(inline[0]![0] + "<!--xs-->").toBe(UI_BOOTSTRAP_HYDRATION_SCRIPT_V1);
    const rootStart = document.indexOf("data-ssr-root");
    const terminalAt = document.indexOf("data-bootstrap-witness");
    for (const script of inline.slice(1)) {
      expect(script.index!).toBeGreaterThan(rootStart);
      expect(script.index!).toBeLessThan(terminalAt);
    }
    const others = [...document.matchAll(/<script ([^>]*)>/gu)].map((match) => match[1]!);
    // The bootstrap carrier and the async shell module sit in <head>, ahead of the mount; the
    // shell's observation table is a body child ahead of the mount; the
    // terminal witness is body-level, after the mount and every streamed chunk.
    expect(others).toEqual([
      'type="application/json" data-project-bootstrap',
      expect.stringMatching(/^type="module" async src="\/__karst\/project\/shell\/javascript\//u),
      'type="application/json" data-tro-table',
      'type="application/json" data-bootstrap-witness',
    ]);
    expect(document.indexOf("data-tro-table")).toBeGreaterThan(document.indexOf("<body"));
    expect(document.indexOf("data-tro-table")).toBeLessThan(rootStart);
    const context: Record<string, unknown> = {
      document: { addEventListener() {}, getElementById: () => null },
      window: {},
    };
    context.self = context;
    for (const script of inline) runInNewContext(script[1]!, context);
    expect(context.pwned).toBeUndefined();
    const hy = context._$HY as { r: Record<string, unknown>; done?: unknown };
    expect(hy.done).toBeUndefined();

    // 4. The query value and its binding metadata ride as data and round-trip exactly.
    const records: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(hy.r)) {
      const settled = value as { s?: unknown; v?: unknown } | null;
      records[key] =
        settled !== null && typeof settled === "object" && "then" in settled && settled.s === 1
          ? settled.v
          : value;
    }
    const metadataKey = Object.keys(records).find((key) =>
      key.startsWith("_$karst.query-binding:"),
    );
    expect(metadataKey).toBeDefined();
    const carried = records[metadataKey!] as { queryKey: string; binding: string };
    expect(carried.binding).toMatch(/^[A-Za-z0-9_-]+$/u);
    expect(records[carried.queryKey]).toBe(`row alpha${QUERY_TAIL}`);
    const tasks = /<p[^>]*\bid="tasks"[^>]*>([\s\S]*?)<\/p>/u.exec(answer.html)?.[1];
    expect(decodeText(tasks!)).toBe(`row alpha${QUERY_TAIL}`);
    const witness =
      /<script type="application\/json" data-bootstrap-witness>([\s\S]*?)<\/script>/u.exec(
        document,
      )?.[1];
    expect(ownBootstrapTerminalWitnessV1(JSON.parse(witness!))).toMatchObject({
      outcome: "complete",
      failedBoundaries: [],
    });
  }, 300_000);

  // Progressive release: controlled promises (advisory locks) resolve the second section first.
  test("streams the shell at once and each section in completion order: the second section's bytes arrive before the first's", async () => {
    const database = await taskDatabase();
    const { published, origin, openResponse } = await realHost(TWO_SECTION_PAGE, database);
    const first = await holdLock(database, FIRST_LOCK);
    const second = await holdLock(database, SECOND_LOCK);

    const attemptId = `pba1_${"b".repeat(32)}` as UiBootstrapAttemptIdV1;
    const watch = frameWatch();
    let answered = false;
    const reading = openResponse(attemptId).then(async (response) => {
      expect(response.status).toBe(200);
      const answer = await readUiBootstrapTestAnswer(response, attemptId, (frame) =>
        watch.push(frame),
      );
      answered = true;
      return answer;
    });
    const hasText = (text: string) => (frame: UiBootstrapFrameV1) =>
      (frame.kind === "shell" || frame.kind === "chunk") && frame.html.includes(text);

    // Both sections are blocked, yet the shell with both fallbacks reached the HTTP client.
    await watch.until((frame) => frame.kind === "shell");
    const shell = watch.frames[0]!;
    if (shell.kind !== "shell") throw new Error("first frame is not the shell");
    expect(shell.html).toContain("SHELL_TITLE");
    expect(shell.html).toContain("first-wait");
    expect(shell.html).toContain("second-wait");
    expect(answered).toBe(false);

    // Releasing the second gate streams the second section while the first still blocks.
    await second.release();
    await watch.until(hasText("SECOND_ROW alpha"));
    expect(watch.frames.some(hasText("FIRST_ROW"))).toBe(false);
    expect(answered).toBe(false);

    await first.release();
    const answer = await reading;
    expect(answer).toMatchObject({ kind: "ssr", terminal: { kind: "final" }, failedFragments: [] });
    const document = gatewayDocument(watch.frames, attemptId, origin, published.v);
    const at = (text: string) => document.indexOf(text);
    expect(at("SHELL_TITLE")).toBeGreaterThan(-1);
    expect(at("SHELL_TITLE")).toBeLessThan(at("data-shell-end"));
    expect(at("data-shell-end")).toBeLessThan(at("SECOND_ROW alpha"));
    expect(at("SECOND_ROW alpha")).toBeLessThan(at("FIRST_ROW alpha"));
    expect(at("FIRST_ROW alpha")).toBeLessThan(at("data-bootstrap-witness"));
    expect(document.endsWith("</script></body></html>")).toBe(true);
  }, 300_000);

  // A refusal after the shell stops the render; nothing after the stop point is sent.
  test("a managed operation refused in a delayed section ends the answer refused after the shell; nothing is written", async () => {
    const statements: string[] = [];
    const database = await taskDatabase();
    const { published, origin, openResponse } = await realHost(
      LATE_REFUSAL_PAGE,
      database,
      statements,
    );
    const late = await holdLock(database, LATE_LOCK);

    const attemptId = `pba1_${"d".repeat(32)}` as UiBootstrapAttemptIdV1;
    const watch = frameWatch();
    const reading = openResponse(attemptId).then((response) =>
      readUiBootstrapTestAnswer(response, attemptId, (frame) => watch.push(frame)),
    );
    await watch.until((frame) => frame.kind === "shell");
    await late.release();
    const answer = await reading;

    expect(answer).toMatchObject({
      kind: "ssr",
      terminal: {
        kind: "refused",
        diagnostic: {
          code: "KST_ACTION_DURING_RENDER",
          fault: "user",
          repairId: "move-managed-operation-out-of-render",
        },
      },
    });
    if (answer.kind !== "ssr") return;
    // The query value resolved before the refusal, so Solid already streamed it as data; that is
    // before the stop point. After it: no section markup and no operation result.
    expect(answer.html).toContain("late-wait");
    expect(answer.html).not.toMatch(/<p[^>]*\bid="late"/u);
    expect(answer.html).not.toContain("SAVED_");
    // The operation never reached the database; the table is unchanged.
    expect(
      statements.filter((statement) =>
        /^insert into "task"|^insert into "public"\."task"/iu.test(statement.trim()),
      ),
    ).toEqual([]);
    expect(statements.some((statement) => statement.includes("written-during-ssr"))).toBe(false);
    expect(
      (
        await database.query<{ title: string }>("select title from public.task order by title")
      ).rows.map((row) => row.title),
    ).toEqual(["alpha"]);

    // The gateway document ends with the refusal record (KST_SSR_REFUSED_AFTER_SHELL wrapping KST_ACTION_DURING_RENDER), then closes.
    const document = gatewayDocument(watch.frames, attemptId, origin, published.v);
    const record =
      /<script type="application\/json" data-bootstrap-refusal>([\s\S]*?)<\/script>/u.exec(
        document,
      );
    expect(record).not.toBeNull();
    expect(ownBootstrapRefusalRecordV1(JSON.parse(record![1]!))).toMatchObject({
      attemptId,
      diagnostic: {
        code: "KST_SSR_REFUSED_AFTER_SHELL",
        params: {
          cause: "KST_ACTION_DURING_RENDER",
          causeRepairId: "move-managed-operation-out-of-render",
        },
      },
    });
    expect(document.slice(record!.index + record![0].length)).toBe("</body></html>");
    expect(document).not.toContain("data-bootstrap-witness");
  }, 300_000);
  test("a page's @solidjs/meta tags close <head> after the shell module; the title script only sets the title", async () => {
    const { published, origin, openResponse } = await realHost(TITLE_PAGE);
    const attemptId = `pba1_${"c".repeat(32)}` as UiBootstrapAttemptIdV1;
    const frames: UiBootstrapFrameV1[] = [];
    const answer = await readUiBootstrapTestAnswer(
      await openResponse(attemptId),
      attemptId,
      (frame) => {
        frames.push(frame);
      },
    );
    expect(answer).toMatchObject({ kind: "ssr", terminal: { kind: "final" } });
    if (answer.kind !== "ssr") return;
    expect(answer.html).toContain('id="heading"');
    expect(answer.html).not.toContain("<meta");

    const document = gatewayDocument(frames, attemptId, origin, published.v);
    const head = document.slice(0, document.indexOf("</head>"));
    const shellModule = head.indexOf('<script type="module"');
    expect(head.indexOf('<meta name="description" content="Task list"')).toBeGreaterThan(
      shellModule,
    );
    expect(document.slice(head.length)).not.toContain('name="description"');
    // Inline scripts in <head>: the hydration script, then Solid's title script after the shell
    // module. Running it sets the document title to the authored text and nothing else.
    const inline = [...head.matchAll(/<script>([\s\S]*?)<\/script>/gu)];
    expect(inline).toHaveLength(2);
    expect(inline[0]![0] + "<!--xs-->").toBe(UI_BOOTSTRAP_HYDRATION_SCRIPT_V1);
    expect(inline[1]!.index!).toBeGreaterThan(shellModule);
    const target = { title: "", querySelector: () => null };
    const context: Record<string, unknown> = { document: target };
    runInNewContext(inline[1]![1]!, context);
    expect(target.title).toBe(TITLE);
    expect(Object.keys(context)).toEqual(["document"]);
  });
});
