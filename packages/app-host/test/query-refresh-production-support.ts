import { mkdtemp } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ReleaseImageId } from "@karst/atlas";
import { createMemoryJournal, mintInvocationId } from "@karst/server-operation/host";
import {
  createHttpQueryRefreshTransport,
  type QueryRefreshEvent,
  type SolidServerFunctionClientAdapter,
} from "@karst/client-runtime";
import {
  createLiveQueryRefreshCoordinator,
  LIVE_QUERY_PROVIDER_SYMBOL,
} from "../../client-runtime/src/image/live-query-refresh.js";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import { deriveProject } from "../../authoring/src/project-derive.js";

import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import type { DatabasePort } from "../src/database-port.js";
import {
  ServerHost,
  type HostInternalDiagnosticSink,
  applicationTransactionRunnerForHost,
  querySnapshotAttemptForHost,
  querySnapshotFaultForHost,
  querySnapshotProducerForHost,
  querySnapshotRecoveryForHost,
} from "../src/host.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import { createOperationInvocationService } from "../src/operation-ingress.js";
import { QUERY_REFRESH_BINDING_HEADER } from "../src/query-snapshot-producer.js";
import { createServerOperationRuntime } from "../src/server-operation-runtime.js";

const HOST_PINS = Object.freeze({
  programId: "program:query-refresh-production",
  activationId: "activation:query-refresh-production",
});
const HOST_TOKEN = "operator-query-refresh-production";
const HOST_RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;
const HOST_BUDGETS = {
  allocPerRequest: 20_000,
  residueDeadlineMs: 2_000,
} as const;
const ROW_SELECT_RESULT_TYPE = "Promise<readonly { id: string; title: string }[]>";

export const QUERY_REFRESH_PRODUCTION_TIMEOUT_MS = 20_000;
/**
 * Source-only pending-attachment and reconnect grace for deterministic expiry
 * tests. Long enough for GET-then-POST attach on a loaded host; short enough
 * that waitUntil still fails closed inside the production HTTP timeout.
 */
export const QUERY_REFRESH_TEST_DISCONNECT_GRACE_MS = 250;

type PublicQuery = ((title: string) => Promise<unknown>) & {
  readonly key: string;
  readonly keyFor: (title: string) => string;
};

async function unusedLoopbackPort(): Promise<number> {
  const reservation = createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", resolve);
  });
  const address = reservation.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => {
    reservation.close((error) => (error === undefined ? resolve() : reject(error)));
  });
  return address.port;
}

