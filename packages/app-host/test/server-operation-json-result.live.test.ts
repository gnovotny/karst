import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHttpInvocationTransport } from "@karst/client-runtime";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import {
  ACTIVE_QUERY_KEYS_HEADER,
  ACTIVE_QUERY_KEYS_REVISION,
  encodeActiveQueryKeyRequest,
} from "@karst/server-operation/query";
import { encodeTransportTuple } from "@karst/server-operation";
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

test("stored JSON own keys survive native query, single-flight publication and host restart", async () => {
  const suffix = globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const tenantId = `json-result-${suffix}`;
  const table = `json_order_${suffix}`;
  const lines = [
    { sku: "A", quantity: 2, unitPrice: 3.5, note: null },
    { sku: "B", quantity: 1, unitPrice: 4, note: "" },
  ];
  const metadata = {
    ["__proto__"]: { retained: true },
    constructor: "own-document-key",
    flags: [false, "", null, 0],
  };
  const database = await openPostgresTestDatabase();
  const root = await mkdtemp(join(tmpdir(), "json-result-live-"));
  let host: ServerHost | undefined;
  try {
    await database.exec(renderKarstMetadataDdl());
    await database.exec(INVOCATION_JOURNAL_DDL);
    await database.exec(`create table public."${table}" (
      id uuid primary key, title text not null, lines jsonb, metadata jsonb
    )`);
    const storedId = globalThis.crypto.randomUUID();
    await database.query(
      `insert into public."${table}" (id,title,lines,metadata) values ($1,$2,$3,$4)`,
      [storedId, "already stored", JSON.stringify(lines), JSON.stringify(metadata)],
    );
    const pins = { programId: `program:${tenantId}`, activationId: `activation:${tenantId}` };
    const project = await deriveProject(
      [
        {
          path: "src/schema.tsx",
          source: `import { collection } from "karst/db";
        export const Orders = collection("${table}", {
          title: { type: "text", required: true }, lines: { type: "json", required: true }, metadata: { type: "json" }
        });`,
        },
        {
          path: "src/operations.tsx",
          source: `import { GET } from "@solidjs/web/server-functions";
        import { create, find } from "karst/db";
        export const listOrders = GET(async () => {
          "use server";
          return find({ collection: "${table}", select: { id: true, title: true, lines: true, metadata: true },
            sort: [{ title: "asc" }], limit: null });
        });
        export async function saveOrder(title: string) {
          "use server";
          await create({ collection: "${table}", data: { title,
            lines: [{ sku: "A", quantity: 2, unitPrice: 3.5, note: null }, { sku: "B", quantity: 1, unitPrice: 4, note: "" }],
            metadata: { ["__proto__"]: { retained: true }, constructor: "own-document-key", flags: [false, "", null, 0] }
          } });
          return true;
        }
        export async function echoDocument(input: {
          "__proto__"?: { retained: boolean }; constructor?: string; flags: (boolean | string | number | null)[]
        }) {
          "use server";
          return input;
        }`,
        },
        {
          path: "src/App.tsx",
          source: `import { action, query } from "@solidjs/router";
        import { createMemo } from "solid-js";
        import { echoDocument, listOrders, saveOrder } from "./operations";
        export const ordersQuery = query(listOrders, "json-documents");
        export const saveOrderAction = action(saveOrder, "save-order");
        export const echoDocumentAction = action(echoDocument, "echo-document");
        export function App() {
          const rows = createMemo(() => ordersQuery());
          return <div>{JSON.stringify(rows())}</div>;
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
    const router = deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness,
      generatedRootEntrySlot: "src/App.tsx#App",
    });
    const data = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences,
      queryReferences: project.nativeRouterQueryReferences.serverReferences,
      queryCensus: project.nativeRouterQueries,
      routerTree: router,
      routerActions: project.nativeRouterActions,
    });
    const artifact = await buildAcceptedProjectArtifact({
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      project,
      tenantId,
      coordinate: { kind: "publication", versionId: tenantId, carrierPath: "src/operations.tsx" },
      nativeSolidDataOperations: data,
    });
    if (!artifact.nativeSolidDataOperations) throw new Error("native data artifact missing");
    const operations = decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations);
    const query = operations.serverReferences.find(
      (row) => row.exportName === "listOrders" && row.transport === "query",
    )!;
    const action = operations.serverReferences.find(
      (row) => row.exportName === "saveOrder" && row.transport === "operation",
    )!;
    const echo = operations.serverReferences.find(
      (row) => row.exportName === "echoDocument" && row.transport === "operation",
    )!;
    const ordersQuery = operations.queries.find(
      (row) => row.sourceServerReferenceId === query.serverReferenceId,
    )!;
    const read = operations.reads.find(
      (row) => row.settlement === "active-key" && row.queryId === ordersQuery.queryId,
    )!;
    const leafRouteId = operations.router.routes.find((row) => row.children.length === 0)!.routeId;
    expect(read).toBeDefined();
    await new FsArtifactStore(root).publish(artifact);
    const journal = createInvocationJournalPg({
      database: createPgDatabasePort(database.pool),
      reportSystemFault() {},
    });
    let target: OperationInvocationService | undefined;
    const operationInvocation: OperationInvocationService = {
      invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
      owns: (reference, pinned) => target?.owns(reference, pinned) ?? false,
      invoke(...args) {
        if (!target) throw new Error("invocation not bound");
        return target.invoke(...args);
      },
    };
    let ordinal = 0;
    const observed: unknown[] = [];
    const budgets = { allocPerRequest: 100_000_000, residueDeadlineMs: 2_000 };
    const start = async () => {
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
      const next = new ServerHost({
        tenantId,
        artifactRoot: root,
        port,
        pg: database.config,
        authToken: "json-result-test",
        budgets,
        runtimePackageMaterialIdentity: `b3:${"e".repeat(32)}`,
        artifactPins: pins,
        operationInvocation,
        applicationDatabasePort: database.port(),
        anonymousPerimeter: perimeter.ok,
        anonymousPerimeterRecordSink() {},
      });
      host = next;
      const authority = next.operationServingAuthority();
      const serving = {
        ...authority,
        async invokeModule(input: Parameters<NonNullable<typeof authority.invokeModule>>[0]) {
          const value = await authority.invokeModule!(input);
          if (Array.isArray(value)) observed.push(...value);
          return value;
        },
      };
      target = createOperationInvocationService({
        serving,
        runtime: createServerOperationRuntime({
          tenantId,
          serving,
          sessionStore: { currentSession: () => next.anonymousSessionIncarnation() },
          invocationStore: { currentHandle: () => undefined },
          journal,
          budgets,
          querySnapshotAttemptFor: (image) => querySnapshotAttemptForHost(next, image),
          mintInvocationId: () => mintInvocationId(`inv:${tenantId}:${++ordinal}`),
        }),
      });
      await next.listen();
      await next.activate(artifact.v);
    };
    await start();
    let flightPayload: unknown;
    const queryArguments = encodeTransportTuple([]);
    if (!queryArguments.ok) throw new Error("query argument tuple missing");
    const client = (flight = false) => {
      const transport = createHttpInvocationTransport({
        fetch: (input, init) => {
          const headers = new Headers(init.headers);
          headers.set("authorization", "Bearer json-result-test");
          headers.set("sec-fetch-site", "same-origin");
          if (flight) {
            const activeKeys = encodeActiveQueryKeyRequest({
              revision: ACTIVE_QUERY_KEYS_REVISION,
              leafRouteId,
              matches: [{ routeId: leafRouteId, params: {} }],
              keys: [
                {
                  queryUseSiteId: read.queryUseSiteId,
                  queryVersion: read.queryVersion,
                  encodedArguments: queryArguments.encoded,
                },
              ],
            });
            if (!activeKeys) throw new Error("active keys missing");
            headers.set("referer", `http://127.0.0.1:${host!.port()}/`);
            headers.set("x-single-flight", "true");
            headers.set(ACTIVE_QUERY_KEYS_HEADER, activeKeys);
          }
          return fetch(`http://127.0.0.1:${host!.port()}${input}`, { ...init, headers });
        },
      });
      if (flight)
        transport.installSolidServerFunctionClient!({
          responseHandler: {
            handle() {},
            decoded(_response, context) {
              flightPayload = context.payload;
            },
          },
        });
      return transport;
    };
    const readRows = async () => {
      const accepted = await client().acceptServerReference!({
        serverReferenceId: query.serverReferenceId,
        transport: "query",
        args: [],
        signal: new AbortController().signal,
      });
      if (!accepted.ok) throw new Error(`query refused: ${JSON.stringify(accepted)}`);
      const result = await accepted.settlement;
      expect(observed[0]).toEqual({ id: storedId, title: "already stored", lines, metadata });
      expect(result, JSON.stringify(result)).toMatchObject({ status: "succeeded" });
      if (result.status !== "succeeded") throw new Error(`query failed: ${JSON.stringify(result)}`);
      return result.result;
    };
    const stored = [{ id: storedId, title: "already stored", lines, metadata }];
    expect(await readRows()).toEqual(stored);
    for (const document of [{ flags: [false, "", null, 0] }, metadata]) {
      const echoed = await client().acceptServerReference!({
        serverReferenceId: echo.serverReferenceId,
        transport: "operation",
        args: [document],
        signal: new AbortController().signal,
      });
      if (!echoed.ok) throw new Error(`JSON argument refused: ${JSON.stringify(echoed)}`);
      const echoedResult = await echoed.settlement;
      expect(echoedResult, JSON.stringify(echoedResult)).toMatchObject({
        status: "succeeded",
        result: document,
      });
      if (echoedResult.status !== "succeeded") throw new Error("JSON argument echo failed");
      expect(Object.hasOwn(echoedResult.result as object, "__proto__")).toBe(
        Object.hasOwn(document, "__proto__"),
      );
    }
    const accepted = await client(true).acceptServerReference!({
      serverReferenceId: action.serverReferenceId,
      transport: "operation",
      args: ["new JSON order"],
      signal: new AbortController().signal,
    });
    if (!accepted.ok) throw new Error(`action refused: ${JSON.stringify(accepted)}`);
    expect(await accepted.settlement).toMatchObject({ status: "succeeded", result: true });
    const physical = (
      await database.query(`select id,title,lines,metadata from public."${table}" order by title`)
    ).rows;
    expect(physical).toEqual([
      stored[0],
      { id: expect.any(String), title: "new JSON order", lines, metadata },
    ]);
    expect(flightPayload).toEqual(
      expect.objectContaining({ value: true, data: { "json-documents[]": physical } }),
    );
    expect(await readRows()).toEqual(physical);
    for (const row of physical) {
      expect(Object.hasOwn(row.metadata, "__proto__")).toBe(true);
      expect(Object.getPrototypeOf(row.metadata)).toBe(Object.prototype);
    }
    expect(Object.hasOwn(Object.prototype, "retained")).toBe(false);
    await host!.close();
    target = undefined;
    await start();
    expect(await readRows()).toEqual(physical);
  } finally {
    await host?.close();
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
