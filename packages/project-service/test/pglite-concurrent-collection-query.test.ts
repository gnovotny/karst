import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { createHttpInvocationTransport } from "../../client-runtime/src/index.js";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import {
  ACTIVE_QUERY_KEYS_HEADER,
  ACTIVE_QUERY_KEYS_REVISION,
  encodeActiveQueryKeyRequest,
} from "../../server-operation/src/query/index.js";
import { encodeTransportTuple } from "../../server-operation/src/index.js";
import { mintInvocationId } from "../../server-operation/src/identity.js";
import { renderKarstMetadataDdl } from "../../db/src/shape/index.js";
import { expect, test } from "vitest";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { FsArtifactStore } from "../../app-host/src/artifact-store.js";
import { querySnapshotAttemptForHost, ServerHost } from "../../app-host/src/host.js";
import { createInvocationJournalPg } from "../../app-host/src/invocation-journal-pg.js";
import {
  createOperationInvocationService,
  type OperationInvocationService,
} from "../../app-host/src/operation-ingress.js";
import { createServerOperationRuntime } from "../../app-host/src/server-operation-runtime.js";
import { validateAnonymousPerimeterConfig } from "../../app-host/src/local-anonymous-perimeter.js";
import {
  connectBorrowedPGlite,
  startPGliteWorkerServer,
  type BorrowedPGlite,
  type RunningPGliteWorkerServer,
} from "../src/pglite-transport.js";