async function nativeQueryArtifact(version: string, tenantId: string) {
  const project = await deriveProject(
    [
      {
        path: "app/linked.tsx",
        source: `
import { query } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { createMemo } from "solid-js";
import { listNotes, listTaskNotes, listTasks, listWide } from "./query";
export const getTasks = withLiveRefresh(query(listTasks, "tasks"));
export const getNotes = withLiveRefresh(query(listNotes, "notes"));
export const getTaskNotes = withLiveRefresh(query(listTaskNotes, "task-notes"));
export const getWide = withLiveRefresh(query(listWide, "wide"));
export function QueryRefreshSubject() {
  const rows = createMemo(() => getTasks("alpha"));
  const notes = createMemo(() => getNotes("alpha"));
  const joined = createMemo(() => getTaskNotes("alpha"));
  const wide = createMemo(() => getWide("alpha"));
  return <div>{rows()}{notes()}{joined()}{wide()}</div>;
}
`,
      },
      {
        path: "app/query.tsx",
        source: `
"use esm";
import { GET } from "@solidjs/web/server-functions";
import { eq } from "drizzle-orm";
import { drizzle } from "karst/db";
import { note, task } from "karst/db/schema";
export const listTasks = GET(async (title: string): ${ROW_SELECT_RESULT_TYPE} => {
  "use server";
  return drizzle.select({ id: task.id, title: task.title })
    .from(task)
    .where(eq(task.title, title));
});
export const listNotes = GET(async (title: string): ${ROW_SELECT_RESULT_TYPE} => {
  "use server";
  return drizzle.select({ id: note.id, title: note.title })
    .from(note)
    .where(eq(note.title, title));
});
export const listTaskNotes = GET(async (title: string): ${ROW_SELECT_RESULT_TYPE} => {
  "use server";
  return drizzle.select({ id: task.id, title: note.title })
    .from(task)
    .innerJoin(note, eq(note.title, task.title))
    .where(eq(task.title, title));
});
export const listWide = GET(async (title: string): ${ROW_SELECT_RESULT_TYPE} => {
  "use server";
  const db = drizzle;
  return db.select({ id: task.id, title: task.title })
    .from(task)
    .where(eq(task.title, title));
});
`,
      },
      {
        path: "app/schema.ts",
        source:
          'import { collection } from "karst/db";\n' +
          'export const Task = collection("task", { title: { type: "text", required: true } });\n' +
          'export const Note = collection("note", { title: { type: "text", required: true } });\n',
      },
    ],
    { routing: undefined, artifactPins: HOST_PINS },
  );
  if (
    project.nativeServerReferences === undefined ||
    project.nativeRouterQueryReferences === undefined ||
    project.nativeRouterQueries === undefined ||
    project.nativeSolidDataCompileWitness === undefined ||
    project.nativeRouterActions === undefined
  ) {
    throw new Error("native query fixture derivation incomplete");
  }
  const nativeSolidDataOperations = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences,
    queryReferences: project.nativeRouterQueryReferences.serverReferences,
    queryCensus: project.nativeRouterQueries,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness,
      generatedRootEntrySlot: "app/linked.tsx#QueryRefreshSubject",
    }),
    routerActions: project.nativeRouterActions,
  });
  const artifact = await buildAcceptedProjectArtifact({
    project,
    tenantId,
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    coordinate: {
      kind: "publication",
      versionId: version,
      carrierPath: "app/linked.tsx",
    },
    nativeSolidDataOperations,
  });
  const references = project.nativeRouterQueryReferences.serverReferences;
  const referenceId = (exportName: keyof ProductionQueryReferences): string => {
    const reference = references.find((row) => row.exportName === exportName);
    if (reference === undefined) throw new Error(`native query reference ${exportName} missing`);
    return reference.serverReferenceId;
  };
  const queryReferenceIds: ProductionQueryReferences = Object.freeze({
    listTasks: referenceId("listTasks"),
    listNotes: referenceId("listNotes"),
    listTaskNotes: referenceId("listTaskNotes"),
    listWide: referenceId("listWide"),
  });
  return {
    artifact,
    queryReferenceIds,
  };
}

function queryGetPath(serverReferenceId: string, args: readonly unknown[] = ["alpha"]): string {
  return (
    `/_server/data/${encodeURIComponent(serverReferenceId)}` +
    `?args=${encodeURIComponent(JSON.stringify(args))}`
  );
}

/** Reads `task`, `note`, both through a join, and `task` through an aliased root (`db.*` envelope). */
interface ProductionQueryReferences {
  readonly listTasks: string;
  readonly listNotes: string;
  readonly listTaskNotes: string;
  readonly listWide: string;
}

export interface ProductionQueryHost {
  readonly host: ServerHost;
  readonly origin: string;
  readonly releaseImageId: ReleaseImageId;
  /** The `listTasks` reference. */
  readonly queryReferenceId: string;
  readonly queryReferenceIds: ProductionQueryReferences;
  readonly root: string;
}

