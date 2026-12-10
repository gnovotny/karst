import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { EntityStatement } from "@karst/nf-core";
import {
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  decodeNativeSolidDataOperations,
  admitNativeSolidDataOperationsArtifact,
  nativeSolidDataOperationsEntryBytesOf,
  nativeServerReferenceIdOf,
  type NativeRouterQueryRecord,
  type NativeServerReferenceRecord,
  type NativeSolidDataOperations,
  type ReleaseImageId,
} from "@karst/atlas";
import { encodeTransportTuple, encodeTransportValue } from "@karst/server-operation";
import {
  createMemoryJournal,
  isHandlerReject,
  mintInvocationId,
  systemFault4723,
} from "@karst/server-operation/host";
import {
  queryVersionId,
  QUERY_COVERAGE_HEADER,
  encodeQueryCoverageRequest,
  validateQueryResponseMetadataV3,
  type QueryCoverageRequestV1,
} from "@karst/server-operation/query";
import { renderKarstMetadataDdl } from "@karst/db/shape";
import {
  changeCursor,
  changeFloor,
  type ChangeCursor,
  type ChangeFact,
  type ChangeRead,
} from "@karst/server-operation/query";
import { afterEach, describe, expect, it } from "vitest";

import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import { deriveProject } from "../../authoring/src/project-derive.js";

