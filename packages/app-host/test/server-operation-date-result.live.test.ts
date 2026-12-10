import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHttpInvocationTransport } from "@karst/client-runtime";
import { decodeNativeSolidDataOperations, type ReleaseImageId } from "@karst/atlas";
import {
  ACTIVE_QUERY_KEYS_HEADER,
  ACTIVE_QUERY_KEYS_REVISION,
  encodeActiveQueryKeyRequest,
} from "@karst/server-operation/query";
import { encodeTransportTuple, TRANSPORT_CODEC_HEADER } from "@karst/server-operation";
import { mintInvocationId } from "@karst/server-operation/host";
import { renderKarstMetadataDdl } from "@karst/db/shape";
import { expect, test } from "vitest";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { createPgDatabasePort } from "../src/database-port.js";
import {
  querySnapshotAttemptForHost,
  querySnapshotProducerForHost,
  ServerHost,
} from "../src/host.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import {
  createOperationInvocationService,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import { createServerOperationRuntime } from "../src/server-operation-runtime.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";

test("stored collection dates survive query, single-flight action refresh and host restart", async () => {
  const suffix = globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const tenantId = `date-result-${suffix}`;
  const table = `date_task_${suffix}`;
  const due = "2026-10-15T00:00:00.000Z";
  const previousDue = "2026-10-14T00:00:00.000Z";
  const database = await openPostgresTestDatabase();
  const root = await mkdtemp(join(tmpdir(), "date-result-live-"));
  let host: ServerHost | undefined;
  try {
    await database.exec(renderKarstMetadataDdl());
    await database.exec(INVOCATION_JOURNAL_DDL);
    await database.exec(`create table public."${table}" (
      id uuid primary key, title text not null, "dueDate" timestamptz
    )`);
    await database.query(`insert into public."${table}" (id,title,"dueDate") values ($1,$2,$3)`, [
      globalThis.crypto.randomUUID(),
      "already stored",
      new Date(previousDue),
    ]);
    const pins = { programId: `program:${tenantId}`, activationId: `activation:${tenantId}` };
    const project = await deriveProject(
      [
        {
          path: "src/schema.tsx",
          source: `import { collection } from "karst/db";
        export const Tasks = collection("${table}", {
          title: { type: "text", required: true }, dueDate: { type: "date" }
        });`,
        },
        {
          path: "src/operations.tsx",
          source: `import { GET } from "@solidjs/web/server-functions";
        import { create, find } from "karst/db";
        export const listTasks = GET(async () => {
          "use server";
          return find({ collection: "${table}", select: { title: true, dueDate: true }, sort: [{ title: "asc" }], limit: null });
        });
        export const echoDate = GET(async (dueDate: Date) => {
          "use server";
          return dueDate;
        });
        export const readUnit = GET(async (key: string): Promise<void> => {
          "use server";
          if (key === "never") return;
        });
        export async function saveTask(title: string, dueDate: string) {
          "use server";
          await create({ collection: "${table}", data: { title, dueDate: new Date(dueDate + "T00:00:00.000Z") } });
          return true;
        }
        export async function saveDateTask(title: string, dueDate: Date) {
          "use server";
          await create({ collection: "${table}", data: { title, dueDate } });
          return dueDate;
        }
        export const echoOptionalRecord = GET(async (input: { id?: string | null; dueDate?: Date }) => {
          "use server";
          return input;
        });
        export async function saveOptionalTask(input: { id?: string; projectId: string; title: string; notes: string; priority: string; dueDate: Date }) {
          "use server";
          await create({ collection: "${table}", data: { title: input.title, dueDate: input.dueDate } });
          return { hasId: Object.hasOwn(input, "id"), input };
        }`,
        },
        {
          path: "src/App.tsx",
          source: `import { action, query } from "@solidjs/router";
        import { createMemo } from "solid-js";
        import { echoDate, echoOptionalRecord, listTasks, readUnit, saveDateTask, saveOptionalTask, saveTask } from "./operations";
        export const tasksQuery = query(listTasks, "dated-tasks");
        export const dateQuery = query(echoDate, "date-echo");
        export const readUnitQuery = query(readUnit, "read-unit");
        export const optionalQuery = query(echoOptionalRecord, "optional-record");
        export const saveTaskAction = action(saveTask, "save-task");
        export const saveDateTaskAction = action(saveDateTask, "save-date-task");
        export const saveOptionalTaskAction = action(saveOptionalTask, "save-optional-task");
        export function App() {
          const tasks = createMemo(() => tasksQuery());
          const date = createMemo(() => dateQuery(new Date("2026-10-15T00:00:00.000Z")));
          const unit = createMemo(() => readUnitQuery("key"));
          const optional = createMemo(() => optionalQuery({ id: undefined }));
          return <div>{String(tasks())}{String(date())}{String(unit())}{String(optional())}</div>;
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
      (row) => row.exportName === "listTasks" && row.transport === "query",
    )!;
    const dateQuery = operations.serverReferences.find(
      (row) => row.exportName === "echoDate" && row.transport === "query",
    )!;
    const unitQuery = operations.serverReferences.find(
      (row) => row.exportName === "readUnit" && row.transport === "query",
    )!;
    const action = operations.serverReferences.find(
      (row) => row.exportName === "saveTask" && row.transport === "operation",
    )!;
    const dateAction = operations.serverReferences.find(
      (row) => row.exportName === "saveDateTask" && row.transport === "operation",
    )!;
    const optionalQuery = operations.serverReferences.find(
      (row) => row.exportName === "echoOptionalRecord" && row.transport === "query",
    )!;
    const optionalAction = operations.serverReferences.find(
      (row) => row.exportName === "saveOptionalTask" && row.transport === "operation",
    )!;
    const tasksQuery = operations.queries.find(
      (row) => row.sourceServerReferenceId === query.serverReferenceId,
    )!;
    const read = operations.reads.find(
      (row) => row.settlement === "active-key" && row.queryId === tasksQuery.queryId,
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
    let servedImage: ReleaseImageId | undefined;
    const observedDates: number[] = [];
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
        authToken: "date-result-test",
        budgets,
        runtimePackageMaterialIdentity: `b3:${"d".repeat(32)}`,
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
          if (Array.isArray(value))
            for (const row of value) {
              if (row.dueDate instanceof Date) observedDates.push(row.dueDate.getTime());
            }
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
          querySnapshotAttemptFor: (image) => {
            servedImage = image;
            return querySnapshotAttemptForHost(next, image);
          },
          mintInvocationId: () => mintInvocationId(`inv:${tenantId}:${++ordinal}`),
        }),
      });
      await next.listen();
      await next.activate(artifact.v);
    };
    await start();
    let flightPayload: unknown;
    const responseBodies: { readonly flight: boolean; readonly body: string }[] = [];
    const queryArguments = encodeTransportTuple([]);
    if (!queryArguments.ok) throw new Error("query argument tuple missing");
    const client = (flight = false) => {
      const transport = createHttpInvocationTransport({
        fetch: (input, init) => {
          const headers = new Headers(init.headers);
          headers.set("authorization", "Bearer date-result-test");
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
          return fetch(`http://127.0.0.1:${host!.port()}${input}`, { ...init, headers }).then(
            async (response) => {
              responseBodies.push({ flight, body: await response.clone().text() });
              return response;
            },
          );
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
      expect(observedDates).toContain(Date.parse(previousDue));
      expect(result, JSON.stringify(result)).toMatchObject({ status: "succeeded" });
      if (result.status !== "succeeded") throw new Error(`query failed: ${JSON.stringify(result)}`);
      return result.result;
    };
    expect(await readRows()).toEqual([{ title: "already stored", dueDate: new Date(previousDue) }]);
    const dateRead = await client().acceptServerReference!({
      serverReferenceId: dateQuery.serverReferenceId,
      transport: "query",
      args: [new Date(due)],
      signal: new AbortController().signal,
    });
    if (!dateRead.ok) throw new Error(`Date query refused: ${JSON.stringify(dateRead)}`);
    expect(await dateRead.settlement).toMatchObject({ status: "succeeded", result: new Date(due) });
    for (const input of [
      {},
      { id: undefined },
      { id: null },
      { id: undefined, dueDate: new Date(due) },
    ]) {
      const optionalRead = await client().acceptServerReference!({
        serverReferenceId: optionalQuery.serverReferenceId,
        transport: "query",
        args: [input],
        signal: new AbortController().signal,
      });
      if (!optionalRead.ok)
        throw new Error(`optional query refused: ${JSON.stringify(optionalRead)}`);
      const settled = await optionalRead.settlement;
      expect(settled).toMatchObject({ status: "succeeded", result: input });
      if (settled.status !== "succeeded") throw new Error("optional query failed");
      expect(Object.hasOwn(settled.result as object, "id")).toBe(Object.hasOwn(input, "id"));
    }
    const unknownCodec = await fetch(
      `http://127.0.0.1:${host!.port()}/_server/data/${encodeURIComponent(query.serverReferenceId)}?args=[]`,
      {
        headers: {
          authorization: "Bearer date-result-test",
          "sec-fetch-site": "same-origin",
          [TRANSPORT_CODEC_HEADER]: "unknown",
        },
      },
    );
    expect(unknownCodec.status).toBe(400);
    expect(await unknownCodec.json()).toMatchObject({ code: "KST_SERVER_ARGUMENTS_INVALID" });
    const unitRead = await client().acceptServerReference!({
      serverReferenceId: unitQuery.serverReferenceId,
      transport: "query",
      args: ["key"],
      signal: new AbortController().signal,
    });
    if (!unitRead.ok)
      throw new Error(`unit query refused before acceptance: ${JSON.stringify(unitRead)}`);
    expect(await unitRead.settlement).toMatchObject({
      status: "failed",
      fault: {
        code: "KST_SERVER_RESULT_NOT_TRANSPORTABLE",
        fault: "user",
        repair: { params: { operation: "readUnit", path: "result", type: "undefined" } },
      },
    });
    const accepted = await client(true).acceptServerReference!({
      serverReferenceId: action.serverReferenceId,
      transport: "operation",
      args: ["new dated task", "2026-10-15"],
      signal: new AbortController().signal,
    });
    if (!accepted.ok) throw new Error(`action refused: ${JSON.stringify(accepted)}`);
    expect(await accepted.settlement).toMatchObject({ status: "succeeded", result: true });
    const created = [
      { title: "already stored", dueDate: new Date(previousDue) },
      { title: "new dated task", dueDate: new Date(due) },
    ];
    expect(flightPayload).toMatchObject({ value: true, data: { "dated-tasks[]": created } });
    // Each minted binding carries its route's read tables; a route with no reads has a proven empty set.
    const boundDependency = (body: string | undefined) => {
      const handle = /"binding",\["value","([A-Za-z0-9_-]+)"\]/.exec(body ?? "")?.[1];
      return querySnapshotProducerForHost(host!, servedImage!)?.lookup(handle ?? "")?.dependency;
    };
    const taskReads = { kind: "tables", tables: new Set([table]) };
    expect(boundDependency(responseBodies[0]?.body)).toEqual(taskReads);
    expect(boundDependency(responseBodies[1]?.body)).toEqual({ kind: "tables", tables: new Set() });
    expect(boundDependency(responseBodies.find((response) => response.flight)?.body)).toEqual(
      taskReads,
    );
    const dateAccepted = await client().acceptServerReference!({
      serverReferenceId: dateAction.serverReferenceId,
      transport: "operation",
      args: ["native date argument", new Date(due)],
      signal: new AbortController().signal,
    });
    if (!dateAccepted.ok) throw new Error(`Date action refused: ${JSON.stringify(dateAccepted)}`);
    expect(await dateAccepted.settlement).toMatchObject({
      status: "succeeded",
      result: new Date(due),
    });
    const optionalInput = {
      id: undefined,
      projectId: "project",
      title: "optional record task",
      notes: "all fields",
      priority: "High",
      dueDate: new Date(due),
    };
    const optionalAccepted = await client(true).acceptServerReference!({
      serverReferenceId: optionalAction.serverReferenceId,
      transport: "operation",
      args: [optionalInput],
      signal: new AbortController().signal,
    });
    if (!optionalAccepted.ok)
      throw new Error(`optional action refused: ${JSON.stringify(optionalAccepted)}`);
    const optionalSettled = await optionalAccepted.settlement;
    expect(optionalSettled).toMatchObject({
      status: "succeeded",
      result: { hasId: true, input: optionalInput },
    });
    if (optionalSettled.status !== "succeeded") throw new Error("optional action failed");
    expect(Object.hasOwn((optionalSettled.result as { input: object }).input, "id")).toBe(true);
    const expected = [
      created[0],
      { title: "native date argument", dueDate: new Date(due) },
      created[1],
      { title: "optional record task", dueDate: new Date(due) },
    ];
    expect(flightPayload).toMatchObject({
      value: { hasId: true, input: optionalInput },
      data: { "dated-tasks[]": expected },
    });
    expect(await readRows()).toEqual(expected);
    expect(
      (await database.query(`select title, "dueDate" from public."${table}" order by title`)).rows,
    ).toEqual(expected);
    await host!.close();
    target = undefined;
    await start();
    expect(await readRows()).toEqual(expected);
    expect(
      (await database.query(`select title, "dueDate" from public."${table}" order by title`)).rows,
    ).toEqual(expected);
  } finally {
    await host?.close();
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