export async function openProductionQueryHost(input: {
  readonly version: string;
  readonly tenantId: string;
  readonly port: DatabasePort;
  readonly queryRefreshDisconnectGraceMs?: number;
  readonly queryRefreshRetryDelayMs?: number;
  /** Receives the operator-side refusal reports the uniform 403 hides from the caller. */
  readonly diagnosticSink?: HostInternalDiagnosticSink;
}): Promise<ProductionQueryHost> {
  const native = await nativeQueryArtifact(input.version, input.tenantId);
  const root = await mkdtemp(join(tmpdir(), "query-refresh-production-host-"));
  await new FsArtifactStore(root).publish(native.artifact);
  const listenPort = await unusedLoopbackPort();
  const origin = `http://127.0.0.1:${listenPort}`;
  const checked = validateAnonymousPerimeterConfig({
    localAppId: `local-app:${native.artifact.tenantId}`,
    bindAddress: "127.0.0.1",
    advertisedBaseUrl: origin,
    origin,
    cors: { kind: "none" },
    zeroVehicle: "none",
  });
  if ("refusal" in checked) throw new Error(checked.refusal.message);
  let invocationTarget: ReturnType<typeof createOperationInvocationService> | undefined;
  const host = new ServerHost({
    tenantId: native.artifact.tenantId,
    artifactRoot: root,
    port: listenPort,
    pg: {
      host: "127.0.0.1",
      port: 5432,
      user: "test",
      password: "test",
      database: "test",
    },
    authToken: HOST_TOKEN,
    budgets: HOST_BUDGETS,
    artifactPins: HOST_PINS,
    runtimePackageMaterialIdentity: HOST_RUNTIME_PACKAGE_MATERIAL_IDENTITY,
    applicationDatabasePort: input.port,
    ...(input.queryRefreshDisconnectGraceMs === undefined
      ? {}
      : { queryRefreshDisconnectGraceMs: input.queryRefreshDisconnectGraceMs }),
    ...(input.queryRefreshRetryDelayMs === undefined
      ? {}
      : { queryRefreshRetryDelayMs: input.queryRefreshRetryDelayMs }),
    anonymousPerimeter: checked.ok,
    anonymousPerimeterRecordSink: () => undefined,
    ...(input.diagnosticSink === undefined
      ? {}
      : { anonymousPerimeterDiagnosticSink: input.diagnosticSink }),
    operationInvocation: {
      invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
      owns(serverReferenceId, pinned) {
        return invocationTarget?.owns(serverReferenceId, pinned) ?? false;
      },
      invoke(...args) {
        if (invocationTarget === undefined) {
          return Promise.resolve({
            ok: false as const,
            code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
            fault: "system" as const,
            message: "pre-accept transport/session infrastructure refusal",
            repair: { id: "retry-after", params: { phase: "pre-accept" } },
          });
        }
        return invocationTarget.invoke(...args);
      },
    },
  });
  let next = 0;
  invocationTarget = createOperationInvocationService({
    serving: host.operationServingAuthority(),
    runtime: createServerOperationRuntime({
      tenantId: input.tenantId,
      serving: host.operationServingAuthority(),
      querySnapshotAttemptFor: (releaseImageId) =>
        querySnapshotAttemptForHost(host, releaseImageId),
      querySnapshotFaultFor: (releaseImageId) => querySnapshotFaultForHost(host, releaseImageId),
      sessionStore: {
        currentSession: () => host.anonymousSessionIncarnation(),
      },
      invocationStore: {
        currentHandle: () => undefined,
      },
      journal: createMemoryJournal(),
      budgets: HOST_BUDGETS,
      mintInvocationId: () => mintInvocationId(`inv:query-refresh-production:${++next}`),
    }),
  });
  await host.listen();
  await host.activate(native.artifact.v);
  return {
    host,
    origin,
    releaseImageId: await releaseImageIdOfArtifact(native.artifact),
    queryReferenceId: native.queryReferenceIds.listTasks,
    queryReferenceIds: native.queryReferenceIds,
    root,
  };
}

export async function getQuery(
  opened: ProductionQueryHost,
  args: readonly unknown[],
  serverReferenceId: string = opened.queryReferenceId,
): Promise<{
  readonly status: number;
  readonly body: unknown;
  readonly handle: string | null;
}> {
  const response = await fetch(`${opened.origin}${queryGetPath(serverReferenceId, args)}`);
  return {
    status: response.status,
    body: queryValue(JSON.parse(await response.text()) as unknown),
    handle: response.headers.get(QUERY_REFRESH_BINDING_HEADER),
  };
}

