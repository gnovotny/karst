/**
 * A path rule on a real host: the route names only the root collection, the gate's envelope holds the
 * rule's tables, the Worker's packet passes the host's gate, and a membership insert refreshes the
 * open query that depends on it. A real compiled project, Worker, host and database, no auth mock.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { projectShape } from "@karst/db/shape";
import { createMemoryJournal, mintInvocationId } from "@karst/server-operation/host";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createHttpQueryRefreshTransport,
  type QueryRefreshEvent,
} from "../../client-runtime/src/query-transport.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import {
  applicationTransactionRunnerForHost,
  querySnapshotAttemptForHost,
  querySnapshotFaultForHost,
  querySnapshotProducerForHost,
  ServerHost,
} from "../src/host.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import {
  createOperationInvocationService,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import { QUERY_REFRESH_BINDING_HEADER } from "../src/query-refresh-binding.js";
import { createServerOperationRuntime } from "../src/server-operation-runtime.js";
import { createShapeDatabaseTransactionBinding } from "../src/shape-database.js";
import { USER_ASSERTION_HEADER } from "../src/user-assertion-protocol.js";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";
import {
  openTestEngineDatabase,
  SQL_TEST_ENGINES,
  type TestEngineDatabase,
} from "./fixtures/test-engine.js";
import { buildUiArtifact, UI_RENDER_PINS, UI_RENDER_TENANT } from "./ui-render-worker-support.js";

const ADA = {
  sub: "user:ada",
  sid: "session-ada",
  name: "Ada",
  email: "ada@example.test",
  platformRole: null,
  roles: [],
};
const TEAM_ONE = "00000000-0000-4000-8000-000000000001";
const TEAM_TWO = "00000000-0000-4000-8000-000000000002";
const INVOICE_ONE = "00000000-0000-4000-8000-000000000011";
const INVOICE_TWO = "00000000-0000-4000-8000-000000000012";
const BUDGETS = { allocPerRequest: 20_000, residueDeadlineMs: 5_000 };

const SOURCES = [
  {
    path: "app/main.tsx",
    source: `import { query } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { Loading, createMemo } from "solid-js";
import { invoicesRead } from "./load";
const invoices = withLiveRefresh(query(invoicesRead, "invoices"));
export function Invoices() { const rows = createMemo(() => invoices()); return <p id="rows">{rows()}</p>; }
export default function App() { return <main><Loading fallback={<i>wait</i>}><Invoices /></Loading></main>; }`,
  },
  {
    path: "app/load.tsx",
    source: `"use esm";
import { GET } from "@solidjs/web/server-functions";
import { find } from "karst/db";
export const invoicesRead = GET(async (): Promise<string> => {
  "use server";
  const rows = await find({ collection: "invoice", select: { label: true } });
  return rows.map((row) => row.label).sort().join(",");
});
`,
  },
  {
    // Standalone: nothing the route imports declares them.
    path: "app/schema.ts",
    source: `import { collection } from "karst/db";
collection("team", { name: { type: "text" }, members: { type: "join", collection: "membership", on: "team" } });
collection("membership", { team: { type: "relationship", collection: "team" }, user: { type: "text" } });
collection("invoice", { label: { type: "text" }, team: { type: "relationship", collection: "team" } }, {
  access: { read: { path: "team.members.user", contains: "$userId" } },
});
collection("unrelated", { label: { type: "text" } });
`,
  },
];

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

describe.each(SQL_TEST_ENGINES)("a rule path's tables on a real host, on %s", (engine) => {
  const signer = createUserAssertionSigner("query-access-reach");
  let artifact: VersionArtifact;
  let root: string;
  let database: TestEngineDatabase;
  let host: ServerHost;
  let origin: string;

  beforeAll(async () => {
    // Analysis on: the gate derives the rule's tables into the route's envelope.
    artifact = (await buildUiArtifact(SOURCES, true, false)).published;
    root = await mkdtemp(join(tmpdir(), "karst-query-access-reach-"));
    await new FsArtifactStore(root).publish(artifact);
    database = await openTestEngineDatabase(engine, { hostTables: true });
    await createShapeDatabaseTransactionBinding(
      database.port,
      projectShape(artifact.entities ?? []),
    ).bootstrap();

    const port = await unusedLoopbackPort();
    origin = `http://127.0.0.1:${port}`;
    const perimeter = validateAnonymousPerimeterConfig({
      localAppId: `local-app:${UI_RENDER_TENANT}`,
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      origin,
      cors: { kind: "none" },
      zeroVehicle: "none",
    });
    if ("refusal" in perimeter) throw new Error(perimeter.refusal.message);
    let target: OperationInvocationService | undefined;
    host = new ServerHost({
      tenantId: UI_RENDER_TENANT,
      artifactRoot: root,
      port,
      authToken: "query-access-reach-bearer",
      anonymousPerimeter: perimeter.ok,
      anonymousPerimeterRecordSink: () => undefined,
      pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
      budgets: BUDGETS,
      enableUiPlanBinding: true,
      artifactPins: UI_RENDER_PINS,
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      applicationDatabasePort: database.port,
      ...(engine === "sqlite" ? { databaseEngine: "sqlite" as const } : {}),
      userAssertion: createUserAssertionVerifier(signer.verification),
      operationInvocation: {
        invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
        owns: (reference, pinned) => target?.owns(reference, pinned) ?? false,
        invoke: (...args) => target!.invoke(...args),
      },
    });
    let next = 0;
    target = createOperationInvocationService({
      serving: host.operationServingAuthority(),
      runtime: createServerOperationRuntime({
        tenantId: UI_RENDER_TENANT,
        serving: host.operationServingAuthority(),
        querySnapshotAttemptFor: (image) => querySnapshotAttemptForHost(host, image),
        querySnapshotFaultFor: (image) => querySnapshotFaultForHost(host, image),
        sessionStore: { currentSession: () => host.anonymousSessionIncarnation() },
        invocationStore: { currentHandle: () => undefined },
        journal: createMemoryJournal(),
        budgets: BUDGETS,
        mintInvocationId: () => mintInvocationId(`inv:query-access-reach:${++next}`),
      }),
    });
    await host.listen();
    await host.activate(artifact.v);
  }, 300_000);

  afterAll(async () => {
    await host?.close();
    await database?.close().catch(() => undefined);
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  const insert = async (collection: string, row: Readonly<Record<string, unknown>>) => {
    const writer = applicationTransactionRunnerForHost(
      host,
      await releaseImageIdOfArtifact(artifact),
    )!;
    await writer.transaction(async (transaction) => {
      await transaction.project.insert(collection, row);
    });
  };

  const asAda = (): Record<string, string> => ({
    [USER_ASSERTION_HEADER]: signer.mint(ADA, Date.now()),
  });

  const invoices = (headers: Record<string, string>) => {
    const reference = decodeNativeSolidDataOperations(
      artifact.nativeSolidDataOperations!,
    ).serverReferences.find((row) => row.exportName === "invoicesRead")!.serverReferenceId;
    return fetch(
      `${origin}/_server/data/${encodeURIComponent(reference)}?args=${encodeURIComponent("[]")}`,
      { headers },
    );
  };

  const valueOf = async (response: Response): Promise<unknown> => {
    const text = await response.text();
    expect(response.status, text).toBe(200);
    return (JSON.parse(text) as { readonly value: unknown }).value;
  };

  it("the route's envelope, its gate, its binding and a membership insert agree", async () => {
    await insert("team", { id: TEAM_ONE, name: "one" });
    await insert("team", { id: TEAM_TWO, name: "two" });
    await insert("invoice", { id: INVOICE_ONE, label: "first", teamId: TEAM_ONE });
    await insert("invoice", { id: INVOICE_TWO, label: "second", teamId: TEAM_TWO });
    await insert("membership", {
      id: globalThis.crypto.randomUUID(),
      teamId: TEAM_ONE,
      user: ADA.sub,
    });

    // The Worker's packet reads all three: without them the gate refuses KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS.
    const answer = await invoices(asAda());
    const binding = answer.headers.get(QUERY_REFRESH_BINDING_HEADER)!;
    expect(await valueOf(answer)).toBe("first");
    expect(await valueOf(await invoices({}))).toBe("");

    // The route names only `invoice`; the gate derived the rule's tables into its envelope.
    const reads = artifact.routes.flatMap((route) =>
      route.handler.kind === "module"
        ? route.envelope.effects.filter((effect) => effect.kind === "reads")
        : [],
    );
    expect(reads.map((effect) => effect.subject).sort()).toEqual(
      expect.arrayContaining(["invoice", "membership", "team"]),
    );

    const image = await releaseImageIdOfArtifact(artifact);
    expect(querySnapshotProducerForHost(host, image)!.lookup(binding)?.dependency).toEqual({
      kind: "tables",
      tables: new Set(["invoice", "membership", "team"]),
    });

    const events: QueryRefreshEvent[] = [];
    const attachment = createHttpQueryRefreshTransport({
      fetch: (body, signal) =>
        fetch(`${origin}/_server/query-refresh`, {
          method: "POST",
          headers: { origin, "content-type": "application/json", ...asAda() },
          body,
          signal,
        }),
    }).open({ binding }, { publish: (event) => events.push(event) });
    try {
      await vi.waitFor(() => expect(events.map((event) => event.type)).toEqual(["ready"]), {
        timeout: 10_000,
      });
      const refreshes = () => events.filter((event) => event.type === "refresh").length;

      // A table the rule does not read leaves the query alone.
      await insert("unrelated", { id: globalThis.crypto.randomUUID(), label: "x" });
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      expect(refreshes()).toBe(0);

      // The route never names `membership`, and joining a team refreshes it.
      await insert("membership", {
        id: globalThis.crypto.randomUUID(),
        teamId: TEAM_TWO,
        user: ADA.sub,
      });
      await vi.waitFor(() => expect(refreshes()).toBeGreaterThan(0), { timeout: 10_000 });
      expect(await valueOf(await invoices(asAda()))).toBe("first,second");
    } finally {
      attachment.dispose();
    }
  }, 300_000);
});