test("parallel collection finds serve stored projects and refresh a committed action over borrowed PGlite", async () => {
  const suffix = globalThis.crypto.randomUUID().replaceAll("-", "");
  const tenantId = `parallel-query-${suffix}`;
  const root = await mkdtemp(join(tmpdir(), "parallel-collection-query-"));
  let worker: RunningPGliteWorkerServer | undefined;
  let borrowed: BorrowedPGlite | undefined;
  let host: ServerHost | undefined;
  try {
    const database = new PGlite(join(root, "data"));
    await database.waitReady;
    await database.exec(renderKarstMetadataDdl());
    await database.exec(`create table public.projects (id uuid primary key, name text not null);
      create table public.tasks (id uuid primary key, "projectId" uuid,
        title text not null, notes text, priority text not null, "dueDate" timestamptz, done boolean not null);`);
    await database.query("insert into public.projects values ($1,'Atlas'), ($2,'Beacon')", [
      globalThis.crypto.randomUUID(),
      globalThis.crypto.randomUUID(),
    ]);
    const binding = {
      revision: 1 as const,
      projectInstanceId: `local-app:${suffix}`,
      incarnation: `worker:${suffix}`,
      token: suffix,
      manifestDigest: `b3:${suffix}`,
    };
    worker = await startPGliteWorkerServer({
      dataDir: join(root, "data"),
      database,
      binding,
      socketPath: join(root, "sockets", "db.sock"),
    });
    borrowed = await connectBorrowedPGlite({ socketPath: worker.socketPath, binding });
    const pins = { programId: `program:${tenantId}`, activationId: `activation:${tenantId}` };
    const project = await deriveProject(
      [
        {
          path: "src/schema.tsx",
          source: `import { collection } from "karst/db";
        export const Project = collection("projects", { name: { type: "text", required: true } });
        export const Task = collection("tasks", {
          project: { type: "relationship", collection: "projects", required: true },
          title: { type: "text", required: true }, notes: { type: "text" },
          priority: { type: "enum", values: ["Low", "Normal", "High"], required: true, default: "Normal" },
          dueDate: { type: "date" }, done: { type: "boolean", required: true, default: false }
        });`,
        },
        {
          path: "src/operations.tsx",
          source: `import { GET } from "@solidjs/web/server-functions";
        import { create, find } from "karst/db";
        export const listData = GET(async () => {
          "use server";
          const [projects, tasks] = await Promise.all([
            find({ collection: "projects", select: { id: true, name: true }, sort: [{ name: "asc" }], limit: null }),
            find({ collection: "tasks", select: { id: true, projectId: true, title: true, notes: true, priority: true, dueDate: true, done: true }, sort: [{ title: "asc" }], limit: null }),
          ]);
          return { projects, tasks };
        });
        export async function addProject(name: string) {
          "use server";
          return create({ collection: "projects", data: { name }, select: { id: true } });
        }`,
        },
        {
          path: "src/app.tsx",
          source: `import { action, query } from "@solidjs/router";
        import { createMemo } from "solid-js";
        import { addProject, listData } from "./operations";
        export const dataQuery = query(listData, "parallel-data");
        export const addProjectAction = action(addProject, "add-project");
        export function App() { const data = createMemo(() => dataQuery()); return <div>{String(data())}</div>; }`,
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
      throw new Error("native witness missing");
    const router = deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness,
      generatedRootEntrySlot: "src/app.tsx#App",
    });
    const native = assembleNativeSolidDataOperations({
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
      nativeSolidDataOperations: native,
    });
    if (!artifact.nativeSolidDataOperations) throw new Error("native artifact missing");
    const catalog = decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations);
    const query = catalog.serverReferences.find(
      (row) => row.exportName === "listData" && row.transport === "query",
    )!;
    const action = catalog.serverReferences.find(
      (row) => row.exportName === "addProject" && row.transport === "operation",
    )!;
    const queryRecord = catalog.queries.find(
      (row) => row.sourceServerReferenceId === query.serverReferenceId,
    )!;
    const read = catalog.reads.find(
      (row) => row.settlement === "active-key" && row.queryId === queryRecord.queryId,
    )!;
    const leafRouteId = catalog.router.routes.find((row) => row.children.length === 0)!.routeId;
    expect(read).toBeDefined();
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
    const operationInvocation: OperationInvocationService = {
      invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
      owns: (reference, pinned) => target?.owns(reference, pinned) ?? false,
      invoke(...args) {
        if (!target) throw new Error("invocation not bound");
        return target.invoke(...args);
      },
    };
    const budgets = { allocPerRequest: 100_000_000, residueDeadlineMs: 2_000 };
    host = new ServerHost({
      tenantId,
      artifactRoot: root,
      port,
      pg: { host: "127.0.0.1", port: 5432, user: "unused", password: "unused", database: "unused" },
      authToken: "parallel-query-test",
      budgets,
      runtimePackageMaterialIdentity: `b3:${"d".repeat(32)}`,
      artifactPins: pins,
      operationInvocation,
      applicationDatabasePort: borrowed.port,
      anonymousPerimeter: perimeter.ok,
      anonymousPerimeterRecordSink() {},
    });
    const serving = host.operationServingAuthority();
    let ordinal = 0;
    target = createOperationInvocationService({
      serving,
      runtime: createServerOperationRuntime({
        tenantId,
        serving,
        sessionStore: { currentSession: () => host!.anonymousSessionIncarnation() },
        invocationStore: { currentHandle: () => undefined },
        journal: createInvocationJournalPg({
          database: borrowed.hostPort,
          reportSystemFault() {},
        }),
        budgets,
        querySnapshotAttemptFor: (image) => querySnapshotAttemptForHost(host!, image),
        mintInvocationId: () => mintInvocationId(`inv:${tenantId}:${++ordinal}`),
      }),
    });
    await host.listen();
    await host.activate(artifact.v);
    const args = encodeTransportTuple([]);
    if (!args.ok) throw new Error("query args missing");
    let flightPayload: unknown;
    const client = (flight = false) => {
      const transport = createHttpInvocationTransport({
        fetch: (input, init) => {
          const headers = new Headers(init.headers);
          headers.set("authorization", "Bearer parallel-query-test");
          headers.set("sec-fetch-site", "same-origin");
          if (flight) {
            const keys = encodeActiveQueryKeyRequest({
              revision: ACTIVE_QUERY_KEYS_REVISION,
              leafRouteId,
              matches: [{ routeId: leafRouteId, params: {} }],
              keys: [
                {
                  queryUseSiteId: read.queryUseSiteId,
                  queryVersion: read.queryVersion,
                  encodedArguments: args.encoded,
                },
              ],
            });
            if (!keys) throw new Error("query keys missing");
            headers.set("referer", `${origin}/`);
            headers.set("x-single-flight", "true");
            headers.set(ACTIVE_QUERY_KEYS_HEADER, keys);
          }
          return fetch(`${origin}${input}`, { ...init, headers });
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
    const readData = async () => {
      const accepted = await client().acceptServerReference!({
        serverReferenceId: query.serverReferenceId,
        transport: "query",
        args: [],
        signal: new AbortController().signal,
      });
      if (!accepted.ok) throw new Error(`query refused: ${JSON.stringify(accepted)}`);
      const result = await accepted.settlement;
      expect(result, JSON.stringify(result)).toMatchObject({ status: "succeeded" });
      if (result.status !== "succeeded") throw new Error("query failed");
      return result.result;
    };
    expect(await readData()).toMatchObject({
      projects: [{ name: "Atlas" }, { name: "Beacon" }],
      tasks: [],
    });
    const accepted = await client(true).acceptServerReference!({
      serverReferenceId: action.serverReferenceId,
      transport: "operation",
      args: ["Cedar"],
      signal: new AbortController().signal,
    });
    if (!accepted.ok) throw new Error(`action refused: ${JSON.stringify(accepted)}`);
    expect(await accepted.settlement).toMatchObject({ status: "succeeded" });
    const expected = {
      projects: [{ name: "Atlas" }, { name: "Beacon" }, { name: "Cedar" }],
      tasks: [],
    };
    expect(flightPayload).toMatchObject({ data: { "parallel-data[]": expected } });
    expect(await readData()).toMatchObject(expected);
    await borrowed.source.transaction(async (session) => {
      expect((await session.query("select name from public.projects order by name")).rows).toEqual([
        { name: "Atlas" },
        { name: "Beacon" },
        { name: "Cedar" },
      ]);
    });
  } finally {
    await host?.close();
    await borrowed?.close();
    await worker?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