import {
  createApplicationDatabaseBindingCache,
  type ApplicationDatabaseImageBinding,
} from "../src/application-database-binding.js";
import { createApplicationTransactionRunner } from "../src/application-transaction.js";
import {
  encodeInvocationCorrelationOwner,
  encodeInvocationCorrelationRequest,
  invocationCorrelationDigest,
} from "../src/invocation-correlation.js";
import { INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import {
  claimApplicationAssemblyDatabaseSession,
  createPgDatabasePort,
  createPGliteDatabasePort,
  DatabasePortRefusal,
  type DatabasePort,
  type PgPoolSource,
} from "../src/database-port.js";
import {
  ServerHost,
  querySnapshotAttemptForHost,
  querySnapshotFaultForHost,
  querySnapshotProducerForHost,
} from "../src/host.js";
import { DIRECT_QUERY_KEY_HEADER } from "../src/native-single-flight.js";
import {
  UI_BOOTSTRAP_ATTEMPT_HEADER,
  UI_BOOTSTRAP_PATHS_V1,
} from "../src/ui-bootstrap-protocol.js";
import {
  UI_COVERAGE_CONTINUATION_HEADER,
  UI_COVERAGE_CREDENTIAL_HEADER,
  encodeUiCoverageContinuationV1,
} from "../src/ui-delivery-host-protocol.js";
import {
  validateAnonymousPerimeterConfig,
  type AnonymousPerimeterProfile,
} from "../src/local-anonymous-perimeter.js";
import {
  admitWorkerDatabasePacketArgs,
  createModuleInsertPreparation,
  moduleDatabaseCapabilityCall,
  type AuthorizedModulePacket,
  type ModuleDatabaseQuery,
} from "../src/module-database.js";
import {
  createOperationInvocationService,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import {
  createPhysicalDatabaseBinder,
  PROJECT_CHANGE_JOURNAL_INCARNATION,
  type PhysicalDatabase,
} from "../src/physical-database.js";
import {
  createQueryRefreshBindingRegistry,
  type QueryReadDependency,
} from "../src/query-refresh-binding.js";
import { mintQueryScope } from "../src/query-scope.js";
import { createQuerySnapshotRunner, isQuerySnapshotForBinder } from "../src/query-snapshot.js";
import {
  createQuerySnapshotAssembly,
  createQuerySnapshotProducer,
  PROJECT_CHANGE_JOURNAL_ID,
  QUERY_REFRESH_BINDING_HEADER,
} from "../src/query-snapshot-producer.js";
import {
  assertQuerySnapshotHasNoWrites,
  createServerOperationRuntime,
  type ServerOperationRuntime,
  type ServerOperationRuntimeResult,
  type RuntimeSessionStore,
} from "../src/server-operation-runtime.js";
import { linkedServerOperationArtifact } from "./fixtures/nf.js";
import {
  CHANGE_FACTS_TEST_SQL,
  CHANGE_JOURNAL_TEST_DDL,
  CHANGE_STREAM_HEADS_TEST_SQL,
} from "./fixtures/physical-change-journal.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";
import { openFreshPGlite } from "./fixtures/fresh-pglite.js";

const CHANGE_STREAM_HEADS_TABLE = CHANGE_STREAM_HEADS_TEST_SQL.table
  .replaceAll('"', "")
  .split(".")
  .at(-1)!;
const HEAD_COLUMNS = CHANGE_STREAM_HEADS_TEST_SQL.columns;
const TASKS_QUERY_ID = "tasks.list";
const TASKS_QUERY_VERSION = "tasks.list.v1";
const TASKS_ADMIN_QUERY_ID = "tasks.list.admin";
const TASKS_ADMIN_QUERY_VERSION = "tasks.list.admin.v1";

const JOURNAL_ID = PROJECT_CHANGE_JOURNAL_ID;
const CURSOR_STREAM_ID = PROJECT_CHANGE_JOURNAL_INCARNATION;
const TASK_ID = "00000000-0000-8000-8000-000000000001";
const TASK_DDL = `
  create table public.task (
    id uuid constraint task_pkey primary key,
    title text
  );
`;
const TASK_ENTITY: EntityStatement = Object.freeze({
  stmt: "entity" as const,
  name: "Task",
  fields: Object.freeze({
    title: Object.freeze({ type: Object.freeze({ kind: "string" as const }) }),
  }),
});
const SERVER_TABLE_ENTITIES = Object.freeze({ "public.task": "Task" });
/** A task-reading query callable. */
const TASK_QUERY = "app/query.ts#listTasks";
const TASK_ROW = Object.freeze({ id: TASK_ID, title: "alpha" });
const TASK_ROW_IMAGE = Object.freeze([TASK_ROW]);
const TASK_SELECT_RESULT_TYPE = "Promise<readonly { id: string; title: string }[]>";
const QUERY_SELECT_TEST_TIMEOUT_MS = 15_000;
const QUERY_SELECT_LIVE_TEST_TIMEOUT_MS = 20_000;
const HOST_PINS = Object.freeze({
  programId: "program:native-solid-test",
  activationId: "activation:native-solid-test",
});
const HOST_TOKEN = "operator-native-solid-test";
const HOST_RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;
const HOST_BUDGETS = {
  allocPerRequest: 20_000,
  residueDeadlineMs: 2_000,
} as const;

const openDatabases = new Set<PostgresTestDatabase>();
const openHosts: ServerHost[] = [];
const roots: string[] = [];
let fixtureImageOrdinal = 0;

function nextImageId(): ReleaseImageId {
  fixtureImageOrdinal += 1;
  return `b3:${fixtureImageOrdinal.toString(16).padStart(64, "0")}` as ReleaseImageId;
}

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

async function physicalCatalog(database: PostgresTestDatabase) {
  const relations = await database.query(`
    select n.nspname as schema, c.relname as name, c.relkind as kind
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
    order by 1, 2, 3
  `);
  const columns = await database.query(`
    select n.nspname as schema, c.relname as relation, a.attname as name,
           a.atttypid::int as type
    from pg_catalog.pg_attribute a
    join pg_catalog.pg_class c on c.oid = a.attrelid
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where a.attnum > 0 and not a.attisdropped
      and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
    order by 1, 2, 3
  `);
  return Object.freeze({
    relations: relations.rows,
    columns: columns.rows,
  });
}

async function journalCounts(database: PostgresTestDatabase) {
  const heads = await database.query(
    `select count(*)::int as n from ${CHANGE_STREAM_HEADS_TEST_SQL.table}`,
  );
  const facts = await database.query(
    `select count(*)::int as n from ${CHANGE_FACTS_TEST_SQL.table}`,
  );
  return Object.freeze({
    heads: (heads.rows[0] as { n: number }).n,
    facts: (facts.rows[0] as { n: number }).n,
  });
}

function mintScope(sessionId: string) {
  const minted = mintQueryScope(
    Object.freeze({
      tenantId: "tenant-query-snapshot",
      me: null,
      requestId: `req:${sessionId}`,
    }),
    Object.freeze({
      programId: "program-query-snapshot",
      activationId: "activation-one",
    }),
    Object.freeze({ sessionId, incarnation: 0 }),
  );
  if (!minted.ok) throw new Error("query scope mint failed");
  return minted.scope;
}

function identity(
  overrides: {
    readonly sessionId?: string;
    readonly sessionIncarnation?: number;
    readonly generation?: number;
    readonly versionId?: string;
    readonly encodedArguments?: string;
    readonly releaseImageId?: ReleaseImageId;
    readonly scope?: ReturnType<typeof mintScope>;
  } = {},
) {
  const sessionId = overrides.sessionId ?? "session-one";
  return Object.freeze({
    sessionId,
    sessionIncarnation: overrides.sessionIncarnation ?? 0,
    userId: null,
    userSessionId: null,
    callerRoles: null,
    releaseImageId: overrides.releaseImageId ?? nextImageId(),
    activationId: "activation-one",
    query: Object.freeze({
      versionId: queryVersionId(overrides.versionId ?? "tasks.v1"),
      encodedArguments: overrides.encodedArguments ?? "[]",
      scope: overrides.scope ?? mintScope(sessionId),
    }),
    generation: overrides.generation ?? 1,
  });
}

async function authorizedPacket(
  binding: ApplicationDatabaseImageBinding,
  query: ModuleDatabaseQuery,
): Promise<AuthorizedModulePacket> {
  const authority = binding.modulePackets;
  if (authority === undefined) throw new Error("packet authority missing");
  let captured: AuthorizedModulePacket | undefined;
  const call = moduleDatabaseCapabilityCall({
    version: "v-query-snapshot",
    route: {
      envelope: {
        name: "databasePacket",
        effects: [
          ...(query.reach.reads.length === 0
            ? []
            : [{ kind: "reads" as const, subject: "db.*", tier: "envelope" as const }]),
          ...(query.reach.writes.length === 0
            ? []
            : [{ kind: "writes" as const, subject: "db.*", tier: "envelope" as const }]),
        ],
      },
    },
    serverTableEntities: authority.serverTableEntities,
    insertPreparation: createModuleInsertPreparation({
      mutationId: "query-snapshot-test",
      entities: [TASK_ENTITY],
      serverTableEntities: authority.serverTableEntities,
    }),
    moduleAuthority: authority.moduleAuthority,
    query: (packet) => {
      captured = packet;
      return [];
    },
  });
  const args = admitWorkerDatabasePacketArgs(["db", "query"], [query], true);
  await call(["db", "query"], args);
  return captured!;
}

function selectTaskPacket(title = "alpha"): ModuleDatabaseQuery {
  return Object.freeze({
    sql: `select "id", "title" from "task" where "title" = $1`,
    params: Object.freeze([title]),
    method: "execute" as const,
    reach: Object.freeze({
      reads: Object.freeze(["public.task"]),
      writes: Object.freeze([] as string[]),
    }),
    operation: Object.freeze({ kind: "select" as const, metadataKind: "select" as const }),
  });
}

function insertTaskPacket(): ModuleDatabaseQuery {
  return Object.freeze({
    sql: `insert into "task" ("id", "title") values ($1, $2)`,
    params: Object.freeze([TASK_ID, "alpha"]),
    method: "execute" as const,
    reach: Object.freeze({
      reads: Object.freeze([] as string[]),
      writes: Object.freeze(["public.task"]),
    }),
    operation: Object.freeze({
      kind: "insert" as const,
      metadataKind: "insert" as const,
      physical: "public.task",
      rawValues: Object.freeze({ id: TASK_ID, title: "alpha" }),
      values: Object.freeze({ id: TASK_ID, title: "alpha" }),
    }),
  });
}

interface ScriptedFixture {
  readonly calls: string[];
  readonly port: ReturnType<typeof createPgDatabasePort>;
  readonly binding: ApplicationDatabaseImageBinding;
}

function scriptedFixture(beforeQuery?: (sql: string) => Promise<void>): ScriptedFixture {
  const calls: string[] = [];
  const pool: PgPoolSource = {
    async connect() {
      return {
        async query(query) {
          const sql = typeof query === "string" ? query : query.text;
          const rowMode = typeof query === "string" ? undefined : query.rowMode;
          await beforeQuery?.(sql);
          calls.push(sql);
          if (sql.includes(CHANGE_STREAM_HEADS_TABLE)) {
            return {
              rows:
                rowMode === "array"
                  ? [[CURSOR_STREAM_ID, 0n, 0n]]
                  : [{ incarnation: CURSOR_STREAM_ID, head: 0n, floor: 0n }],
              rowCount: 1,
            };
          }
          if (sql.includes('from "task"')) {
            return {
              rows: rowMode === "array" ? [[TASK_ID, "alpha"]] : [{ id: TASK_ID, title: "alpha" }],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  };
  const binding = createApplicationDatabaseBindingCache().getOrCreate({
    releaseImageId: nextImageId(),
    entities: [TASK_ENTITY],
    serverTableEntities: SERVER_TABLE_ENTITIES,
  });
  return {
    calls,
    port: createPgDatabasePort(pool),
    binding,
  };
}

interface LiveFixture {
  readonly database: PostgresTestDatabase;
  readonly port: DatabasePort;
  readonly binding: ApplicationDatabaseImageBinding;
}

async function liveFixture(initializeJournal = true): Promise<LiveFixture> {
  const database = await openPostgresTestDatabase();
  openDatabases.add(database);
  await database.exec(CHANGE_JOURNAL_TEST_DDL);
  await database.exec(TASK_DDL);
  const port = database.port();
  const binding = createApplicationDatabaseBindingCache().getOrCreate({
    releaseImageId: nextImageId(),
    entities: [TASK_ENTITY],
    serverTableEntities: SERVER_TABLE_ENTITIES,
  });
  const physicalBinder = createPhysicalDatabaseBinder(binding.projection);
  await port.transaction(async (session) => {
    const physical: PhysicalDatabase = await physicalBinder.bind(session);
    if (initializeJournal) {
      await physical.initializeChangeJournal(JOURNAL_ID, CURSOR_STREAM_ID);
    }
    await physical.insertEntity("Task", {
      id: TASK_ID,
      title: "alpha",
    });
  });
  return { database, port, binding };
}

async function scanJournalAfter(fixture: LiveFixture, after: ChangeCursor): Promise<ChangeRead> {
  const physicalBinder = createPhysicalDatabaseBinder(fixture.binding.projection);
  return fixture.port.transaction(async (session) =>
    (await physicalBinder.bind(session)).scanChangeFacts(JOURNAL_ID, after),
  );
}

async function acceptedCorrelation(
  database: PostgresTestDatabase,
  token: string,
  owner = "session-one",
  incarnation = 0,
  user: string | null = null,
): Promise<void> {
  const digest = invocationCorrelationDigest(token);
  if (digest === undefined) throw new Error("invalid fixture correlation token");
  await database.query(
    `insert into karst.invocation_journal
      ("invocationId", "callableId", "version", "encodedBinding", "encodedArgs",
       correlation_digest, correlation_owner, correlation_user, correlation_request, "phase", "maxFence",
       "requester")
     values ($1, 'action', 'v1', 'null', '[]', $2, $3, $4, $5, 'accepted', 0, 'person')`,
    [
      `inv:${token}`,
      digest,
      encodeInvocationCorrelationOwner(owner, incarnation),
      user,
      encodeInvocationCorrelationRequest({
        programId: "program-one",
        version: "v1",
        imageId: "image-one",
        activationId: "activation-one",
        serverReferenceId: "action-one",
      }),
    ],
  );
}

function coverageRequest(...tokens: string[]): QueryCoverageRequestV1 {
  return Object.freeze({ revision: 1, rosterRevision: 1, tokens: Object.freeze(tokens) });
}

function referenceRecord(input: {
  readonly serverReferenceId: string;
  readonly transport: "operation" | "query";
  readonly callableId: string;
  readonly declarationId: string;
  readonly callableVersion: string;
  readonly modulePath: string;
  readonly exportName: string;
}): NativeServerReferenceRecord {
  return Object.freeze({ ...input });
}

function queryProjection(
  queryReference: NativeServerReferenceRecord,
  input: {
    readonly queryId: string;
    readonly queryVersion: string;
    readonly routerKey: string;
    readonly exportName: string;
    readonly declarationId: string;
  },
): NativeRouterQueryRecord {
  return Object.freeze({
    queryId: input.queryId,
    queryVersion: input.queryVersion,
    declarationId: input.declarationId,
    sourceServerReferenceId: queryReference.serverReferenceId,
    routerKey: input.routerKey,
    modulePath: "app/query-public.tsx",
    exportName: input.exportName,
  });
}

async function productionSelectQueryArtifact(version: string, tenantId: string) {
  const project = await deriveProject(
    [
      {
        path: "app/linked.tsx",
        source: `
"use interpreter";
import { query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
import { selectTask } from "./query";
export const getTasks = withLiveRefresh(query(selectTask, "tasks"));
export function QuerySnapshotSubject() {
  const rows = createMemo(() => getTasks("alpha"));
  return <div>{rows()}</div>;
}
`,
      },
      {
        path: "app/query.tsx",
        source: `
"use interpreter";
import { GET } from "@solidjs/web/server-functions";
import { eq } from "drizzle-orm";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
export const selectTask = GET(async (title: string): ${TASK_SELECT_RESULT_TYPE} => {
  "use server";
  return drizzle.select({ id: task.id, title: task.title })
    .from(task)
    .where(eq(task.title, title));
});
`,
      },
      {
        path: "app/schema.ts",
        source:
          'import { collection } from "karst/db";\nexport const Task = collection("task", { title: { type: "text", required: true } });\n',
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
    throw new Error("native select query fixture derivation incomplete");
  }
  const nativeSolidDataOperations = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences,
    queryReferences: project.nativeRouterQueryReferences.serverReferences,
    queryCensus: project.nativeRouterQueries,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness,
      generatedRootEntrySlot: "app/linked.tsx#QuerySnapshotSubject",
    }),
    routerActions: project.nativeRouterActions,
  });
  const artifact = await buildAcceptedProjectArtifact({
    project,
    tenantId,
    admissionConfiguration: {
      defaultExecutor: { client: "esm", server: "esm" },
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
    },
    coordinate: {
      kind: "publication",
      versionId: version,
      carrierPath: "app/linked.tsx",
    },
    nativeSolidDataOperations,
  });
  const queryReference = project.nativeRouterQueryReferences.serverReferences[0];
  const query = project.nativeRouterQueries.queries[0];
  if (queryReference === undefined || query === undefined) {
    throw new Error("native select query fixture publication incomplete");
  }
  return { artifact, queryReference, queryVersion: query.queryVersion };
}

async function nativeQueryArtifact(
  version: string,
  mappings: "one" | "none" | "many" = "one",
  tenantId = "tenant:native-solid-test",
  queryImpl: "echo" | "select" = "echo",
) {
  if (queryImpl === "select") {
    if (mappings !== "one") {
      throw new Error("production select query fixture requires exactly one mapping");
    }
    return productionSelectQueryArtifact(version, tenantId);
  }
  const base = await linkedServerOperationArtifact({
    v: version,
    tenantId,
    functionName: "echo",
    pins: HOST_PINS,
    serverModules: Object.freeze({
      "app/query-public.js": [
        "export async function getTasks(value) { return value; }",
        'getTasks.key = "tasks";',
        "getTasks.keyFor = (...args) => getTasks.key + JSON.stringify(args);",
        "export async function getTasksAdmin(value) { return value; }",
        'getTasksAdmin.key = "tasks-admin";',
        "getTasksAdmin.keyFor = (...args) => getTasksAdmin.key + JSON.stringify(args);",
        "",
      ].join("\n"),
    }),
  });
  const witness =
    base.nativeSolidDataOperations === undefined
      ? undefined
      : decodeNativeSolidDataOperations(base.nativeSolidDataOperations).serverReferences[0];
  if (witness === undefined) {
    throw new Error("native fixture did not produce a server reference witness");
  }
  const operationReference = referenceRecord({
    serverReferenceId: witness.serverReferenceId,
    transport: "operation",
    callableId: witness.callableId,
    declarationId: witness.declarationId,
    callableVersion: witness.callableVersion,
    modulePath: witness.modulePath,
    exportName: "echoQuery",
  });
  const queryReference = referenceRecord({
    serverReferenceId: nativeServerReferenceIdOf({
      callableId: witness.callableId,
      callableVersion: witness.callableVersion,
      transport: "query",
      ...HOST_PINS,
    }),
    transport: "query",
    callableId: witness.callableId,
    declarationId: witness.declarationId,
    callableVersion: witness.callableVersion,
    modulePath: witness.modulePath,
    exportName: witness.exportName,
  });
  const queries: NativeRouterQueryRecord[] =
    mappings === "none"
      ? []
      : mappings === "one"
        ? [
            queryProjection(queryReference, {
              queryId: TASKS_QUERY_ID,
              queryVersion: TASKS_QUERY_VERSION,
              routerKey: "tasks",
              exportName: "getTasks",
              declarationId: `${witness.declarationId}:list`,
            }),
          ]
        : [
            queryProjection(queryReference, {
              queryId: TASKS_QUERY_ID,
              queryVersion: TASKS_QUERY_VERSION,
              routerKey: "tasks",
              exportName: "getTasks",
              declarationId: `${witness.declarationId}:list`,
            }),
            queryProjection(queryReference, {
              queryId: TASKS_ADMIN_QUERY_ID,
              queryVersion: TASKS_ADMIN_QUERY_VERSION,
              routerKey: "tasks-admin",
              exportName: "getTasksAdmin",
              declarationId: `${witness.declarationId}:admin`,
            }),
          ];
  const nativeData: NativeSolidDataOperations = {
    revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
    serverReferences: [operationReference, queryReference],
    optimisticMappings: [],
    queries,
    actions: [],
    router: {
      rootRouteId: "route:root",
      routes: [
        {
          routeId: "route:root",
          pathContract: "/",
          children: [],
          preloadQueryUseSiteIds: [],
        },
      ],
    },
    routes: [{ routeId: "route:root", pathContract: "/" }],
    reads: [],
    activeView: [],
    exports: [
      {
        modulePath: operationReference.modulePath,
        exportName: operationReference.exportName,
        side: "client",
        projectionId: operationReference.serverReferenceId,
      },
      {
        modulePath: operationReference.modulePath,
        exportName: operationReference.exportName,
        side: "server",
        projectionId: operationReference.serverReferenceId,
      },
      {
        modulePath: queryReference.modulePath,
        exportName: queryReference.exportName,
        side: "client",
        projectionId: queryReference.serverReferenceId,
      },
      {
        modulePath: queryReference.modulePath,
        exportName: queryReference.exportName,
        side: "server",
        projectionId: queryReference.serverReferenceId,
      },
      ...queries.flatMap((query) => [
        {
          modulePath: query.modulePath,
          exportName: query.exportName,
          side: "client" as const,
          projectionId: query.queryId,
        },
        {
          modulePath: query.modulePath,
          exportName: query.exportName,
          side: "server" as const,
          projectionId: query.queryId,
        },
      ]),
    ],
  };
  return {
    artifact: {
      ...base,
      nativeSolidDataOperations: nativeSolidDataOperationsEntryBytesOf(
        admitNativeSolidDataOperationsArtifact(nativeData),
      ),
    },
    queryReference,
    queryVersion: queries[0]?.queryVersion ?? TASKS_QUERY_VERSION,
  };
}

function recordingRuntime(inner: ServerOperationRuntime): {
  readonly runtime: ServerOperationRuntime;
  readonly invokes: unknown[];
} {
  const invokes: unknown[] = [];
  return {
    invokes,
    runtime: {
      terminalOf: () => Promise.resolve(undefined),
      async invoke(requestBody, authority) {
        invokes.push({ requestBody, authority });
        return inner.invoke(requestBody, authority);
      },
    },
  };
}

function encodingFailureRuntime(): {
  readonly runtime: ServerOperationRuntime;
  readonly invokes: unknown[];
} {
  const invokes: unknown[] = [];
  const invocationId = mintInvocationId("inv:query-encode-fail");
  return {
    invokes,
    runtime: {
      terminalOf: () => Promise.resolve(undefined),
      async invoke(requestBody, authority): Promise<ServerOperationRuntimeResult> {
        invokes.push({ requestBody, authority });
        return {
          ok: true,
          invocationId,
          outcome: {
            kind: "failed",
            fence: 1,
            fault: systemFault4723({
              phase: "attempt",
              invocationId,
            }),
          },
        };
      },
    },
  };
}

function queryHostRuntime(
  host: ServerHost,
  tenantId: string,
  session: "host-anonymous" | "fixture" = "fixture",
  includeAttempt = true,
  readSession?: RuntimeSessionStore["currentSession"],
): ServerOperationRuntime {
  let next = 0;
  return createServerOperationRuntime({
    tenantId,
    serving: host.operationServingAuthority(),
    ...(includeAttempt
      ? {
          querySnapshotAttemptFor: (releaseImageId) =>
            querySnapshotAttemptForHost(host, releaseImageId),
          querySnapshotFaultFor: (releaseImageId) =>
            querySnapshotFaultForHost(host, releaseImageId),
        }
      : {}),
    sessionStore: {
      currentSession:
        readSession ??
        (() =>
          session === "host-anonymous"
            ? host.anonymousSessionIncarnation()
            : Object.freeze({
                sessionId: tenantId,
                incarnation: 0,
              })),
    },
    invocationStore: {
      currentHandle: () => undefined,
    },
    journal: createMemoryJournal(),
    budgets: HOST_BUDGETS,
    mintInvocationId: () => mintInvocationId(`inv:query-snapshot:${++next}`),
  });
}

function deferredService(): {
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
      owns(serverReferenceId, pinned) {
        return target?.owns(serverReferenceId, pinned) ?? false;
      },
      invoke(...args) {
        requests.push(args[0]);
        if (target === undefined) {
          return Promise.resolve({
            ok: false as const,
            code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
            fault: "system" as const,
            message: "pre-accept transport/session infrastructure refusal",
            repair: { id: "retry-after", params: { phase: "pre-accept" } },
          });
        }
        return target.invoke(...args);
      },
    },
    bind(next) {
      target = next;
    },
  };
}

afterEach(async () => {
  for (const host of openHosts.splice(0)) await host.close();
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
  for (const database of openDatabases) {
    await database.close().catch(() => undefined);
    openDatabases.delete(database);
  }
});

describe("direct committed query snapshot producer", () => {
  it("reads durable head and the authorized select packet in one read-snapshot bind", async () => {
    const fixture = scriptedFixture();
    const runner = createQuerySnapshotRunner(fixture.port, fixture.binding.snapshotBinder);
    const producer = createQuerySnapshotProducer(runner, fixture.binding);
    const packet = await authorizedPacket(fixture.binding, selectTaskPacket());
    const produced = await producer.produce({
      callableId: TASK_QUERY,
      identity: identity(),
      packet,
    });

    expect(produced.value).toEqual([{ id: TASK_ID, title: "alpha" }]);
    expect(produced.head).toEqual({ streamId: CURSOR_STREAM_ID, position: "0" });
    expect(fixture.calls[0]).toBe("begin isolation level repeatable read read only");
    expect(fixture.calls.filter((sql) => sql === "SET LOCAL search_path = public")).toHaveLength(1);
    expect(fixture.calls.some((sql) => sql.includes(CHANGE_STREAM_HEADS_TABLE))).toBe(true);
    expect(fixture.calls.some((sql) => sql.includes('from "task"'))).toBe(true);
    expect(fixture.calls.at(-1)).toBe("commit");
    expect(fixture.calls).not.toContain("begin");
    expect(fixture.calls.some((sql) => sql.includes("savepoint"))).toBe(false);
    expect("execute" in produced).toBe(false);
  });

  it(
    "pairs the admitted select, head, and pre-commit coverage on one snapshot despite a concurrent commit",
    {
      timeout: QUERY_SELECT_LIVE_TEST_TIMEOUT_MS,
    },
    async () => {
      const fixture = await liveFixture();
      await fixture.database.exec(INVOCATION_JOURNAL_DDL);
      const token = "a".repeat(32);
      await acceptedCorrelation(fixture.database, token);
      const encodedResult = encodeTransportValue({ id: TASK_ID });
      expect(encodedResult.ok).toBe(true);
      if (!encodedResult.ok) return;
      let committed = false;
      const original = fixture.binding.snapshotBinder;
      const binder = {
        ...original,
        async bind(session: Parameters<typeof original.bind>[0]) {
          const physical = await original.bind(session);
          return Object.freeze({
            ...physical,
            async executeAuthorized(packet: AuthorizedModulePacket) {
              const value = await physical.executeAuthorized!(packet);
              if (!committed) {
                committed = true;
                await fixture.database.transaction(async (client) => {
                  await client.query(`update public.task set title = 'beta' where id = $1`, [
                    TASK_ID,
                  ]);
                  await client.query(
                    `update karst.invocation_journal
                      set "maxFence" = 1, "committedFence" = 1,
                          "encodedResult" = $1, "phase" = 'committed'
                    where correlation_digest = $2`,
                    [encodedResult.encoded, invocationCorrelationDigest(token)],
                  );
                  await client.query(
                    `update ${CHANGE_STREAM_HEADS_TEST_SQL.table}
                      set ${HEAD_COLUMNS.head} = 1 where ${HEAD_COLUMNS.streamId} = $1`,
                    [JOURNAL_ID],
                  );
                  await client.query(
                    `insert into ${CHANGE_FACTS_TEST_SQL.table}
                   (${CHANGE_FACTS_TEST_SQL.columns.streamId},
                    ${CHANGE_FACTS_TEST_SQL.columns.incarnation},
                    ${CHANGE_FACTS_TEST_SQL.columns.position},
                    ${CHANGE_FACTS_TEST_SQL.columns.ordinal},
                    ${CHANGE_FACTS_TEST_SQL.columns.kind},
                    ${CHANGE_FACTS_TEST_SQL.columns.scope})
                   values ($1, $2, 1, 0, 'row', 'task')`,
                    [JOURNAL_ID, CURSOR_STREAM_ID],
                  );
                });
              }
              return value;
            },
          });
        },
      };
      const producer = createQuerySnapshotProducer(
        createQuerySnapshotRunner(fixture.port, binder),
        fixture.binding,
      );
      const packet = await authorizedPacket(fixture.binding, selectTaskPacket());
      const first = await producer.produce({
        callableId: TASK_QUERY,
        identity: identity(),
        packet,
        coverage: coverageRequest(token),
      });
      expect(committed).toBe(true);
      expect(first.value).toEqual(TASK_ROW_IMAGE);
      expect(first.head.position).toBe("0");
      expect(first.coverage).toEqual({
        revision: 1,
        rosterRevision: 1,
        rows: [{ token, status: "uncovered" }],
      });
      expect(
        (
          await fixture.database.query(
            `select "committedFence" as fence from karst.invocation_journal where correlation_digest = $1`,
            [invocationCorrelationDigest(token)],
          )
        ).rows,
      ).toEqual([{ fence: 1 }]);
      const second = await producer.produce({
        callableId: TASK_QUERY,
        identity: identity(),
        packet,
        coverage: coverageRequest(token),
      });
      expect(second.value).toEqual([]);
      expect(second.head.position).toBe("1");
      expect(second.coverage).toEqual({
        revision: 1,
        rosterRevision: 1,
        rows: [
          { token, status: "covered", committedFence: 1, encodedResult: encodedResult.encoded },
        ],
      });
    },
  );

  it(
    "reads an exact old roster and advances coverage for a no-op commit at equal head and value",
    {
      timeout: QUERY_SELECT_LIVE_TEST_TIMEOUT_MS,
    },
    async () => {
      const fixture = await liveFixture();
      await fixture.database.exec(INVOCATION_JOURNAL_DDL);
      const firstToken = "b".repeat(32);
      const laterToken = "c".repeat(32);
      await acceptedCorrelation(fixture.database, firstToken);
      const runner = createQuerySnapshotRunner(fixture.port, fixture.binding.snapshotBinder);
      const producer = createQuerySnapshotProducer(runner, fixture.binding);
      const packet = await authorizedPacket(fixture.binding, selectTaskPacket());
      const first = await producer.produce({
        callableId: TASK_QUERY,
        identity: identity(),
        packet,
        coverage: coverageRequest(firstToken),
      });
      expect(first.coverage?.rows).toEqual([{ token: firstToken, status: "uncovered" }]);
      await acceptedCorrelation(fixture.database, laterToken);
      const encodedResult = encodeTransportValue({ accepted: false });
      expect(encodedResult.ok).toBe(true);
      if (!encodedResult.ok) return;
      await fixture.database.query(
        `update karst.invocation_journal
          set "maxFence" = 1, "committedFence" = 1,
              "encodedResult" = $1, "phase" = 'committed'
        where correlation_digest = $2`,
        [encodedResult.encoded, invocationCorrelationDigest(firstToken)],
      );
      const sameRoster = await producer.produce({
        callableId: TASK_QUERY,
        identity: identity(),
        packet,
        coverage: coverageRequest(firstToken),
      });
      expect(sameRoster.value).toEqual(first.value);
      expect(sameRoster.head).toEqual(first.head);
      expect(sameRoster.coverage?.rows).toEqual([
        {
          token: firstToken,
          status: "covered",
          committedFence: 1,
          encodedResult: encodedResult.encoded,
        },
      ]);
      const currentRoster = await producer.produce({
        callableId: TASK_QUERY,
        identity: identity(),
        packet,
        coverage: Object.freeze({
          revision: 1,
          rosterRevision: 2,
          tokens: Object.freeze([firstToken, laterToken]),
        }),
      });
      expect(currentRoster.coverage?.rows).toEqual([
        {
          token: firstToken,
          status: "covered",
          committedFence: 1,
          encodedResult: encodedResult.encoded,
        },
        { token: laterToken, status: "uncovered" },
      ]);
      expect(currentRoster.coverage?.rosterRevision).toBe(2);
      expect(currentRoster.head).toEqual(first.head);
      const otherIncarnation = await producer.produce({
        callableId: TASK_QUERY,
        identity: identity({ sessionIncarnation: 1 }),
        packet,
        coverage: coverageRequest(firstToken),
      });
      expect(otherIncarnation.coverage?.rows).toEqual([
        {
          token: firstToken,
          status: "unknown",
        },
      ]);
      // A token another user claimed reads as no token at all.
      const otherUser = await runner.snapshot((snapshot) =>
        snapshot.readInvocationCoverage(
          { sessionId: identity().sessionId, incarnation: 0, userId: "user:ada" },
          { revision: 1, rosterRevision: 3, tokens: [firstToken] },
        ),
      );
      expect(otherUser.coverage?.rows).toEqual([{ token: firstToken, status: "unknown" }]);
      // A signed-in user's own token covers as any other does.
      const adaToken = "d".repeat(32);
      await acceptedCorrelation(fixture.database, adaToken, "session-one", 0, "user:ada");
      await fixture.database.query(
        `update karst.invocation_journal
          set "maxFence" = 1, "committedFence" = 1,
              "encodedResult" = $1, "phase" = 'committed'
        where correlation_digest = $2`,
        [encodedResult.encoded, invocationCorrelationDigest(adaToken)],
      );
      const ownToken = await runner.snapshot((snapshot) =>
        snapshot.readInvocationCoverage(
          { sessionId: identity().sessionId, incarnation: 0, userId: "user:ada" },
          { revision: 1, rosterRevision: 3, tokens: [adaToken] },
        ),
      );
      expect(ownToken.coverage?.rows).toEqual([
        {
          token: adaToken,
          status: "covered",
          committedFence: 1,
          encodedResult: encodedResult.encoded,
        },
      ]);
      const retainedMountCoverage = await runner.snapshot((snapshot) =>
        snapshot.readInvocationCoverage(
          { sessionId: identity().sessionId, incarnation: 1, userId: null },
          { revision: 1, rosterRevision: 3, tokens: [firstToken, laterToken] },
          new Map([[firstToken, { sessionId: identity().sessionId, incarnation: 0 }]]),
        ),
      );
      expect(retainedMountCoverage.coverage?.rows).toEqual([
        {
          token: firstToken,
          status: "covered",
          committedFence: 1,
          encodedResult: encodedResult.encoded,
        },
        { token: laterToken, status: "unknown" },
      ]);
    },
  );

  it(
    "reports complete coverage byte capacity while preserving the admitted query value",
    {
      timeout: QUERY_SELECT_LIVE_TEST_TIMEOUT_MS,
    },
    async () => {
      const fixture = await liveFixture();
      await fixture.database.exec(INVOCATION_JOURNAL_DDL);
      const token = "d".repeat(32);
      await acceptedCorrelation(fixture.database, token);
      const encodedResult = encodeTransportValue("x".repeat(262_050));
      expect(encodedResult.ok).toBe(true);
      if (!encodedResult.ok) return;
      expect(new TextEncoder().encode(encodedResult.encoded).byteLength).toBeLessThanOrEqual(
        262_144,
      );
      await fixture.database.query(
        `update karst.invocation_journal
          set "maxFence" = 1, "committedFence" = 1,
              "encodedResult" = $1, "phase" = 'committed'
        where correlation_digest = $2`,
        [encodedResult.encoded, invocationCorrelationDigest(token)],
      );
      const producer = createQuerySnapshotProducer(
        createQuerySnapshotRunner(fixture.port, fixture.binding.snapshotBinder),
        fixture.binding,
      );
      const packet = await authorizedPacket(fixture.binding, selectTaskPacket());
      const produced = await producer.produce({
        callableId: TASK_QUERY,
        identity: identity(),
        packet,
        coverage: coverageRequest(token),
      });
      expect(produced.value).toEqual(TASK_ROW_IMAGE);
      expect(produced.head.position).toBe("0");
      expect(produced.coverage).toBeNull();
      expect(produced.coverageCapacity).toEqual({
        axis: "coverage-bytes",
        actual: expect.any(Number),
        limit: 262_144,
      });
      expect(produced.coverageCapacity!.actual).toBeGreaterThan(262_144);
    },
  );

  it("reuses the exact image projection and packet authority and omits the application runner", async () => {
    const fixture = scriptedFixture();
    expect(fixture.binding.snapshotBinder.moduleAuthority).toBe(
      fixture.binding.binder.moduleAuthority,
    );
    expect(fixture.binding.snapshotBinder.moduleAuthority).toBe(
      fixture.binding.modulePackets?.moduleAuthority,
    );
    const snapshotRunner = createQuerySnapshotRunner(fixture.port, fixture.binding.snapshotBinder);
    const applicationRunner = createApplicationTransactionRunner(
      fixture.port,
      fixture.binding.binder,
    );
    expect(snapshotRunner.moduleAuthority).toBe(applicationRunner.moduleAuthority);
    expect(Object.keys(snapshotRunner).sort()).toEqual([
      "initializeProjectChangeJournal",
      "moduleAuthority",
      "snapshot",
    ]);
    expect("transaction" in snapshotRunner).toBe(false);
    expect("transactInvocationAttempt" in snapshotRunner).toBe(false);
    expect("transaction" in applicationRunner).toBe(true);
    await snapshotRunner.snapshot(async (snapshot) => {
      expect(isQuerySnapshotForBinder(snapshot, fixture.binding.snapshotBinder)).toBe(true);
      expect(Object.keys(snapshot).sort()).toEqual([
        "journal",
        "query",
        "readInvocationCoverage",
        "storageReads",
      ]);
      expect(Object.keys(snapshot.query).sort()).toEqual(["executeAuthorized"]);
      expect("selectById" in snapshot.query).toBe(false);
      expect("rollbackBoundary" in snapshot).toBe(false);
      expect("transaction" in snapshot).toBe(false);
    });
  });

  it("refuses the application rollback-boundary claim on a read-snapshot session", async () => {
    const fixture = scriptedFixture();
    await expect(
      fixture.port.readSnapshot(async (session) => fixture.binding.binder.bind(session)),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { phase: "session-scope", reason: "session-refusal" } },
    });
    await expect(
      fixture.port.readSnapshot(async (session) => {
        claimApplicationAssemblyDatabaseSession(session);
      }),
    ).rejects.toBeInstanceOf(DatabasePortRefusal);
    await expect(
      fixture.port.readSnapshot(async (session) => {
        claimApplicationAssemblyDatabaseSession(session);
      }),
    ).rejects.toMatchObject({ kind: "rollback-boundary-read-snapshot" });
  });

  it("mints opaque host-owned binding metadata over the exact snapshot tuple", async () => {
    const fixture = scriptedFixture();
    const producer = createQuerySnapshotProducer(
      createQuerySnapshotRunner(fixture.port, fixture.binding.snapshotBinder),
      fixture.binding,
    );
    const packet = await authorizedPacket(fixture.binding, selectTaskPacket());
    const tuple = identity({ sessionId: "session-binding" });
    const produced = await producer.produce({
      callableId: TASK_QUERY,
      identity: tuple,
      packet,
    });

    expect(produced.metadata).toEqual({ handle: produced.binding.handle });
    expect(produced.binding.identity).toEqual(tuple);
    expect(produced.binding.identity.query.scope).toBe(tuple.query.scope);
    expect(produced.binding.identity.query.versionId).toBe(tuple.query.versionId);
    expect(produced.binding.head).toEqual(produced.head);
    expect(JSON.stringify(produced.metadata)).not.toContain(CURSOR_STREAM_ID);
    expect(JSON.stringify(produced.metadata)).not.toContain(tuple.query.versionId);
    expect(JSON.stringify(produced.metadata)).not.toContain(tuple.sessionId);
    expect(produced.binding.handle).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(QUERY_REFRESH_BINDING_HEADER).toBe("x-karst-query-binding");
    expect(producer.lookup(produced.binding.handle)?.handle).toBe(produced.binding.handle);
  });

  it(
    "mints an independent handle at a later head",
    {
      timeout: QUERY_SELECT_TEST_TIMEOUT_MS,
    },
    async () => {
      const fixture = await liveFixture();
      const registry = createQueryRefreshBindingRegistry();
      const producer = createQuerySnapshotProducer(
        createQuerySnapshotRunner(fixture.port, fixture.binding.snapshotBinder),
        fixture.binding,
        registry,
      );
      const packet = await authorizedPacket(fixture.binding, selectTaskPacket());
      const tuple = identity();
      const first = await producer.produce({
        callableId: TASK_QUERY,
        identity: tuple,
        packet,
      });
      const physicalBinder = createPhysicalDatabaseBinder(fixture.binding.projection);
      const nextHead = await fixture.port.transaction(async (session) => {
        const physical = await physicalBinder.bind(session);
        return physical.appendChangeFacts(JOURNAL_ID, [{ kind: "row", table: "task" }]);
      });
      const second = await producer.produce({
        callableId: TASK_QUERY,
        identity: tuple,
        packet,
      });

      expect(second.binding.handle).not.toBe(first.binding.handle);
      expect(second.head).toEqual(nextHead);
      expect(registry.lookup(first.binding.handle)?.handle).toBe(first.binding.handle);
      expect(JSON.stringify(second.metadata)).not.toContain(first.binding.handle);
      expect(producer.lookup(first.binding.handle)?.head.position).toBe("0");
    },
  );

  it("keeps bindings independent across query identity and opaque scope", async () => {
    const fixture = scriptedFixture();
    const registry = createQueryRefreshBindingRegistry();
    const producer = createQuerySnapshotProducer(
      createQuerySnapshotRunner(fixture.port, fixture.binding.snapshotBinder),
      fixture.binding,
      registry,
    );
    const packet = await authorizedPacket(fixture.binding, selectTaskPacket());
    const image = nextImageId();
    const sharedScope = mintScope("shared-scope");
    const firstQuery = await producer.produce({
      callableId: TASK_QUERY,
      identity: identity({
        sessionId: "fence-session",
        releaseImageId: image,
        versionId: "tasks.v1",
        scope: sharedScope,
      }),
      packet,
    });
    const otherQuery = await producer.produce({
      callableId: TASK_QUERY,
      identity: identity({
        sessionId: "fence-session",
        releaseImageId: image,
        versionId: "tasks.v2",
        scope: sharedScope,
      }),
      packet,
    });
    const otherScope = await producer.produce({
      callableId: TASK_QUERY,
      identity: identity({
        sessionId: "fence-session",
        releaseImageId: image,
        versionId: "tasks.v1",
        scope: mintScope("other-scope"),
      }),
      packet,
    });

    expect(registry.lookup(otherQuery.binding.handle)?.handle).toBe(otherQuery.binding.handle);
    expect(registry.lookup(otherScope.binding.handle)?.handle).toBe(otherScope.binding.handle);
    expect(firstQuery.binding.handle).not.toBe(otherQuery.binding.handle);

    const firstIncarnation = await producer.produce({
      callableId: TASK_QUERY,
      identity: identity({
        sessionId: "fence-session",
        sessionIncarnation: 1,
        releaseImageId: image,
        versionId: "tasks.v1",
        scope: sharedScope,
      }),
      packet,
    });
    const laterIncarnation = await producer.produce({
      callableId: TASK_QUERY,
      identity: identity({
        sessionId: "fence-session",
        sessionIncarnation: 2,
        releaseImageId: image,
        versionId: "tasks.v1",
        scope: sharedScope,
      }),
      packet,
    });
    expect(registry.lookup(laterIncarnation.binding.handle)?.handle).toBe(
      laterIncarnation.binding.handle,
    );
    expect(producer.lookup(firstIncarnation.binding.handle)?.handle).toBe(
      firstIncarnation.binding.handle,
    );
    expect(firstQuery.binding.handle).not.toBe(otherScope.binding.handle);
  });

  it("scans facts after the scan position, merges only related groups, and never treats a fact as a value", async () => {
    const fixture = await liveFixture();
    const base = createQuerySnapshotRunner(fixture.port, fixture.binding.snapshotBinder);
    const scannedFrom: (string | undefined)[] = [];
    const runner: typeof base = Object.freeze({
      ...base,
      snapshot: <T>(
        work: (snapshot: Parameters<Parameters<typeof base.snapshot>[0]>[0]) => T | Promise<T>,
        signal?: AbortSignal,
      ) =>
        base.snapshot(
          (snapshot) =>
            work({
              ...snapshot,
              journal: Object.freeze({
                ...snapshot.journal,
                scanChangeFacts(journalId: string, after?: ChangeCursor) {
                  scannedFrom.push(after?.position);
                  return snapshot.journal.scanChangeFacts(journalId, after);
                },
              }),
            }),
          signal,
        ),
    });
    const producer = createQuerySnapshotProducer(runner, fixture.binding);
    const packet = await authorizedPacket(fixture.binding, selectTaskPacket());
    const produced = await producer.produce({
      callableId: TASK_QUERY,
      identity: identity(),
      packet,
    });
    expect(producer.lookup(produced.binding.handle)).toMatchObject({
      dependency: { kind: "tables", tables: new Set(["task"]) },
      scanned: produced.head,
    });
    expect(produced.metadata).toEqual({ handle: produced.binding.handle });
    const physicalBinder = createPhysicalDatabaseBinder(fixture.binding.projection);
    const append = (table: string) =>
      fixture.port.transaction(async (session) => {
        const physical = await physicalBinder.bind(session);
        await physical.appendChangeFacts(JOURNAL_ID, [{ kind: "row", table }]);
      });
    await append("task");
    await append("task");
    await append("unrelated");

    const scan = await producer.scanBinding(produced.binding.handle);
    expect(produced.value).toEqual([{ id: TASK_ID, title: "alpha" }]);
    expect(JSON.stringify(produced.value)).not.toContain("row");
    expect(scan).toMatchObject({
      outcome: "refresh",
      record: {
        dirtyHead: { streamId: CURSOR_STREAM_ID, position: "2" },
        scanned: { streamId: CURSOR_STREAM_ID, position: "3" },
      },
    });
    expect(JSON.stringify(scan)).not.toContain("alpha");
    // Repeated unrelated writes: each scan starts after the groups already inspected.
    await append("unrelated");
    await producer.scanBinding(produced.binding.handle);
    await producer.scanBinding(produced.binding.handle);
    expect(scannedFrom).toEqual(["0", "3", "4"]);
    expect(producer.lookup(produced.binding.handle)?.dirtyHead?.position).toBe("2");
    // A shape fact fences once; the retained fence answers later scans without a journal read.
    await fixture.port.transaction(async (session) => {
      await (
        await physicalBinder.bind(session)
      ).appendChangeFacts(JOURNAL_ID, [{ kind: "shape", scope: "project" }]);
    });
    expect((await producer.scanBinding(produced.binding.handle))?.outcome).toBe("fenced");
    expect((await producer.scanBinding(produced.binding.handle))?.outcome).toBe("fenced");
    expect(scannedFrom).toEqual(["0", "3", "4", "4"]);
    expect(await producer.scanBinding("missing-handle")).toBeUndefined();
  });

  /**
   * A producer over `fixture` whose runner counts its snapshots, records where each journal scan
   * starts and runs `onScan` before each (to write during a turn, or to fail a read).
   */
  const countedScans = (fixture: Awaited<ReturnType<typeof liveFixture>>) => {
    const base = createQuerySnapshotRunner(fixture.port, fixture.binding.snapshotBinder);
    const scannedFrom: (string | undefined)[] = [];
    const hooks: { onScan?: (() => void | Promise<void>) | undefined } = {};
    let snapshots = 0;
    const runner: typeof base = Object.freeze({
      ...base,
      snapshot: <T>(
        work: (snapshot: Parameters<Parameters<typeof base.snapshot>[0]>[0]) => T | Promise<T>,
        signal?: AbortSignal,
      ) => {
        snapshots += 1;
        return base.snapshot(
          (snapshot) =>
            work({
              ...snapshot,
              journal: Object.freeze({
                ...snapshot.journal,
                async scanChangeFacts(journalId: string, after?: ChangeCursor) {
                  scannedFrom.push(after?.position);
                  await hooks.onScan?.();
                  return snapshot.journal.scanChangeFacts(journalId, after);
                },
              }),
            }),
          signal,
        );
      },
    });
    const producer = createQuerySnapshotProducer(runner, fixture.binding);
    const physicalBinder = createPhysicalDatabaseBinder(fixture.binding.projection);
    return {
      producer,
      scannedFrom,
      hooks,
      snapshots: () => snapshots,
      append: (table: string) =>
        fixture.port.transaction(async (session) => {
          const physical = await physicalBinder.bind(session);
          await physical.appendChangeFacts(JOURNAL_ID, [{ kind: "row", table }]);
        }),
      /**
       * Three bindings: `task` reads the task table and `nothing` reads no table, both at one
       * scan position; `late` reads the task table from the position after one unrelated write.
       */
      async bindings() {
        const packet = await authorizedPacket(fixture.binding, selectTaskPacket());
        const task = await producer.produce({
          callableId: TASK_QUERY,
          identity: identity({ sessionId: "task" }),
          packet,
        });
        const nothing = producer.mint(
          identity({ sessionId: "nothing" }),
          task.head,
          "app/query.ts#readsNothing",
        );
        await this.append("unrelated");
        const late = await producer.produce({
          callableId: TASK_QUERY,
          identity: identity({ sessionId: "late" }),
          packet,
        });
        return [task.binding.handle, nothing.handle, late.binding.handle] as const;
      },
    };
  };
  const scanResult = (
    scan: Awaited<ReturnType<ReturnType<typeof createQuerySnapshotProducer>["scanBinding"]>>,
  ) => ({
    outcome: scan?.outcome,
    scanned: scan?.record.scanned.position,
    dirtyHead: scan?.record.dirtyHead?.position,
  });

  it("scans begun in one turn share a snapshot and one journal read per scan position, each with its own scan's result", async () => {
    const fixture = await liveFixture();
    const together = countedScans(fixture);
    const alone = countedScans(fixture);
    const shared = await together.bindings();
    const single = await alone.bindings();
    await together.append("task");

    const before = { together: together.snapshots(), alone: alone.snapshots() };
    together.scannedFrom.length = 0;
    alone.scannedFrom.length = 0;
    const sharedScans = await Promise.all(
      shared.map((handle) => together.producer.scanBinding(handle)),
    );
    const singleScans = [];
    for (const handle of single) singleScans.push(await alone.producer.scanBinding(handle));
    // Hit: the two bindings at one position share one read. Miss: the later position has its own.
    expect(together.snapshots() - before.together).toBe(1);
    expect(new Set(together.scannedFrom).size).toBe(2);
    expect(together.scannedFrom).toHaveLength(2);
    expect(alone.snapshots() - before.alone).toBe(3);
    expect(alone.scannedFrom).toHaveLength(3);
    expect(sharedScans.map(scanResult)).toEqual(singleScans.map(scanResult));
    // The shared read gives each binding its own verdict: the task write refreshes the bindings
    // that read the table and leaves the one that reads nothing current.
    expect(sharedScans.map((scan) => scan?.outcome)).toEqual(["refresh", "current", "refresh"]);
    expect(sharedScans[1]?.record.dirtyHead).toBeUndefined();
    expect(new Set(sharedScans.map((scan) => scan?.record.scanned.position)).size).toBe(1);
    // A scan in a later turn opens its own snapshot, from the position the first one reached.
    await together.producer.scanBinding(shared[0]);
    expect(together.snapshots() - before.together).toBe(2);
    expect(together.scannedFrom[2]).toBe(sharedScans[0]?.record.scanned.position);
  });

  it("a write during a turn's snapshot is left to the next scan, and a failed read fails only its turn", async () => {
    const fixture = await liveFixture();
    const together = countedScans(fixture);
    const alone = countedScans(fixture);
    const shared = await together.bindings();
    const single = await alone.bindings();
    // What each binding's own scan finds before the write.
    const singleScans = [];
    for (const handle of single) singleScans.push(await alone.producer.scanBinding(handle));

    // The write starts between the turn's two reads, with the second held: it lands beside the
    // open snapshot where the database runs it there, and right after it otherwise. It starts
    // from this test's own context, since the port refuses a transaction inside a snapshot.
    let opened!: () => void;
    const snapshotOpen = new Promise<void>((resolve) => (opened = resolve));
    let proceed!: () => void;
    const writeStarted = new Promise<void>((resolve) => (proceed = resolve));
    let reads = 0;
    together.hooks.onScan = async () => {
      if ((reads += 1) < 2) return;
      together.hooks.onScan = undefined;
      opened();
      await writeStarted;
    };
    const turn = Promise.all(shared.map((handle) => together.producer.scanBinding(handle)));
    await snapshotOpen;
    const write = together.append("task");
    await Promise.race([write, new Promise((resolve) => setTimeout(resolve, 100))]);
    proceed();
    const sharedScans = await turn;
    expect(sharedScans.map(scanResult)).toEqual(singleScans.map(scanResult));
    expect(sharedScans.map((scan) => scan?.outcome)).toEqual(["current", "current", "current"]);
    await write;
    // The next scan finds the row, for the bindings that read its table.
    const next = await Promise.all(shared.map((handle) => together.producer.scanBinding(handle)));
    expect(next.map((scan) => scan?.outcome)).toEqual(["refresh", "current", "refresh"]);
    expect(next[0]?.record.dirtyHead).toEqual(next[0]?.record.scanned);

    // A read that fails rejects every scan of its turn; the next turn reads again.
    const failure = new Error("journal read failed");
    together.hooks.onScan = () => {
      together.hooks.onScan = undefined;
      throw failure;
    };
    const failed = await Promise.allSettled(
      shared.map((handle) => together.producer.scanBinding(handle)),
    );
    expect(failed.map((result) => result.status)).toEqual(["rejected", "rejected", "rejected"]);
    const after = await Promise.all(shared.map((handle) => together.producer.scanBinding(handle)));
    expect(after.map((scan) => scan?.outcome)).toEqual(["refresh", "current", "refresh"]);
    expect(after.map(scanResult)).toEqual(next.map(scanResult));
  });

  it("refreshes every active query from the raw transaction's one scope-unknown fact", async () => {
    const fixture = await liveFixture();
    const producer = createQuerySnapshotProducer(
      createQuerySnapshotRunner(fixture.port, fixture.binding.snapshotBinder),
      fixture.binding,
    );
    const select = await authorizedPacket(fixture.binding, selectTaskPacket());
    const first = await producer.produce({
      callableId: TASK_QUERY,
      identity: identity({ sessionId: "raw-first" }),
      packet: select,
    });
    // A query whose runs read nothing still refreshes on a change of unknown scope.
    const second = {
      binding: producer.mint(
        identity({ sessionId: "raw-second", versionId: "tasks.admin.v1" }),
        first.head,
        "app/query.ts#readsNothing",
      ),
    };
    expect(producer.lookup(second.binding.handle)?.dependency).toEqual({
      kind: "tables",
      tables: new Set(),
    });
    const raw = await authorizedPacket(
      fixture.binding,
      Object.freeze({
        sql: `update public.task set title = $1 where id = $2`,
        params: Object.freeze(["raw-updated", TASK_ID]),
        method: "execute" as const,
        reach: Object.freeze({
          reads: Object.freeze(["db.*"]),
          writes: Object.freeze(["db.*"]),
        }),
        operation: Object.freeze({ kind: "raw" as const, metadataKind: "update" as const }),
      }),
    );
    await createApplicationTransactionRunner(fixture.port, fixture.binding.binder).transaction(
      (transaction) => transaction.project.executeAuthorized!(raw),
    );

    expect(await scanJournalAfter(fixture, first.binding.head)).toMatchObject({
      type: "incremental",
      groups: [{ facts: [{ kind: "scope-unknown" }] }],
    });
    expect((await producer.scanBinding(first.binding.handle))?.outcome).toBe("refresh");
    expect((await producer.scanBinding(second.binding.handle))?.outcome).toBe("refresh");
    expect(producer.lookup(first.binding.handle)?.dirtyHead).toEqual({
      streamId: CURSOR_STREAM_ID,
      position: "1",
    });
    expect(producer.lookup(second.binding.handle)?.dirtyHead).toEqual({
      streamId: CURSOR_STREAM_ID,
      position: "1",
    });
    await expect(
      fixture.database.query(`select title from public.task where id = $1`, [TASK_ID]),
    ).resolves.toMatchObject({ rows: [{ title: "raw-updated" }] });
  });

  it("refuses a write packet on the snapshot path and keeps QueryRuntime values as query rows", async () => {
    const fixture = await liveFixture();
    const producer = createQuerySnapshotProducer(
      createQuerySnapshotRunner(fixture.port, fixture.binding.snapshotBinder),
      fixture.binding,
    );
    const write = await authorizedPacket(fixture.binding, insertTaskPacket());
    await expect(
      producer.produce({
        callableId: TASK_QUERY,
        identity: identity(),
        packet: write,
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { phase: "execute", reason: "vehicle-failure" } },
    });
    expect(
      (await fixture.database.query(`select count(*)::int as n from public.task`)).rows,
    ).toEqual([{ n: 1 }]);
  });

  it("binds a second snapshot independently and disposes an expired handle", async () => {
    const fixture = scriptedFixture();
    const producer = createQuerySnapshotProducer(
      createQuerySnapshotRunner(fixture.port, fixture.binding.snapshotBinder),
      fixture.binding,
    );
    const packet = await authorizedPacket(fixture.binding, selectTaskPacket());
    const first = await producer.produce({
      callableId: TASK_QUERY,
      identity: identity({ sessionId: "a" }),
      packet,
    });
    const second = await producer.produce({
      callableId: TASK_QUERY,
      identity: identity({ sessionId: "b" }),
      packet,
    });
    expect(first.binding.handle).not.toBe(second.binding.handle);
    producer.dispose(first.binding.handle);
    expect(producer.lookup(first.binding.handle)).toBeUndefined();
    expect(producer.lookup(second.binding.handle)?.handle).toBe(second.binding.handle);
    expect(fixture.calls.filter((sql) => sql === "SET LOCAL search_path = public")).toHaveLength(2);
    producer.disposeAll();
    expect(producer.lookup(second.binding.handle)).toBeUndefined();
  });

  it("exposes only packet-consuming produce and does not carry coordinator callback authority", async () => {
    const fixture = scriptedFixture();
    const runner = createQuerySnapshotRunner(fixture.port, fixture.binding.snapshotBinder);
    const assembly = createQuerySnapshotAssembly(runner, fixture.binding);
    const producer = assembly.producer;
    const authorizedAttempt = Symbol.for("karst.querySnapshotAuthorizedAttempt");
    const producerKeys = [
      "dispose",
      "disposeAll",
      "initialize",
      "lookup",
      "mint",
      "nextGeneration",
      "produce",
      "scanBinding",
      "selected",
    ];
    expect("produceAdmitted" in producer).toBe(false);
    expect("snapshotAuthorized" in producer).toBe(false);
    expect("transactQuerySnapshotAttempt" in producer).toBe(false);
    expect("attempt" in producer).toBe(false);
    expect(Object.keys(producer).sort()).toEqual(producerKeys);
    expect(Reflect.ownKeys(producer).sort()).toEqual(producerKeys);
    expect(Object.getOwnPropertySymbols(producer)).toEqual([]);
    expect((producer as unknown as Record<symbol, unknown>)[authorizedAttempt]).toBeUndefined();
    expect(assembly.attempt).not.toBe(producer);
    expect("producer" in assembly.attempt).toBe(false);
    expect(Object.keys(assembly.attempt)).toEqual(["transactQuerySnapshotAttempt"]);

    const captured = await assembly.attempt.transactQuerySnapshotAttempt(async (ops) => {
      const head = await ops.readHead();
      expect(head.streamId).not.toBe(JOURNAL_ID);
      return "ok";
    });
    expect(captured).toEqual({
      value: "ok",
      head: { streamId: CURSOR_STREAM_ID, position: "0" },
    });
    const skipped = await assembly.attempt.transactQuerySnapshotAttempt(async () => "skipped-head");
    expect(skipped).toEqual({ value: "skipped-head" });
    expect(skipped.head).toBeUndefined();
    expect(JSON.stringify(skipped)).not.toContain(JOURNAL_ID);

    const producerOnly = createQuerySnapshotProducer(runner, fixture.binding);
    expect(Object.getOwnPropertySymbols(producerOnly)).toEqual([]);
    expect((producerOnly as unknown as Record<symbol, unknown>)[authorizedAttempt]).toBeUndefined();
    expect("transactQuerySnapshotAttempt" in producerOnly).toBe(false);
  });

  it(
    "runs a second PGlite query attempt while the first awaits non-database work",
    {
      timeout: QUERY_SELECT_TEST_TIMEOUT_MS,
    },
    async () => {
      const database = await openFreshPGlite();
      try {
        await database.exec(renderKarstMetadataDdl());
        const binding = createApplicationDatabaseBindingCache().getOrCreate({
          releaseImageId: nextImageId(),
          entities: [TASK_ENTITY],
          serverTableEntities: SERVER_TABLE_ENTITIES,
        });
        const assembly = createQuerySnapshotAssembly(
          createQuerySnapshotRunner(createPGliteDatabasePort(database), binding.snapshotBinder),
          binding,
        );
        await assembly.producer.initialize();
        let entered!: () => void;
        const started = new Promise<void>((resolve) => {
          entered = resolve;
        });
        let release!: () => void;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        const first = assembly.attempt.transactQuerySnapshotAttempt(async (ops) => {
          entered();
          await held;
          return ops.readHead();
        });
        await started;
        const second = assembly.attempt.transactQuerySnapshotAttempt((ops) => ops.readHead());
        try {
          expect(
            await Promise.race([
              second.then(() => "second"),
              new Promise((resolve) => setTimeout(() => resolve("blocked"), 2_000)),
            ]),
          ).toBe("second");
        } finally {
          release();
          await Promise.all([first, second]);
        }
      } finally {
        await database.close();
      }
    },
  );

  /**
   * A Frame delivery reads its accepted journal head (host `acceptHead`) in one query
   * snapshot before `delivery-open`. A module action that may write runs its handler, from its first
   * database call, inside one application write transaction (`transactInvocationAttempt`), so a
   * handler that awaits non-database work after that call keeps that transaction open. PGlite has one connection: the head snapshot
   * queues behind the open write and answers the post-commit head once it commits. PostgreSQL reads
   * the committed head at once on another pooled connection. Neither reads the uncommitted append.
   */
  it(
    "a delivery's head snapshot waits for an open write transaction on PGlite but not on PostgreSQL",
    {
      timeout: QUERY_SELECT_LIVE_TEST_TIMEOUT_MS,
    },
    async () => {
      const acceptHead =
        (port: DatabasePort, binding: ApplicationDatabaseImageBinding) => async () =>
          (
            await createQuerySnapshotAssembly(
              createQuerySnapshotRunner(port, binding.snapshotBinder),
              binding,
            ).attempt.transactQuerySnapshotAttempt(async (ops) => {
              await ops.readHead();
              return null;
            })
          ).head;
      /** An action-shaped write: append a change fact, then await non-database work before commit. */
      const heldWrite = (port: DatabasePort, binding: ApplicationDatabaseImageBinding) => {
        let entered!: () => void;
        const inside = new Promise<void>((resolve) => {
          entered = resolve;
        });
        let release!: () => void;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        const physicalBinder = createPhysicalDatabaseBinder(binding.projection);
        const committed = port.transaction(async (session) => {
          const head = await (
            await physicalBinder.bind(session)
          ).appendChangeFacts(JOURNAL_ID, [{ kind: "row", table: "task" }]);
          entered();
          await held;
          return head;
        });
        return { inside, release, committed };
      };
      const race = <T>(read: Promise<T>) =>
        Promise.race([
          read.then((value) => ({ answered: value })),
          new Promise<"held">((resolve) => setTimeout(() => resolve("held"), 1_000)),
        ]);

      const pglite = await openFreshPGlite();
      try {
        await pglite.exec(renderKarstMetadataDdl());
        await pglite.exec(TASK_DDL);
        const port = createPGliteDatabasePort(pglite);
        const binding = createApplicationDatabaseBindingCache().getOrCreate({
          releaseImageId: nextImageId(),
          entities: [TASK_ENTITY],
          serverTableEntities: SERVER_TABLE_ENTITIES,
        });
        await createQuerySnapshotAssembly(
          createQuerySnapshotRunner(port, binding.snapshotBinder),
          binding,
        ).producer.initialize();
        const before = await acceptHead(port, binding)();
        const write = heldWrite(port, binding);
        await write.inside;
        const read = acceptHead(port, binding)();
        try {
          expect(await race(read)).toBe("held");
        } finally {
          write.release();
        }
        const after = await write.committed;
        expect(after).not.toEqual(before);
        // Once the write commits, the queued snapshot opens and reads the committed head, not a torn one.
        expect(await read).toEqual(after);
      } finally {
        await pglite.close();
      }

      const fixture = await liveFixture();
      const before = await acceptHead(fixture.port, fixture.binding)();
      const write = heldWrite(fixture.port, fixture.binding);
      await write.inside;
      try {
        // Answered while the write is open, at the last committed head: the append is invisible.
        expect(await race(acceptHead(fixture.port, fixture.binding)())).toEqual({
          answered: before,
        });
      } finally {
        write.release();
      }
      const after = await write.committed;
      expect(after).not.toEqual(before);
      expect(await acceptHead(fixture.port, fixture.binding)()).toEqual(after);
    },
  );

  async function listenQueryGetHost(input: {
    readonly version: string;
    readonly mappings?: "one" | "none" | "many";
    readonly runtime?: ServerOperationRuntime;
    readonly runtimeFor?: (host: ServerHost) => ServerOperationRuntime;
    readonly installProducer?: boolean;
    readonly port?: DatabasePort;
    readonly anonymousPerimeter?: boolean;
    readonly tenantId?: string;
    readonly queryImpl?: "echo" | "select";
  }) {
    const fixture = input.port === undefined ? scriptedFixture() : undefined;
    const native = await nativeQueryArtifact(
      input.version,
      input.mappings ?? "one",
      input.tenantId,
      input.queryImpl ?? "echo",
    );
    const root = await mkdtemp(join(tmpdir(), "query-snapshot-get-host-"));
    roots.push(root);
    await new FsArtifactStore(root).publish(native.artifact);
    const deferred = deferredService();
    let listenPort = 0;
    let perimeter:
      | {
          readonly anonymousPerimeter: AnonymousPerimeterProfile;
          readonly anonymousPerimeterRecordSink: () => undefined;
        }
      | undefined;
    if (input.anonymousPerimeter === true) {
      listenPort = await unusedLoopbackPort();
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
      perimeter = {
        anonymousPerimeter: checked.ok,
        anonymousPerimeterRecordSink: () => undefined,
      };
    }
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
      ...(input.installProducer === false
        ? {}
        : { applicationDatabasePort: input.port ?? fixture!.port }),
      ...(perimeter === undefined ? {} : perimeter),
      operationInvocation: deferred.service,
    });
    openHosts.push(host);
    const runtime = input.runtimeFor?.(host) ?? input.runtime;
    if (runtime === undefined) {
      throw new Error("query GET host runtime missing");
    }
    deferred.bind(
      createOperationInvocationService({
        serving: host.operationServingAuthority(),
        runtime,
      }),
    );
    await host.listen();
    await host.activate(native.artifact.v);
    const releaseImageId = await releaseImageIdOfArtifact(native.artifact);
    return { fixture, native, deferred, host, releaseImageId };
  }

  function queryGetPath(serverReferenceId: string, args: readonly unknown[] = ["queried"]): string {
    return (
      `/_server/data/${encodeURIComponent(serverReferenceId)}` +
      `?args=${encodeURIComponent(JSON.stringify(args))}`
    );
  }

  function readSnapshotTransaction(calls: readonly string[]): string[] {
    const begin = "begin isolation level repeatable read read only";
    const start = calls.lastIndexOf(begin);
    expect(start).toBeGreaterThanOrEqual(0);
    return calls.slice(start);
  }

  it(
    "serves GET /_server through the checked runtime on the read snapshot",
    {
      timeout: QUERY_SELECT_TEST_TIMEOUT_MS,
    },
    async () => {
      const opened = await listenQueryGetHost({
        version: "native-solid-get-snapshot",
        queryImpl: "select",
        anonymousPerimeter: true,
        tenantId: "native-solid-get-snapshot",
        runtimeFor: (host) => queryHostRuntime(host, "native-solid-get-snapshot", "host-anonymous"),
      });
      const session = opened.host.anonymousSessionIncarnation();
      expect(session).toEqual(
        expect.objectContaining({
          sessionId: expect.stringMatching(/^anonymous-session:/),
          incarnation: 1,
        }),
      );
      const producer = querySnapshotProducerForHost(opened.host, opened.releaseImageId);
      const attempt = querySnapshotAttemptForHost(opened.host, opened.releaseImageId);
      const servingSnapshot = opened.host
        .operationServingAuthority()
        .querySnapshotFor?.(opened.releaseImageId);
      expect(producer).toBeDefined();
      expect(attempt).toBeDefined();
      expect(attempt).not.toBe(producer);
      expect(servingSnapshot).toEqual({ producer });
      expect("runner" in (servingSnapshot ?? {})).toBe(false);
      expect("attempt" in (servingSnapshot ?? {})).toBe(false);
      expect("transactQuerySnapshotAttempt" in (servingSnapshot ?? {})).toBe(false);
      expect("snapshotAuthorized" in (producer ?? {})).toBe(false);
      expect("transactQuerySnapshotAttempt" in (producer ?? {})).toBe(false);
      expect(Object.getOwnPropertySymbols(producer ?? {})).toEqual([]);
      expect(
        (producer as unknown as Record<symbol, unknown> | undefined)?.[
          Symbol.for("karst.querySnapshotAuthorizedAttempt")
        ],
      ).toBeUndefined();

      const response = await fetch(
        `http://127.0.0.1:${opened.host.port()}${queryGetPath(
          opened.native.queryReference.serverReferenceId,
          ["alpha"],
        )}`,
        { method: "GET" },
      );
      const bodyText = await response.text();
      const handle = response.headers.get(QUERY_REFRESH_BINDING_HEADER);
      expect(response.status, bodyText).toBe(200);
      expect(response.headers.get("x-karst-query-envelope")).toBe("3");
      const snapshotSql = readSnapshotTransaction(opened.fixture!.calls);
      const headIndex = snapshotSql.findIndex((sql) => sql.includes(CHANGE_STREAM_HEADS_TABLE));
      const selectIndex = snapshotSql.findIndex((sql) => sql.includes('from "task"'));
      const commitIndex = snapshotSql.lastIndexOf("commit");
      const encoded = encodeTransportTuple(["alpha"]);

      const paired = JSON.parse(bodyText) as { value: unknown; karstQuery: unknown };
      expect(paired.value).toEqual(TASK_ROW_IMAGE);
      expect(
        validateQueryResponseMetadataV3(paired.karstQuery, {
          queryKey: 'tasks["alpha"]',
          sourceServerReferenceId: opened.native.queryReference.serverReferenceId,
          encodedArguments: encoded.ok ? encoded.encoded : "",
          payload: paired.value,
        }),
      ).toMatchObject({ binding: handle, coverage: null });
      expect(bodyText).not.toBe(JSON.stringify("alpha"));
      expect(handle).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(handle).not.toContain("echo.v1");
      expect(handle).not.toContain(CURSOR_STREAM_ID);
      expect(handle).not.toContain(opened.native.queryReference.serverReferenceId);
      expect(handle).not.toContain(opened.native.queryVersion);
      expect(opened.deferred.requests).toEqual([
        {
          serverReferenceId: opened.native.queryReference.serverReferenceId,
          transport: "query",
          args: ["alpha"],
        },
      ]);
      expect(snapshotSql[0]).toBe("begin isolation level repeatable read read only");
      expect(selectIndex).toBeGreaterThan(0);
      expect(headIndex).toBeGreaterThan(selectIndex);
      expect(commitIndex).toBeGreaterThan(headIndex);
      expect(snapshotSql.at(-1)).toBe("commit");
      expect(encoded.ok).toBe(true);
      expect(producer?.lookup(handle ?? "")?.identity.query.encodedArguments).toBe(
        encoded.ok ? encoded.encoded : undefined,
      );
      // The relaxed-interpreted route's admitted reads, by journal table name.
      expect(producer?.lookup(handle ?? "")?.dependency).toEqual({
        kind: "tables",
        tables: new Set(["task"]),
      });
      expect(producer?.lookup(handle ?? "")?.handle).toBe(handle);
      expect(producer?.lookup(handle ?? "")?.identity.query.versionId).toBe(
        queryVersionId(opened.native.queryVersion),
      );
      expect(producer?.lookup(handle ?? "")?.identity.sessionId).toBe(session?.sessionId);
      expect(producer?.lookup(handle ?? "")?.identity.sessionIncarnation).toBe(
        session?.incarnation,
      );

      await opened.host.close();
      expect(querySnapshotProducerForHost(opened.host, opened.releaseImageId)).toBeUndefined();
      expect(producer?.lookup(handle ?? "")).toBeUndefined();
    },
  );

  it.each(["retired", "advanced"] as const)(
    "keeps the admitted query session when its bootstrap session is %s before snapshot minting",
    { timeout: QUERY_SELECT_TEST_TIMEOUT_MS },
    async (transition) => {
      const captured = Object.freeze({ sessionId: "bootstrap-session", incarnation: 7 });
      const successor = Object.freeze({ sessionId: "successor-session", incarnation: 8 });
      let sessionReads = 0;
      const opened = await listenQueryGetHost({
        version: `native-solid-get-session-${transition}`,
        tenantId: `native-solid-get-session-${transition}`,
        anonymousPerimeter: true,
        runtimeFor: (host) =>
          queryHostRuntime(
            host,
            `native-solid-get-session-${transition}`,
            "host-anonymous",
            true,
            () => {
              sessionReads += 1;
              // The first capture authorizes this request. Bootstrap acceptance can
              // retire the lease during the await before its snapshot is assembled.
              return sessionReads === 1
                ? captured
                : transition === "advanced"
                  ? successor
                  : undefined;
            },
          ),
      });
      const producer = querySnapshotProducerForHost(opened.host, opened.releaseImageId)!;
      await producer.initialize();
      // Exercise runtime admission directly: the HTTP host captures its own
      // request session before invoking this service.
      const invoke = async () => {
        const pinned = opened.host.operationServingAuthority().pin();
        try {
          return await opened.deferred.service.invoke(
            {
              serverReferenceId: opened.native.queryReference.serverReferenceId,
              transport: "query",
              args: ["alpha"],
            },
            pinned,
            {
              versionId: queryVersionId(opened.native.queryVersion),
              pins: HOST_PINS,
            },
          );
        } finally {
          pinned.release();
        }
      };
      const response = await invoke();
      expect(response.ok).toBe(true);
      if (!response.ok) throw new Error("admitted query did not settle");
      expect(sessionReads).toBe(1);
      const binding = producer.lookup(response.value.queryBindingHandle ?? "");
      expect(binding?.identity).toMatchObject({
        sessionId: captured.sessionId,
        sessionIncarnation: captured.incarnation,
        releaseImageId: opened.releaseImageId,
        activationId: HOST_PINS.activationId,
      });
      expect(response.value.outcome).toMatchObject({ kind: "succeeded", result: "alpha" });

      // Reusing the admitted session does not authorize another request after retirement.
      if (transition === "retired") {
        const later = await invoke();
        expect(later).toMatchObject({
          ok: false,
          code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
          repair: { params: { phase: "pre-accept" } },
        });
        expect(sessionReads).toBe(2);
      }
    },
  );

  it(
    "keeps an enrolled bootstrap query's captured session while initialization awaits lease settlement",
    {
      timeout: QUERY_SELECT_TEST_TIMEOUT_MS,
    },
    async () => {
      let pauseInitialization = false;
      let entered!: () => void;
      const initializing = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fixture = scriptedFixture(async (sql) => {
        if (!pauseInitialization || sql !== "begin") return;
        pauseInitialization = false;
        entered();
        await held;
      });
      const version = "native-solid-get-bootstrap-settlement";
      const opened = await listenQueryGetHost({
        version,
        tenantId: version,
        anonymousPerimeter: true,
        port: fixture.port,
        runtimeFor: (host) => queryHostRuntime(host, version, "host-anonymous"),
      });
      const session = opened.host.anonymousSessionIncarnation();
      const attemptId = `pba1_${"b".repeat(32)}`;
      const origin = `http://127.0.0.1:${opened.host.port()}`;
      const control = (path: string, body: unknown) =>
        fetch(`${origin}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${HOST_TOKEN}` },
          body: JSON.stringify(body),
        });
      expect(
        await (
          await control(UI_BOOTSTRAP_PATHS_V1.reserve, {
            revision: 1,
            kind: "reserve",
            attemptId,
            versionId: version,
          })
        ).json(),
      ).toMatchObject({ kind: "reserved" });
      const endpoint = `${origin}${queryGetPath(opened.native.queryReference.serverReferenceId)}`;
      const headers = { [UI_BOOTSTRAP_ATTEMPT_HEADER]: attemptId };
      pauseInitialization = true;
      const pending = fetch(endpoint, { headers });
      try {
        await initializing;
        expect(
          await (
            await control(UI_BOOTSTRAP_PATHS_V1.settle, {
              revision: 1,
              kind: "settle",
              attemptId,
              outcome: "transferred",
            })
          ).json(),
        ).toMatchObject({ kind: "settled", known: true });
      } finally {
        release();
      }
      const response = await pending;
      const body = await response.text();
      expect(response.status, body).toBe(200);
      expect(JSON.parse(body).value).toBe("queried");
      const handle = response.headers.get(QUERY_REFRESH_BINDING_HEADER);
      expect(
        querySnapshotProducerForHost(opened.host, opened.releaseImageId)?.lookup(handle ?? "")
          ?.identity,
      ).toMatchObject({
        sessionId: session?.sessionId,
        sessionIncarnation: session?.incarnation,
        releaseImageId: opened.releaseImageId,
      });
      const later = await fetch(endpoint, { headers });
      expect(later.status).toBe(410);
      expect(await later.json()).toMatchObject({
        diagnostic: { code: "KST_BOOTSTRAP_EXCHANGE_REFUSED", params: { reason: "terminal" } },
      });
      expect(later.headers.get(QUERY_REFRESH_BINDING_HEADER)).toBeNull();
    },
  );

  it(
    "pairs direct GET value with exact roster coverage, including an equal-head no-op commit",
    {
      timeout: QUERY_SELECT_LIVE_TEST_TIMEOUT_MS,
    },
    async () => {
      const fixture = await liveFixture();
      await fixture.database.exec(INVOCATION_JOURNAL_DDL);
      const version = "native-solid-get-paired-coverage";
      const opened = await listenQueryGetHost({
        version,
        tenantId: version,
        queryImpl: "select",
        port: fixture.port,
        anonymousPerimeter: true,
        runtimeFor: (host) => queryHostRuntime(host, version, "host-anonymous"),
      });
      const owner = opened.host.anonymousSessionIncarnation();
      expect(owner).toBeDefined();
      const token = "d".repeat(32);
      await acceptedCorrelation(fixture.database, token, owner!.sessionId, owner!.incarnation);
      const request = coverageRequest(token);
      const header = encodeQueryCoverageRequest(request);
      expect(header).toBeDefined();
      const get = async () => {
        const response = await fetch(
          `http://127.0.0.1:${opened.host.port()}${queryGetPath(
            opened.native.queryReference.serverReferenceId,
            ["alpha"],
          )}`,
          { headers: { [QUERY_COVERAGE_HEADER]: header! } },
        );
        const body = (await response.json()) as { value: unknown; karstQuery: unknown };
        const encoded = encodeTransportTuple(["alpha"]);
        expect(response.status).toBe(200);
        const checked = validateQueryResponseMetadataV3(body.karstQuery, {
          queryKey: 'tasks["alpha"]',
          sourceServerReferenceId: opened.native.queryReference.serverReferenceId,
          encodedArguments: encoded.ok ? encoded.encoded : "",
          payload: body.value,
          coverageRequest: request,
        });
        expect(checked).toBeDefined();
        expect(checked?.binding).toBe(response.headers.get(QUERY_REFRESH_BINDING_HEADER));
        return { value: body.value, metadata: checked! };
      };
      const before = await get();
      expect(before.value).toEqual(TASK_ROW_IMAGE);
      expect(before.metadata.coverage?.rows).toEqual([{ token, status: "uncovered" }]);
      const forged = await fetch(
        `http://127.0.0.1:${opened.host.port()}${queryGetPath(
          opened.native.queryReference.serverReferenceId,
          ["alpha"] as readonly unknown[],
        )}`,
        {
          headers: {
            [QUERY_COVERAGE_HEADER]: header!,
            [UI_COVERAGE_CONTINUATION_HEADER]: encodeUiCoverageContinuationV1({
              revision: 1,
              mountId: `udm1_${"a".repeat(32)}`,
            })!,
            [UI_COVERAGE_CREDENTIAL_HEADER]: "browser-forged",
          },
        },
      );
      expect(forged.status).not.toBe(200);
      expect(await forged.text()).toContain("KST_SERVER_OPERATION_INPUT_REFUSED");
      const encodedResult = encodeTransportValue({ accepted: false });
      expect(encodedResult.ok).toBe(true);
      if (!encodedResult.ok) return;
      await fixture.database.query(
        `update karst.invocation_journal
          set "maxFence" = 1, "committedFence" = 1,
              "encodedResult" = $1, "phase" = 'committed'
        where correlation_digest = $2`,
        [encodedResult.encoded, invocationCorrelationDigest(token)],
      );
      const after = await get();
      expect(after.value).toEqual(before.value);
      expect(after.metadata.head).toEqual(before.metadata.head);
      expect(after.metadata.coverage?.rows).toEqual([
        {
          token,
          status: "covered",
          committedFence: 1,
          encodedResult: encodedResult.encoded,
        },
      ]);
    },
  );

  it("does not treat a query that ignores the injected packet as snapshot evidence", async () => {
    const opened = await listenQueryGetHost({
      version: "native-solid-get-echo-packet",
      queryImpl: "echo",
      anonymousPerimeter: true,
      tenantId: "native-solid-get-echo-packet",
      runtimeFor: (host) =>
        queryHostRuntime(host, "native-solid-get-echo-packet", "host-anonymous"),
    });
    const response = await fetch(
      `http://127.0.0.1:${opened.host.port()}${queryGetPath(
        opened.native.queryReference.serverReferenceId,
        ["alpha"],
      )}`,
      { method: "GET" },
    );
    const bodyText = await response.text();
    const snapshotSql = readSnapshotTransaction(opened.fixture!.calls);

    expect(response.status, bodyText).toBe(200);
    const paired = JSON.parse(bodyText) as { value: unknown; karstQuery: unknown };
    expect(paired.value).toBe("alpha");
    expect(paired.value).not.toEqual(TASK_ROW_IMAGE);
    const encoded = encodeTransportTuple(["alpha"]);
    expect(
      validateQueryResponseMetadataV3(paired.karstQuery, {
        queryKey: 'tasks["alpha"]',
        sourceServerReferenceId: opened.native.queryReference.serverReferenceId,
        encodedArguments: encoded.ok ? encoded.encoded : "",
        payload: paired.value,
      }),
    ).toBeDefined();
    expect(snapshotSql.some((sql) => sql.includes('from "task"'))).toBe(false);
    expect(response.headers.get(QUERY_REFRESH_BINDING_HEADER)).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("fails GET when the checked runtime cannot encode the query result", async () => {
    const recorded = encodingFailureRuntime();
    const opened = await listenQueryGetHost({
      version: "native-solid-get-encode-fail",
      runtime: recorded.runtime,
    });
    const response = await fetch(
      `http://127.0.0.1:${opened.host.port()}${queryGetPath(opened.native.queryReference.serverReferenceId)}`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${HOST_TOKEN}` },
      },
    );
    const bodyText = await response.text();
    expect(recorded.invokes).toHaveLength(1);
    expect(response.status).not.toBe(200);
    expect(bodyText).not.toBe(JSON.stringify("queried"));
    expect(bodyText).not.toBe("null");
    expect(response.headers.get(QUERY_REFRESH_BINDING_HEADER)).toBeNull();
    expect(response.headers.get("x-karst-query-envelope")).toBeNull();
  });

  it("refuses GET when the query projection mapping is missing instead of using server-reference identity", async () => {
    const recorded = encodingFailureRuntime();
    const opened = await listenQueryGetHost({
      version: "native-solid-get-missing-query",
      mappings: "none",
      runtime: recorded.runtime,
    });
    const response = await fetch(
      `http://127.0.0.1:${opened.host.port()}${queryGetPath(opened.native.queryReference.serverReferenceId)}`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${HOST_TOKEN}` },
      },
    );
    const body = JSON.parse(await response.text()) as {
      readonly code?: string;
      readonly repair?: { readonly params?: { readonly reason?: string } };
    };
    expect(response.status).not.toBe(200);
    expect(recorded.invokes).toHaveLength(0);
    expect(body).toMatchObject({
      code: "KST_QUERY_HOST_AUTHORITY_FAILED",
      repair: { params: { reason: "query-projection-missing" } },
    });
    expect(response.headers.get(QUERY_REFRESH_BINDING_HEADER)).toBeNull();
  });

  it("answers a GET with no key when several query projections share one server reference", async () => {
    // Two pages that each declare `query(listMenu, "<own key>")`: a plain query's read sends no
    // key header, and no reader holds its binding.
    const version = "native-solid-get-shared-source-no-key";
    const opened = await listenQueryGetHost({
      version,
      mappings: "many",
      tenantId: version,
      anonymousPerimeter: true,
      runtimeFor: (host) => queryHostRuntime(host, version, "host-anonymous"),
    });
    const response = await fetch(
      `http://127.0.0.1:${opened.host.port()}${queryGetPath(
        opened.native.queryReference.serverReferenceId,
        ["alpha"],
      )}`,
    );
    const bodyText = await response.text();
    expect(response.status, bodyText).toBe(200);
    // No key names a reader, so no paired metadata: the body is the plain value.
    expect(response.headers.get("x-karst-query-envelope")).toBeNull();
    expect(JSON.parse(bodyText)).toBe("alpha");
    const handle = response.headers.get(QUERY_REFRESH_BINDING_HEADER);
    const producer = querySnapshotProducerForHost(opened.host, opened.releaseImageId);
    // The first record in query id order.
    expect(producer?.lookup(handle ?? "")?.identity.query.versionId).toBe(
      queryVersionId(TASKS_QUERY_VERSION),
    );
  });

  it("uses a checked direct key to select one projection sharing a server reference", async () => {
    const version = "native-solid-get-shared-source-key";
    const opened = await listenQueryGetHost({
      version,
      mappings: "many",
      tenantId: version,
      anonymousPerimeter: true,
      runtimeFor: (host) => queryHostRuntime(host, version, "host-anonymous"),
    });
    const endpoint = `http://127.0.0.1:${opened.host.port()}${queryGetPath(
      opened.native.queryReference.serverReferenceId,
      ["alpha"],
    )}`;
    // Valid arguments under a key no admitted producer derives from them: the host's fault (BUGS
    // #1615), with no authoring repair.
    for (const key of ['other["alpha"]', 'tasks-admin["beta"]']) {
      const unmatched = await fetch(endpoint, { headers: { [DIRECT_QUERY_KEY_HEADER]: key } });
      expect(unmatched.status).not.toBe(200);
      expect(await unmatched.json()).toEqual({
        ok: false,
        code: "KST_QUERY_HOST_AUTHORITY_FAILED",
        fault: "system",
        message: "managed query key matches no admitted producer",
        repair: { id: "report-system-fault", params: { reason: "query-producer-missing" } },
      });
    }

    const selectedKey = 'tasks-admin["alpha"]';
    const response = await fetch(endpoint, {
      headers: { [DIRECT_QUERY_KEY_HEADER]: selectedKey },
    });
    const body = (await response.json()) as { value: unknown; karstQuery: unknown };
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body.value).toBe("alpha");
    const encoded = encodeTransportTuple(["alpha"]);
    const metadata = validateQueryResponseMetadataV3(body.karstQuery, {
      queryKey: selectedKey,
      sourceServerReferenceId: opened.native.queryReference.serverReferenceId,
      encodedArguments: encoded.ok ? encoded.encoded : "",
      payload: body.value,
    });
    expect(metadata).toBeDefined();
    const handle = response.headers.get(QUERY_REFRESH_BINDING_HEADER);
    const producer = querySnapshotProducerForHost(opened.host, opened.releaseImageId);
    expect(producer?.lookup(handle ?? "")?.identity.query.versionId).toBe(
      queryVersionId(TASKS_ADMIN_QUERY_VERSION),
    );
    expect(metadata?.binding).toBe(handle);
  });

  it("fails GET query refresh closed when coordinator attempt authority is omitted", async () => {
    const opened = await listenQueryGetHost({
      version: "native-solid-get-no-attempt",
      runtime: encodingFailureRuntime().runtime,
    });
    expect(querySnapshotProducerForHost(opened.host, opened.releaseImageId)).toBeDefined();
    const runtime = queryHostRuntime(
      opened.host,
      opened.native.artifact.tenantId,
      "fixture",
      false,
    );
    opened.deferred.bind(
      createOperationInvocationService({
        serving: opened.host.operationServingAuthority(),
        runtime,
      }),
    );
    const response = await fetch(
      `http://127.0.0.1:${opened.host.port()}${queryGetPath(opened.native.queryReference.serverReferenceId)}`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${HOST_TOKEN}` },
      },
    );
    const body = JSON.parse(await response.text()) as {
      readonly code?: string;
      readonly repair?: { readonly params?: { readonly phase?: string } };
    };
    expect(response.status).not.toBe(200);
    expect(body).toMatchObject({
      code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
      repair: { params: { phase: "pre-accept" } },
    });
    expect(response.headers.get(QUERY_REFRESH_BINDING_HEADER)).toBeNull();
  });

  it("fails refresh GET closed when the snapshot producer is absent", async () => {
    const recorded = encodingFailureRuntime();
    const opened = await listenQueryGetHost({
      version: "native-solid-get-no-producer",
      runtime: recorded.runtime,
      installProducer: false,
    });
    expect(querySnapshotProducerForHost(opened.host, opened.releaseImageId)).toBeUndefined();
    const response = await fetch(
      `http://127.0.0.1:${opened.host.port()}${queryGetPath(opened.native.queryReference.serverReferenceId)}`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${HOST_TOKEN}` },
      },
    );
    const body = JSON.parse(await response.text()) as {
      readonly code?: string;
      readonly repair?: { readonly params?: { readonly reason?: string } };
    };
    expect(response.status).not.toBe(200);
    expect(recorded.invokes).toHaveLength(0);
    expect(body).toMatchObject({
      code: "KST_QUERY_HOST_AUTHORITY_FAILED",
      repair: { params: { reason: "query-snapshot-unavailable" } },
    });
    expect(response.headers.get(QUERY_REFRESH_BINDING_HEADER)).toBeNull();
  });

  describe("binding scan merge", () => {
    const TASKS: QueryReadDependency = Object.freeze({ kind: "tables", tables: new Set(["task"]) });
    const head = changeCursor(CURSOR_STREAM_ID, "1");
    const floor = changeFloor(CURSOR_STREAM_ID, "0");
    const row = (table: string): ChangeFact => Object.freeze({ kind: "row", table });
    /** One incremental read whose groups follow `after`, one group per fact list. */
    const incremental = (
      after: number,
      ...groups: readonly (readonly ChangeFact[])[]
    ): ChangeRead =>
      Object.freeze({
        type: "incremental",
        head: changeCursor(CURSOR_STREAM_ID, String(after + groups.length)),
        floor,
        groups: groups.map((facts, index) =>
          Object.freeze({
            cursor: changeCursor(CURSOR_STREAM_ID, String(after + index + 1)),
            facts,
          }),
        ),
      });
    const minted = (dependency: QueryReadDependency = TASKS) => {
      const registry = createQueryRefreshBindingRegistry();
      const binding = registry.mint(identity(), head, dependency);
      return { registry, handle: binding.handle };
    };

    it("keeps a relevant group across unrelated groups before or after it", () => {
      const { registry, handle } = minted();
      expect(
        registry.applyScan(handle, incremental(1, [row("note")], [row("task")], [row("note")])),
      ).toMatchObject({
        outcome: "refresh",
        record: { dirtyHead: { position: "3" }, scanned: { position: "4" } },
      });
      // Later unrelated-only scans neither clear nor hide the pending dirtiness.
      expect(registry.applyScan(handle, incremental(4, [row("note")]))).toMatchObject({
        outcome: "refresh",
        record: { dirtyHead: { position: "3" }, scanned: { position: "5" } },
      });
      const other = minted();
      expect(
        other.registry.applyScan(other.handle, incremental(1, [row("note")], [row("note")])),
      ).toMatchObject({ outcome: "current", record: { scanned: { position: "3" } } });
      expect(other.registry.lookup(other.handle)?.dirtyHead).toBeUndefined();
      expect(other.registry.applyScan(other.handle, incremental(3, [row("task")]))).toMatchObject({
        outcome: "refresh",
        record: { dirtyHead: { position: "4" } },
      });
    });

    it("refreshes broadly for an unknown dependency or a change of unknown scope", () => {
      const unknown = minted(Object.freeze({ kind: "unknown" }));
      expect(
        unknown.registry.applyScan(unknown.handle, incremental(1, [row("note")])),
      ).toMatchObject({ outcome: "refresh", record: { dirtyHead: { position: "2" } } });
      const empty = minted(Object.freeze({ kind: "tables", tables: new Set<string>() }));
      expect(empty.registry.applyScan(empty.handle, incremental(1, [row("task")]))).toMatchObject({
        outcome: "current",
      });
      expect(
        empty.registry.applyScan(
          empty.handle,
          incremental(2, [Object.freeze({ kind: "scope-unknown" })]),
        ),
      ).toMatchObject({ outcome: "refresh", record: { dirtyHead: { position: "3" } } });
    });

    it("never advances the scan position on a full snapshot and always refreshes", () => {
      const { registry, handle } = minted();
      expect(
        registry.applyScan(
          handle,
          Object.freeze({
            type: "full-snapshot",
            reason: "below-floor",
            head: changeCursor(CURSOR_STREAM_ID, "3"),
            floor,
          }),
        ),
      ).toMatchObject({
        outcome: "refresh",
        record: { scanned: head, dirtyHead: { position: "3" } },
      });
      const mismatch = minted();
      const replaced = mismatch.registry.applyScan(
        mismatch.handle,
        Object.freeze({
          type: "full-snapshot",
          reason: "stream-mismatch",
          head: changeCursor("other-stream", "4"),
          floor: changeFloor("other-stream", "0"),
        }),
      );
      expect(replaced).toMatchObject({ outcome: "refresh", record: { scanned: head } });
      expect(replaced?.record.dirtyHead).toBeUndefined();
    });

    it("merges overlapping scans monotonically in either completion order", () => {
      const { registry, handle } = minted();
      // Two scans started at the same position; the longer one lands first.
      const longer = incremental(1, [row("note")], [row("task")], [row("note")]);
      const shorter = incremental(1, [row("note")]);
      registry.applyScan(handle, longer);
      expect(registry.applyScan(handle, shorter)).toMatchObject({
        outcome: "refresh",
        record: { dirtyHead: { position: "3" }, scanned: { position: "4" } },
      });
    });

    it("retains a shape fence after the position passes it and writes nothing once disposed", () => {
      const { registry, handle } = minted();
      expect(
        registry.applyScan(
          handle,
          incremental(1, [row("task")], [Object.freeze({ kind: "shape", scope: "project" })]),
        ),
      ).toMatchObject({
        outcome: "fenced",
        record: { fenced: true, dirtyHead: { position: "2" } },
      });
      expect(registry.applyScan(handle, incremental(3))).toMatchObject({
        outcome: "fenced",
        record: { fenced: true },
      });
      registry.dispose(handle);
      expect(registry.applyScan(handle, incremental(3, [row("task")]))).toBeUndefined();
      expect(registry.lookup(handle)).toBeUndefined();
    });
  });

  it("refuses a non-empty write set on the query snapshot path", () => {
    expect(() => assertQuerySnapshotHasNoWrites([])).not.toThrow();
    try {
      assertQuerySnapshotHasNoWrites([{}]);
      throw new Error("expected query snapshot writes to be refused");
    } catch (error) {
      expect(isHandlerReject(error)).toBe(true);
      expect(error).toMatchObject({
        name: "HandlerReject",
        code: "KST_QUERY_HOST_AUTHORITY_FAILED",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { reason: "query-snapshot-write" },
        },
      });
    }
  });

  it("refuses queryRefresh unless the request transport is query", async () => {
    const recorded = encodingFailureRuntime();
    const opened = await listenQueryGetHost({
      version: "native-solid-query-refresh-transport",
      runtime: recorded.runtime,
    });
    const pinned = opened.host.operationServingAuthority().pin();
    try {
      const response = await opened.deferred.service.invoke(
        {
          serverReferenceId: opened.native.queryReference.serverReferenceId,
          transport: "operation",
          args: ["queried"],
        },
        pinned,
        {
          versionId: queryVersionId(opened.native.queryVersion),
          pins: HOST_PINS,
        },
      );
      expect(response).toMatchObject({
        ok: false,
        code: "KST_SERVER_OPERATION_INPUT_REFUSED",
        repair: { params: { reason: "transport-mismatch" } },
      });
      expect(recorded.invokes).toHaveLength(0);
    } finally {
      pinned.release();
    }
  });

  it(
    "live production GET initializes the project-changes head on first use",
    {
      timeout: QUERY_SELECT_LIVE_TEST_TIMEOUT_MS,
    },
    async () => {
      const live = await liveFixture(false);
      const catalogBefore = await physicalCatalog(live.database);
      expect(await journalCounts(live.database)).toEqual({ heads: 0, facts: 0 });
      const opened = await listenQueryGetHost({
        version: "native-solid-live-get-journal",
        queryImpl: "select",
        port: live.port,
        anonymousPerimeter: true,
        tenantId: "native-solid-live-get",
        runtimeFor: (host) => queryHostRuntime(host, "native-solid-live-get", "host-anonymous"),
      });
      const session = opened.host.anonymousSessionIncarnation();
      expect(session).toEqual(
        expect.objectContaining({
          sessionId: expect.stringMatching(/^anonymous-session:/),
          incarnation: 1,
        }),
      );
      const serving = opened.host.operationServingAuthority();
      const servingSnapshot = serving.querySnapshotFor?.(opened.releaseImageId);
      expect("runner" in (servingSnapshot ?? {})).toBe(false);
      expect("attempt" in (servingSnapshot ?? {})).toBe(false);
      expect("transactQuerySnapshotAttempt" in (servingSnapshot ?? {})).toBe(false);
      expect("snapshotAuthorized" in (servingSnapshot?.producer ?? {})).toBe(false);
      expect(Object.getOwnPropertySymbols(servingSnapshot?.producer ?? {})).toEqual([]);

      const runner = createQuerySnapshotRunner(live.port, live.binding.snapshotBinder);
      await expect(
        runner.snapshot((snapshot) => snapshot.journal.readChangeJournalHead(JOURNAL_ID)),
      ).rejects.toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: { params: { reason: "change-journal-uninitialized" } },
      });
      await expect(
        createQuerySnapshotProducer(runner, live.binding).produce({
          callableId: TASK_QUERY,
          identity: identity(),
          packet: await authorizedPacket(live.binding, selectTaskPacket()),
        }),
      ).rejects.toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: { params: { reason: "change-journal-uninitialized" } },
      });

      const pinned = serving.pin();
      let failed;
      try {
        failed = await opened.deferred.service.invoke(
          {
            serverReferenceId: opened.native.queryReference.serverReferenceId,
            transport: "query",
            args: ["alpha"],
          },
          pinned,
          {
            versionId: queryVersionId(opened.native.queryVersion),
            pins: HOST_PINS,
          },
        );
      } finally {
        pinned.release();
      }
      expect(failed).toMatchObject({
        ok: false,
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: { params: { reason: "change-journal-uninitialized" } },
      });
      expect(failed).not.toMatchObject({
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
      });
      expect(await journalCounts(live.database)).toEqual({ heads: 0, facts: 0 });
      expect(await physicalCatalog(live.database)).toEqual(catalogBefore);

      const producer = querySnapshotProducerForHost(opened.host, opened.releaseImageId);
      expect(producer).toBeDefined();

      const response = await fetch(
        `http://127.0.0.1:${opened.host.port()}${queryGetPath(
          opened.native.queryReference.serverReferenceId,
          ["alpha"],
        )}`,
        { method: "GET" },
      );
      const bodyText = await response.text();
      const handle = response.headers.get(QUERY_REFRESH_BINDING_HEADER);
      const encoded = encodeTransportTuple(["alpha"]);

      expect(response.status, bodyText).toBe(200);
      const paired = JSON.parse(bodyText) as { value: unknown; karstQuery: unknown };
      expect(paired.value).toEqual(TASK_ROW_IMAGE);
      expect(
        validateQueryResponseMetadataV3(paired.karstQuery, {
          queryKey: 'tasks["alpha"]',
          sourceServerReferenceId: opened.native.queryReference.serverReferenceId,
          encodedArguments: encoded.ok ? encoded.encoded : "",
          payload: paired.value,
        }),
      ).toMatchObject({ binding: handle, coverage: null });
      expect(handle).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(handle).not.toContain("echo.v1");
      expect(handle).not.toContain(CURSOR_STREAM_ID);
      expect(handle).not.toContain(opened.native.queryReference.serverReferenceId);
      expect(handle).not.toContain(opened.native.queryVersion);
      expect(opened.deferred.requests.at(-1)).toEqual({
        serverReferenceId: opened.native.queryReference.serverReferenceId,
        transport: "query",
        args: ["alpha"],
      });
      expect(encoded.ok).toBe(true);
      expect(producer?.lookup(handle ?? "")?.identity.query.encodedArguments).toBe(
        encoded.ok ? encoded.encoded : undefined,
      );
      expect(producer?.lookup(handle ?? "")?.handle).toBe(handle);
      expect(producer?.lookup(handle ?? "")?.identity.query.versionId).toBe(
        queryVersionId(opened.native.queryVersion),
      );
      expect(producer?.lookup(handle ?? "")?.identity.sessionId).toBe(session?.sessionId);
      expect(producer?.lookup(handle ?? "")?.identity.sessionIncarnation).toBe(
        session?.incarnation,
      );
      expect(producer?.lookup(handle ?? "")?.head).toEqual({
        streamId: CURSOR_STREAM_ID,
        position: "0",
      });
      expect(await journalCounts(live.database)).toEqual({ heads: 1, facts: 0 });
      expect(
        (
          await live.database.query(
            `select ${HEAD_COLUMNS.streamId!} as id,
              ${HEAD_COLUMNS.incarnation!} as incarnation,
              ${HEAD_COLUMNS.head!}::text as head,
              ${HEAD_COLUMNS.floor!}::text as floor
         from ${CHANGE_STREAM_HEADS_TEST_SQL.table}`,
          )
        ).rows,
      ).toEqual([
        {
          id: JOURNAL_ID,
          incarnation: CURSOR_STREAM_ID,
          head: "0",
          floor: "0",
        },
      ]);
      expect(await physicalCatalog(live.database)).toEqual(catalogBefore);
    },
  );

  it(
    "scans the serving GET binding on the project journal and ignores a foreign stream",
    {
      timeout: QUERY_SELECT_LIVE_TEST_TIMEOUT_MS,
    },
    async () => {
      const live = await liveFixture(false);
      const opened = await listenQueryGetHost({
        version: "native-solid-get-scan-journal",
        runtime: encodingFailureRuntime().runtime,
        port: live.port,
        anonymousPerimeter: true,
        tenantId: "native-solid-live-scan",
      });
      const recorded = recordingRuntime(
        queryHostRuntime(opened.host, opened.native.artifact.tenantId, "host-anonymous"),
      );
      opened.deferred.bind(
        createOperationInvocationService({
          serving: opened.host.operationServingAuthority(),
          runtime: recorded.runtime,
        }),
      );
      const response = await fetch(
        `http://127.0.0.1:${opened.host.port()}${queryGetPath(opened.native.queryReference.serverReferenceId)}`,
        {
          method: "GET",
          headers: { authorization: `Bearer ${HOST_TOKEN}` },
        },
      );
      const handle = response.headers.get(QUERY_REFRESH_BINDING_HEADER);
      expect(response.status).toBe(200);
      expect(handle).toMatch(/^[A-Za-z0-9_-]+$/);

      const servingProducer = opened.host
        .operationServingAuthority()
        .querySnapshotFor?.(opened.releaseImageId)?.producer;
      expect(servingProducer).toBe(
        querySnapshotProducerForHost(opened.host, opened.releaseImageId),
      );
      expect(servingProducer?.lookup(handle ?? "")?.head).toEqual({
        streamId: CURSOR_STREAM_ID,
        position: "0",
      });
      // The linked echo route admits no reads: a proven empty set, not unknown.
      expect(servingProducer?.lookup(handle ?? "")?.dependency).toEqual({
        kind: "tables",
        tables: new Set(),
      });

      const foreignJournalId = "foreign-changes";
      const foreignStreamId = "foreign-changes-incarnation-1";
      const physicalBinder = createPhysicalDatabaseBinder(live.binding.projection);
      await live.port.transaction(async (session) => {
        const physical = await physicalBinder.bind(session);
        await physical.initializeChangeJournal(foreignJournalId, foreignStreamId);
        await physical.appendChangeFacts(foreignJournalId, [{ kind: "row", table: "task" }]);
      });

      const foreignAttempt = servingProducer?.scanBinding as
        | ((handle: string, journalId?: string) => Promise<unknown>)
        | undefined;
      const foreignRead = await foreignAttempt?.(handle ?? "", foreignJournalId);
      expect(foreignRead).toMatchObject({ outcome: "current" });
      expect(JSON.stringify(foreignRead)).not.toContain(foreignStreamId);
      expect(servingProducer?.lookup(handle ?? "")?.dirtyHead).toBeUndefined();

      const appendProject = (fact: ChangeFact) =>
        live.port.transaction(async (session) => {
          const physical = await physicalBinder.bind(session);
          await physical.appendChangeFacts(JOURNAL_ID, [fact]);
        });
      await appendProject({ kind: "row", table: "task" });
      await expect(servingProducer?.scanBinding(handle ?? "")).resolves.toMatchObject({
        outcome: "current",
        record: { scanned: { streamId: CURSOR_STREAM_ID, position: "1" } },
      });
      await appendProject({ kind: "scope-unknown" });
      const projectRead = await servingProducer?.scanBinding(handle ?? "");
      expect(projectRead).toMatchObject({ outcome: "refresh" });
      expect(servingProducer?.lookup(handle ?? "")?.dirtyHead).toEqual({
        streamId: CURSOR_STREAM_ID,
        position: "2",
      });
      expect(JSON.stringify(projectRead)).not.toContain(foreignStreamId);
    },
  );
});