function queryValue(body: unknown): unknown {
  if (
    body === null ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    !("karstQuery" in body) ||
    !("value" in body)
  )
    return body;
  return body.value;
}

/** Abort the GET body after the binding header is visible. B is already minted. */
export async function abortQueryGet(
  opened: ProductionQueryHost,
  args: readonly unknown[] = ["alpha"],
): Promise<{
  readonly status: number;
  readonly handle: string | null;
}> {
  const controller = new AbortController();
  const response = await fetch(`${opened.origin}${queryGetPath(opened.queryReferenceId, args)}`, {
    signal: controller.signal,
  });
  const handle = response.headers.get(QUERY_REFRESH_BINDING_HEADER);
  const status = response.status;
  try {
    await response.body?.cancel();
  } catch {
    // The body may already be closed.
  }
  controller.abort();
  return { status, handle };
}

export async function attachRefresh(
  opened: ProductionQueryHost,
  handle: string,
): Promise<{
  readonly stream: { readonly dispose: () => void };
  readonly frames: QueryRefreshEvent[];
}> {
  const frames: QueryRefreshEvent[] = [];
  const stream = openRefreshTransport(opened).open(
    { binding: handle },
    {
      publish: (event) => {
        frames.push(event);
      },
    },
  );
  await waitForFrame(frames, (event) => event.type === "ready" || event.type === "refresh");
  return { stream, frames };
}

export function openRefreshTransport(
  opened: ProductionQueryHost,
): ReturnType<typeof createHttpQueryRefreshTransport> {
  return createHttpQueryRefreshTransport({
    fetch: (body, signal) =>
      fetch(`${opened.origin}/_server/query-refresh`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal,
      }),
  });
}

