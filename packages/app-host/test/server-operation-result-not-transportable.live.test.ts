import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHttpInvocationTransport } from "@karst/client-runtime";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { mintInvocationId } from "@karst/server-operation/host";
import { renderKarstMetadataDdl } from "@karst/db/shape";
import { expect, test } from "vitest";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { createPgDatabasePort } from "../src/database-port.js";
import { querySnapshotAttemptForHost, ServerHost } from "../src/host.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import {
  createOperationInvocationService,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import { createServerOperationRuntime } from "../src/server-operation-runtime.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";

/**
 * A server function that returns a value the transport does not carry is the author's error: the
 * caller gets the user rejection KST_SERVER_RESULT_NOT_TRANSPORTABLE naming the function, the
 * value's path and its type, never a system fault. The values reach the check by two ways: a Map,
 * Set or `undefined` crosses from the Worker and the host's transport check refuses it; a function
 * or an authored class instance cannot cross as it is, and the Worker refuses it.
 */
test("a returned Map, Set, function, class instance or missing query value is a user rejection naming its path", async () => {
  const suffix = globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const tenantId = `result-refusal-${suffix}`;
  const table = `result_task_${suffix}`;
  const database = await openPostgresTestDatabase();
  const root = await mkdtemp(join(tmpdir(), "result-refusal-live-"));
  let host: ServerHost | undefined;
  try {
    await database.exec(renderKarstMetadataDdl());
    await database.exec(INVOCATION_JOURNAL_DDL);
    await database.exec(
      `create table public."${table}" (id uuid primary key, title text not null)`,
    );
    const pins = { programId: `program:${tenantId}`, activationId: `activation:${tenantId}` };
    const project = await deriveProject(
      [
        {
          path: "src/schema.tsx",
          source: `import { collection } from "karst/db";
        export const Tasks = collection("${table}", { title: { type: "text", required: true } });`,
        },
        {
          path: "src/operations.tsx",
          source: `import { GET } from "@solidjs/web/server-functions";
        import { create } from "karst/db";
        class Order {
          id: string;
          constructor(id: string) {
            this.id = id;
          }
        }
        export const emptyRead = GET(async (key: string) => {
          "use server";
          if (key === "never") return null;
        });
        export async function saveWithTags(title: string) {
          "use server";
          await create({ collection: "${table}", data: { title } });
          return { saved: [{ title, tags: new Set([title]) }] };
        }
        export async function formatter() {
          "use server";
          return { format: String };
        }
        export async function orders() {
          "use server";
          return [new Order("o1")];
        }`,
        },
        {
          path: "src/App.tsx",
          source: `import { action, query } from "@solidjs/router";
        import { createMemo } from "solid-js";
        import { emptyRead, formatter, orders, saveWithTags } from "./operations";
        export const emptyQuery = query(emptyRead, "empty-read");
        export const saveAction = action(saveWithTags, "save-with-tags");
        export const formatAction = action(formatter, "formatter");
        export const ordersAction = action(orders, "orders");
        function PaidList() {
          const load = query(async () => {
            "use server";
            const paid = new Map<string, number>();
            paid.set("c1", 12);
            return { rows: [], paid };
          }, "paid-list");
          const page = createMemo(() => load());
          return <div>{String(page())}</div>;
        }
        export function App() {
          const empty = createMemo(() => emptyQuery("key"));
          return <main>{String(empty())}<PaidList /></main>;
        }`,
        },
      ],
      { routing: undefined, artifactPins: pins },
    );
    if (
      !project.nativeServerReferences ||
      !project.nativeRouterQueryReferences ||
      !project.nativeRouterQueries ||
      !project.nativeSolidDataCompileWitness ||
      !project.nativeRouterActions
    )
      throw new Error("native data witness missing");
    const data = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences,
      queryReferences: project.nativeRouterQueryReferences.serverReferences,
      queryCensus: project.nativeRouterQueries,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness: project.nativeSolidDataCompileWitness,
        generatedRootEntrySlot: "src/App.tsx#App",
      }),
      routerActions: project.nativeRouterActions,
    });
    const artifact = await buildAcceptedProjectArtifact({
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      project,
      tenantId,
      coordinate: { kind: "publication", versionId: tenantId, carrierPath: "src/operations.tsx" },
      nativeSolidDataOperations: data,
    });
    const references = decodeNativeSolidDataOperations(
      artifact.nativeSolidDataOperations!,
    ).serverReferences;
    const reference = (transport: "query" | "operation", name?: string) => {
      const rows = references.filter(
        (row) => row.transport === transport && (name === undefined || row.exportName === name),
      );
      if (rows.length !== 1) throw new Error(`expected one ${transport} ${name}: ${rows.length}`);
      return rows[0]!.serverReferenceId;
    };
    await new FsArtifactStore(root).publish(artifact);
    const reservation = createServer();
    await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
    const port = (reservation.address() as AddressInfo).port;
    await new Promise<void>((resolve) => reservation.close(() => resolve()));
    const origin = `http://127.0.0.1:${port}`;
    const perimeter = validateAnonymousPerimeterConfig({
      localAppId: `local-app:${tenantId}`,
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      origin,
      cors: { kind: "none" },
      zeroVehicle: "none",
    });
    if ("refusal" in perimeter) throw new Error(perimeter.refusal.message);
    let target: OperationInvocationService | undefined;
    const budgets = { allocPerRequest: 100_000_000, residueDeadlineMs: 2_000 };
    const activeHost = new ServerHost({
      tenantId,
      artifactRoot: root,
      port,
      pg: database.config,
      authToken: "result-refusal-test",
      budgets,
      runtimePackageMaterialIdentity: `b3:${"d".repeat(32)}`,
      artifactPins: pins,
      operationInvocation: {
        invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
        owns: (ref, pinned) => target?.owns(ref, pinned) ?? false,
        invoke(...args) {
          if (!target) throw new Error("invocation not bound");
          return target.invoke(...args);
        },
      },
      applicationDatabasePort: database.port(),
      anonymousPerimeter: perimeter.ok,
      anonymousPerimeterRecordSink() {},
    });
    host = activeHost;
    const serving = activeHost.operationServingAuthority();
    let ordinal = 0;
    target = createOperationInvocationService({
      serving,
      runtime: createServerOperationRuntime({
        tenantId,
        serving,
        sessionStore: { currentSession: () => activeHost.anonymousSessionIncarnation() },
        invocationStore: { currentHandle: () => undefined },
        journal: createInvocationJournalPg({
          database: createPgDatabasePort(database.pool),
          reportSystemFault() {},
        }),
        budgets,
        querySnapshotAttemptFor: (image) => querySnapshotAttemptForHost(activeHost, image),
        mintInvocationId: () => mintInvocationId(`inv:${tenantId}:${++ordinal}`),
      }),
    });
    await activeHost.listen();
    await activeHost.activate(artifact.v);
    const client = createHttpInvocationTransport({
      fetch: (input, init) => {
        const headers = new Headers(init.headers);
        headers.set("authorization", "Bearer result-refusal-test");
        headers.set("sec-fetch-site", "same-origin");
        return fetch(`${origin}${input}`, { ...init, headers });
      },
    });
    const settle = async (
      transport: "query" | "operation",
      serverReferenceId: string,
      args: unknown[] = [],
    ) => {
      const accepted = await client.acceptServerReference!({
        serverReferenceId,
        transport,
        args,
        signal: new AbortController().signal,
        ...(transport === "operation"
          ? { correlationToken: globalThis.crypto.randomUUID().replaceAll("-", "") }
          : {}),
      });
      if (!accepted.ok) throw new Error(`refused before acceptance: ${JSON.stringify(accepted)}`);
      return await accepted.settlement;
    };
    const refusal = (params: Record<string, string>) => ({
      status: "failed",
      fault: {
        code: "KST_SERVER_RESULT_NOT_TRANSPORTABLE",
        fault: "user",
        repair: { id: "return-plain-data", params },
      },
    });

    // The trial's query: an inline server function that returns a Map beside its rows.
    const paidQuery = references.find(
      (row) => row.transport === "query" && row.exportName !== "emptyRead",
    )!.serverReferenceId;
    expect(await settle("query", paidQuery)).toMatchObject(
      refusal({ operation: "PaidList#0", path: "result.paid", type: "Map" }),
    );
    // A query that returns nothing feeds no Router cache entry.
    expect(await settle("query", reference("query", "emptyRead"), ["key"])).toMatchObject(
      refusal({ operation: "emptyRead", path: "result", type: "undefined" }),
    );
    // An action's refused result rolls its writes back.
    expect(
      await settle("operation", reference("operation", "saveWithTags"), ["one"]),
    ).toMatchObject(
      refusal({ operation: "saveWithTags", path: "result.saved[0].tags", type: "Set" }),
    );
    expect((await database.query(`select title from public."${table}"`)).rows).toEqual([]);
    // Structured cloning refuses a function; the Worker names it.
    expect(await settle("operation", reference("operation", "formatter"))).toMatchObject(
      refusal({ operation: "formatter", path: "result.format", type: "function" }),
    );
    // Cloning would carry an authored instance's fields as plain data; the Worker refuses it.
    expect(await settle("operation", reference("operation", "orders"))).toMatchObject(
      refusal({ operation: "orders", path: "result[0]", type: "Order instance" }),
    );
  } finally {
    await host?.close();
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