export async function waitUntil(check: () => boolean, timeoutMs = 8_000): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (check()) return;
    if (Date.now() - started > timeoutMs) {
      throw new Error("timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export async function waitForFrame(
  frames: readonly QueryRefreshEvent[],
  match: (event: QueryRefreshEvent) => boolean,
  timeoutMs = 8_000,
): Promise<QueryRefreshEvent> {
  const started = Date.now();
  for (;;) {
    const found = frames.find(match);
    if (found !== undefined) return found;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for query refresh frame: ${JSON.stringify(frames)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export function queryProducer(opened: ProductionQueryHost) {
  return querySnapshotProducerForHost(opened.host, opened.releaseImageId);
}

export function queryFault(opened: ProductionQueryHost) {
  return querySnapshotFaultForHost(opened.host, opened.releaseImageId);
}

export function queryWriter(opened: ProductionQueryHost) {
  return applicationTransactionRunnerForHost(opened.host, opened.releaseImageId);
}

export function queryRecovery(opened: ProductionQueryHost) {
  return querySnapshotRecoveryForHost(opened.host, opened.releaseImageId);
}

interface CheckedLiveQueryResult {
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
  readonly handle: string | null;
}

export interface CheckedLiveQuery {
  readonly results: CheckedLiveQueryResult[];
  readonly get: (title: string) => Promise<CheckedLiveQueryResult>;
  readonly dispose: () => void;
}

/** The source keys the checked wrapper registers its `listTasks` query under. */
const LIVE_QUERY_ID = "query:tasks";
const LIVE_QUERY_SOURCE_KEY = "callable-key:listTasks";

function publicQuery(): PublicQuery {
  return Object.assign(
    async (_title: string) => {
      throw new Error("provider query runs only through the checked wrapper");
    },
    {
      key: "tasks",
      keyFor: (title: string) => `tasks:${title}`,
    },
  );
}

/**
 * Real live-query coordinator plus checked GET wrapper over production HTTP.
 * Refresh frames drive replacement GETs; tests must not call the retry GET.
 */
export function openCheckedLiveQuery(opened: ProductionQueryHost): CheckedLiveQuery {
  const transport = openRefreshTransport(opened);
  let adapter: SolidServerFunctionClientAdapter | undefined;
  let directInvocationSequence = 0;
  const coordinator = createLiveQueryRefreshCoordinator({
    refresh: transport,
    invocation: {
      async acceptServerReference<Args extends readonly unknown[], Result>(input: {
        readonly serverReferenceId: string;
        readonly transport?: "operation" | "query";
        readonly args: Args;
        readonly signal: AbortSignal;
      }) {
        if (input.serverReferenceId !== opened.queryReferenceId || input.transport !== "query") {
          throw new Error("unexpected live-query server reference");
        }
        const invocationId = mintInvocationId(
          `inv:query-refresh-client:${++directInvocationSequence}`,
        );
        return {
          ok: true as const,
          invocationId,
          settlement: runGet(String(input.args[0]), input.signal).then((result) => ({
            status: "succeeded" as const,
            invocationId,
            result: result.body as Result,
          })),
        };
      },
      installSolidServerFunctionClient(installed) {
        adapter = installed;
        return () => {
          adapter = undefined;
        };
      },
    },
    sourceReference(queryId) {
      if (queryId !== LIVE_QUERY_ID) throw new Error(`unexpected live query ${queryId}`);
      return opened.queryReferenceId;
    },
    onFault() {},
  });
  const providerQuery = publicQuery();
  const sourceQuery = publicQuery();
  coordinator.register({
    sourceCallableKey: LIVE_QUERY_SOURCE_KEY,
    queryId: LIVE_QUERY_ID,
    querySiteId: "query-site:tasks",
    producerIdentity: sourceQuery,
    routerKey: "tasks",
    publicQuery: sourceQuery,
    providerQuery,
  });
  const hub = (globalThis as Record<PropertyKey, unknown>)[LIVE_QUERY_PROVIDER_SYMBOL] as {
    refresh: {
      subscribe: (
        query: PublicQuery,
        args: readonly unknown[],
        onRefresh: () => void,
      ) => () => void;
      invoke: (query: PublicQuery, args: readonly unknown[], run: () => unknown) => unknown;
    };
  };
  const results: CheckedLiveQueryResult[] = [];
  let inFlight = false;
  const runGet = async (title: string, signal?: AbortSignal): Promise<CheckedLiveQueryResult> => {
    const context = {
      id: opened.queryReferenceId,
      meta: { method: "GET" as const },
    };
    const captured = adapter?.responseHandler?.capture?.(context);
    const response = await fetch(
      `${opened.origin}${queryGetPath(opened.queryReferenceId, [title])}`,
      { signal },
    );
    adapter?.responseHandler?.handle(response, {
      ...context,
      args: [title],
      context: captured,
    });
    const handle = response.headers.get(QUERY_REFRESH_BINDING_HEADER);
    const text = await response.text();
    let body: unknown = text;
    try {
      body = queryValue(JSON.parse(text) as unknown);
    } catch {
      // Keep the raw body when the producer fault is not JSON.
    }
    const result: CheckedLiveQueryResult = Object.freeze({
      ok: response.ok,
      status: response.status,
      body,
      handle,
    });
    results.push(result);
    if (!response.ok) throw result;
    return result;
  };
  const invoke = (title: string) => hub.refresh.invoke(providerQuery, [title], () => runGet(title));
  const stop = hub.refresh.subscribe(providerQuery, ["alpha"], () => {
    if (inFlight) return;
    inFlight = true;
    void Promise.resolve(invoke("alpha"))
      .catch(() => undefined)
      .finally(() => {
        inFlight = false;
      });
  });
  return Object.freeze({
    results,
    async get(title: string) {
      inFlight = true;
      try {
        return (await Promise.resolve(invoke(title))) as CheckedLiveQueryResult;
      } finally {
        inFlight = false;
      }
    },
    dispose() {
      stop();
      coordinator.dispose();
    },
  });
}
