import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { EffectEdge } from "@karst/nf-effects";
import { normalizeSource } from "@karst/nf-transform";
import { encodeToString, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import type { ReleaseImageId } from "@karst/atlas";
import { mintRowId, projectShape, renderKarstMetadataDdl } from "@karst/db/shape";
import {
  callableIdentityKey,
  createMemoryJournal,
  mintInvocationId,
  mintServerFunctionRef,
  type InvocationId,
  type JournalPort,
  type ServerCallableContract,
} from "@karst/server-operation/host";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { ServerOperationArtifactRow, VersionArtifact } from "../src/artifact.js";
import {
  admitPreviewArtifact,
  admitSelectedArtifactForServing,
  releaseImageIdOfArtifact,
} from "../src/index.js";
import {
  createApplicationTransactionRunner,
  type ApplicationTransaction,
} from "../src/application-transaction.js";
import { createApplicationDatabaseBindingCache } from "../src/application-database-binding.js";
import {
  createApplicationWriteStage,
  readTrustedApplicationWriteReject,
} from "../src/application-write-stage.js";
import {
  createPGliteDatabasePort,
  DatabasePortRefusal,
  type PGliteDatabaseSource,
} from "../src/database-port.js";
import type { AuthorizedModulePacket } from "../src/module-database.js";
import { moduleCapabilityCall } from "../src/host.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import { ModuleExecutor } from "../src/module-executor.js";
import {
  imageShapeSuperseded,
  readTrustedApplicationDatabaseError,
  type TrustedApplicationDatabaseError,
} from "../src/physical-database.js";
import {
  createServerOperationRuntime,
  operationCatalogFor,
  type RuntimeApplicationTransactionAuthority,
  type RuntimeInvocationHandle,
  type RuntimeServing,
} from "../src/server-operation-runtime.js";
import {
  interpretedRouteOf,
  interpretedRoutesOf,
  linkedServerOperationArtifact,
  protectedSchemaModule,
} from "./fixtures/nf.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";
import { PG_JOURNAL_SQL, SQLITE_JOURNAL_SQL } from "../src/invocation-journal-sql.js";
import { createShapeDatabaseTransactionBinding } from "../src/shape-database.js";
import { installBrowserSqlitePhysicalEngine } from "../src/sqlite-browser-database.js";
import { openTestEngineDatabase, type TestEngineSeam } from "./fixtures/test-engine.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";
import { hashCanonicalId } from "@karst/crypto";
import { openFreshPGlite } from "./fixtures/fresh-pglite.js";

const BUDGETS = {
  allocPerRequest: 100_000_000,
  residueDeadlineMs: 1_000,
} as const;

const SESSION = Object.freeze({
  sessionId: "session:host",
  incarnation: 7,
});

const HANDLE: RuntimeInvocationHandle = Object.freeze({
  owner: Object.freeze({ ownerId: "owner:host" }),
  occurrence: Object.freeze({
    occurrenceId: "occurrence:host",
    sequence: 3,
  }),
});

const OPERATION_PINS = Object.freeze({
  programId: "program:host",
  activationId: "activation:host",
});

function contract(
  callableId: string,
  version: string,
  result: ServerCallableContract["result"] = { kind: "string" },
): ServerCallableContract {
  return {
    callableId,
    version,
    args: { elements: [{ kind: "string" }] },
    result,
    meaning: callableId,
    effects: { direct: [], transitive: [] },
    authorization: {
      narrowing: ["activation", "anonymous-session", "callable-version", "program", "tenant"],
    },
    execution: {
      vehicle: "interpreted-rpc-shell",
      meteringPolicy: "tenant-default",
    },
  };
}

async function artifactWithOperation(
  source: string,
  functionName: string,
  callableContract: ServerCallableContract,
  declaration: "function" | "non-function" = "function",
  linkedRoute = true,
): Promise<VersionArtifact> {
  const module = await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
  const functionNode = module.children.find(
    (node) =>
      (node.kind === "FuncDecl" || node.kind === "InlineServerCallableDecl") &&
      node.atoms[0] === functionName,
  );
  if (functionNode === undefined) {
    throw new Error(`fixture has no function ${functionName}`);
  }
  const nonFunctionNode = module.children.find((node) => node.kind !== "FuncDecl");
  const declarationId =
    declaration === "function" ? functionNode.id : (nonFunctionNode?.id ?? "missing-declaration");
  const row: ServerOperationArtifactRow<ServerCallableContract> = {
    declarationId,
    callableId: callableContract.callableId,
    operationVersion: callableContract.version,
    contract: callableContract,
    projection: {
      kind: "server-function-ref",
      callableId: callableContract.callableId,
    },
    capabilityImports: [],
  };
  const routes = linkedRoute
    ? [
        {
          path: functionName,
          handler: {
            kind: "nf",
            partitionId: "nf",
            entryId: `nf:decl:${functionName}@${functionNode.id}`,
            id: `dark-binding:nf:decl:${functionName}@${functionNode.id}`,
          },
          params: [],
          projectionVersion: 1,
          envelope: { name: functionName, effects: [] },
        } as unknown as VersionArtifact["routes"][number],
      ]
    : [];
  return {
    v: module.id,
    tenantId: "tenant:host",
    emitterAbi: TEST_EMITTER_ABI,
    routes,
    residue: [],
    nfProto: new TextEncoder().encode(encodeToString(module)),
    serverOperations: [row],
    operationPins: OPERATION_PINS,
  };
}

const PINNED_VIEWS = new WeakMap<VersionArtifact, VersionArtifact>();

/** The pinned artifact as the host composes it: module routes, then the record's interpreted routes. */
function pinnedView(artifact: VersionArtifact): VersionArtifact {
  let view = PINNED_VIEWS.get(artifact);
  if (view === undefined) {
    const interpreted = interpretedRoutesOf(artifact);
    // Descriptors, not a spread: tests observe reads through accessor fields of the pinned artifact.
    view =
      interpreted.length === 0
        ? artifact
        : (Object.defineProperties(
            {},
            {
              ...Object.getOwnPropertyDescriptors(artifact),
              routes: { value: [...artifact.routes, ...interpreted], enumerable: true },
            },
          ) as VersionArtifact);
    PINNED_VIEWS.set(artifact, view);
  }
  return view;
}

function fakeServing(
  artifact: VersionArtifact,
  options: {
    readonly selected?: Awaited<ReturnType<typeof admitSelectedArtifactForServing>>;
    readonly invokeLinked?: NonNullable<RuntimeServing["invokeLinked"]>;
  } = {},
): RuntimeServing & {
  retire(version: string, releaseImageId: string): void;
  replace(
    next: VersionArtifact,
    selected: Awaited<ReturnType<typeof admitSelectedArtifactForServing>>,
  ): void;
} {
  let retire: ((version: string, releaseImageId: never) => void | Promise<void>) | undefined;
  let current = artifact;
  let currentSelected = options.selected;
  let currentReleaseImageId = options.selected?.releaseImageId ?? (artifact.v as never);
  return {
    pin: () => ({
      v: current.v,
      releaseImageId: currentReleaseImageId as never,
      artifact: pinnedView(current),
      ...(currentSelected === undefined ? {} : { selected: currentSelected }),
      release: vi.fn(),
    }),
    onRetire(cb) {
      retire = cb;
    },
    ...(options.invokeLinked === undefined ? {} : { invokeLinked: options.invokeLinked }),
    retire(version, releaseImageId) {
      void retire?.(version, releaseImageId as never);
    },
    replace(next, selected) {
      current = next;
      currentSelected = selected;
      currentReleaseImageId = selected.releaseImageId;
    },
  };
}

const invokeLinked: NonNullable<RuntimeServing["invokeLinked"]> = async ({ route, args }) => {
  const value =
    route.path === "app/linked.tsx/findTodo"
      ? { ok: false, reason: "not-found" }
      : route.path === "app/linked.tsx/wrongResult"
        ? Symbol("wrong-result")
        : args[0];
  return { value, meters: { fuelUsed: 0, allocUnits: 0 } };
};

async function selectedArtifact(
  artifact: VersionArtifact,
): Promise<Awaited<ReturnType<typeof admitSelectedArtifactForServing>>> {
  return admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: await releaseImageIdOfArtifact(artifact),
      artifactPins: OPERATION_PINS,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
    },
  });
}

const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;

async function admittedServing(
  artifact: VersionArtifact,
  linked: NonNullable<RuntimeServing["invokeLinked"]> = invokeLinked,
): Promise<ReturnType<typeof fakeServing>> {
  return fakeServing(artifact, {
    selected: await selectedArtifact(artifact),
    invokeLinked: linked,
  });
}

async function linkedArtifact(functionName: string, source?: string): Promise<VersionArtifact> {
  return linkedServerOperationArtifact({
    v: `runtime:${functionName}`,
    tenantId: "tenant:host",
    functionName,
    pins: OPERATION_PINS,
    ...(source === undefined ? {} : { source }),
  });
}

async function compiledDatabaseArtifact(): Promise<VersionArtifact> {
  const callable = {
    ...contract("insertTask", "compiled-insert-v1", { kind: "boolean" }),
    effects: { direct: ["writes Task (entity)"], transitive: [] },
  };
  const base = await artifactWithOperation(
    'export async function insertTask(title) { "use server"; return true; }',
    "insertTask",
    callable,
  );
  const entities = [
    {
      stmt: "entity" as const,
      name: "Task",
      fields: {
        title: { type: { kind: "string" as const } },
        done: { type: { kind: "boolean" as const }, default: false },
        due: {
          type: { kind: "date" as const },
          default: Date.parse("2026-03-04T05:06:07.123Z"),
        },
      },
    },
  ];
  const projection = projectShape(entities);
  return {
    ...base,
    routes: [
      {
        path: "insertTask",
        handler: {
          kind: "module",
          module: "app/main.js",
          export: "insertTask",
          id: "insertTask",
        },
        envelope: {
          name: "insertTask",
          effects: [{ kind: "writes", subject: "Task", tier: "entity" }],
        },
        capabilityImports: [{ local: "drizzle", path: ["db"] }],
      },
    ],
    entities,
    serverCollectionFacts: projection.collectionFacts,
    serverModules: {
      "__karst/db-schema.js": protectedSchemaModule(projection),
      "__karst/capabilities/db.js": `
import { createDatabase } from "../runtime.js";
export const drizzle = createDatabase(["db"]);
`,
      "app/main.js": `
import { drizzle } from "../__karst/capabilities/db.js";
import { Task } from "../__karst/db-schema.js";
export async function insertTask(title) {
  await drizzle.insert(Task).values({ title });
  return true;
}
`,
    },
    serverPackages: ["drizzle-orm"],
    serverPackageIdentity: "test-dependency-state",
    serverTableEntities: Object.freeze({ "public.task": "Task" }),
  };
}

function operationContract(artifact: VersionArtifact): ServerCallableContract {
  const row = artifact.serverOperations?.[0];
  if (row === undefined) throw new Error("linked operation fixture row missing");
  return row.contract as ServerCallableContract;
}

function memoryJournal(): JournalPort {
  return createMemoryJournal();
}

function applicationTransaction(
  executeAuthorized: (
    packet: AuthorizedModulePacket,
  ) => Promise<readonly unknown[]> = async () => [],
): ApplicationTransaction {
  return Object.freeze({
    project: Object.freeze({
      async selectById() {
        return undefined;
      },
      async selectByIdForUpdate() {
        return undefined;
      },
      async readable() {
        return false;
      },
      async insert() {
        return { affectedRows: 1, rows: Object.freeze([]) };
      },
      async update() {
        return { affectedRows: 1, rows: Object.freeze([]) };
      },
      async delete() {
        return { affectedRows: 1, rows: Object.freeze([]) };
      },
      executeAuthorized,
    }),
    request: Object.freeze({
      async append() {},
      async appendSuccess() {
        return Object.freeze({ kind: "pg-lsn" as const, value: "0000000000000001" });
      },
    }),
    invocation: Object.freeze({
      async transactAttempt() {
        return { ok: false as const, reason: "adapter-failure" as const };
      },
    }),
    storage: Object.freeze({
      async lookupObject() {
        return null;
      },
      async lookupRefs() {
        return [];
      },
      async executeWriteBatch() {
        return Object.freeze([]);
      },
    }),
  });
}

async function trustedApplicationDatabaseFailure(releaseImageId: ReleaseImageId): Promise<{
  readonly error: unknown;
  readonly details: TrustedApplicationDatabaseError;
}> {
  const binding = createApplicationDatabaseBindingCache().getOrCreate({
    releaseImageId,
    entities: [],
    serverTableEntities: undefined,
  });
  try {
    await binding.binder.bind(Object.freeze({}) as never);
  } catch (error) {
    const details = readTrustedApplicationDatabaseError(error);
    if (details === undefined) throw new Error("expected trusted physical database failure");
    return Object.freeze({ error, details });
  }
  throw new Error("expected physical database failure");
}

async function trustedApplicationWriteReject(releaseImageId: ReleaseImageId): Promise<unknown> {
  const physicalFailure = await trustedApplicationDatabaseFailure(releaseImageId);
  const binding = createApplicationDatabaseBindingCache().getOrCreate({
    releaseImageId,
    entities: [],
    serverTableEntities: undefined,
  });
  const stage = createApplicationWriteStage(
    Object.freeze({
      async transaction() {
        throw physicalFailure.error;
      },
    }) as never,
    binding,
  );
  try {
    await stage.write([], {
      requestId: "writer-brand",
      tenantId: "tenant:host",
      route: "[server-operation]",
      v: "runtime:echo",
      meters: { fuelUsed: 0, allocUnits: 0, wallMs: 0 },
      outcome: "ok",
      argsHash: "b".repeat(64),
    });
  } catch (error) {
    expect(readTrustedApplicationWriteReject(error)).toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          component: "physical-database",
          phase: "session-scope",
          reason: "session-refusal",
        },
      },
    });
    return error;
  }
  throw new Error("expected application writer rejection");
}

async function trustedMissingRowWriteReject(releaseImageId: ReleaseImageId): Promise<unknown> {
  const database = await openPostgresTestDatabase();
  await database.exec(renderKarstMetadataDdl());
  await database.exec(`create table public.task (
    id uuid primary key,
    title text not null
  )`);
  const port = database.port();
  const binding = createApplicationDatabaseBindingCache().getOrCreate({
    releaseImageId,
    entities: [
      {
        stmt: "entity",
        name: "Task",
        fields: { title: { type: { kind: "string" } } },
      },
    ],
    serverTableEntities: undefined,
  });
  const stage = createApplicationWriteStage(port, binding);
  const runner = createApplicationTransactionRunner(port, binding.binder);
  const token = stage.prepare(
    [
      {
        entity: "Task",
        op: "update",
        targetId: "00000000-0000-8000-8000-000000000025",
        values: { title: "missing" },
      },
    ],
    {
      requestId: "missing-row-writer",
      tenantId: "tenant:host",
      route: "[server-operation]",
      v: "runtime:echo",
      meters: { fuelUsed: 0, allocUnits: 0, wallMs: 0 },
      outcome: "ok",
      argsHash: "b".repeat(64),
    },
  );
  try {
    await runner.transaction((transaction) => stage.writeIn(transaction, token));
  } catch (error) {
    await database.close();
    expect(readTrustedApplicationWriteReject(error)).toMatchObject({
      code: "KST_WRITE_TARGET_STALE",
      fault: "user",
      repair: {
        id: "refresh-row-and-retry",
        params: {
          op: "update",
          entity: "Task",
          id: "00000000-0000-8000-8000-000000000025",
        },
      },
    });
    return error;
  }
  await database.close();
  throw new Error("expected missing-row application writer rejection");
}

function applicationAuthority(
  journal: JournalPort,
  options: {
    readonly transaction?: ApplicationTransaction;
    readonly databaseArtifact?: VersionArtifact;
    readonly onPrepare?: (ops: readonly unknown[], record: unknown) => void;
    readonly onWriteIn?: (transaction: ApplicationTransaction) => void | Promise<void>;
    readonly onAttempt?: (transaction: ApplicationTransaction) => void;
  } = {},
): RuntimeApplicationTransactionAuthority {
  const transaction = options.transaction ?? applicationTransaction();
  const binding =
    options.databaseArtifact === undefined
      ? undefined
      : createApplicationDatabaseBindingCache().getOrCreate({
          releaseImageId: options.databaseArtifact.v as ReleaseImageId,
          entities: options.databaseArtifact.entities ?? [],
          serverTableEntities: options.databaseArtifact.serverTableEntities,
        });
  const prepared = new WeakMap<
    object,
    { readonly ops: readonly unknown[]; readonly record: unknown }
  >();
  const runner: RuntimeApplicationTransactionAuthority["runner"] = Object.freeze({
    ...(binding?.binder.moduleAuthority === undefined
      ? {}
      : { moduleAuthority: binding.binder.moduleAuthority }),
    transaction: async (callback) => callback(transaction),
    transactInvocationAttempt: (invocationId, fence, work) => {
      options.onAttempt?.(transaction);
      return journal.transactAttempt(invocationId, fence, () => work(transaction));
    },
  });
  const writeStage: RuntimeApplicationTransactionAuthority["writeStage"] = Object.freeze({
    ...(binding === undefined
      ? {}
      : {
          async writeRowsIn() {
            return Object.freeze([]);
          },
        }),
    prepare(ops, record) {
      options.onPrepare?.(ops, record);
      const token = Object.freeze({});
      prepared.set(token, { ops, record });
      return token as never;
    },
    async writeIn(received, token) {
      if (received !== transaction || !prepared.has(token as object)) {
        throw new Error("wrong application transaction");
      }
      await options.onWriteIn?.(received);
      return Object.freeze({ kind: "pg-lsn" as const, value: "0000000000000001" });
    },
  });
  return Object.freeze({
    runner,
    writeStage,
    ...(binding === undefined ? {} : { projection: binding.projection }),
  });
}

function lifecycleWithoutAttempt(backing: JournalPort): {
  readonly journal: JournalPort;
  readonly transactAttempt: ReturnType<typeof vi.fn>;
} {
  const transactAttempt = vi.fn(async () => ({
    ok: false as const,
    reason: "adapter-failure" as const,
  }));
  const mutableJournal: JournalPort = {
    accept: (record) => backing.accept(record),
    openAttempt: (invocationId) => backing.openAttempt(invocationId),
    transactAttempt,
    rollbackAttempt: (invocationId, fence) => backing.rollbackAttempt(invocationId, fence),
    settle: (invocationId, outcome) => backing.settle(invocationId, outcome),
    get: (invocationId) => backing.get(invocationId),
    recover: (invocationId) => backing.recover(invocationId),
  };
  const journal = Object.freeze(mutableJournal);
  return {
    transactAttempt,
    journal,
  };
}

function idMinter(): () => InvocationId {
  let next = 0;
  return () => mintInvocationId(`inv:runtime:${++next}`);
}

function runtimeFor(
  artifact: VersionArtifact,
  journal: JournalPort = memoryJournal(),
  serving = fakeServing(artifact),
) {
  const effectiveServing: RuntimeServing =
    serving.applicationTransactionFor === undefined
      ? {
          ...serving,
          applicationTransactionFor: () => applicationAuthority(journal),
        }
      : serving;
  return {
    serving,
    journal,
    runtime: createServerOperationRuntime({
      tenantId: "tenant:host",
      serving: effectiveServing,
      sessionStore: {
        currentSession: async () => SESSION,
      },
      invocationStore: {
        currentHandle: async () => HANDLE,
      },
      journal,
      budgets: BUDGETS,
      mintInvocationId: idMinter(),
      nowSource: () => 1_234,
    }),
  };
}

describe("server-operation runtime — journal reads on a normal call", () => {
  function countingGets(backing: JournalPort): {
    readonly journal: JournalPort;
    readonly gets: () => number;
  } {
    let gets = 0;
    return {
      gets: () => gets,
      journal: Object.freeze({
        ...backing,
        get(invocationId: InvocationId) {
          gets += 1;
          return backing.get(invocationId);
        },
      }),
    };
  }

  async function moduleServing(
    journal: JournalPort,
    invokeModule: NonNullable<RuntimeServing["invokeModule"]>,
  ) {
    const artifact = await compiledDatabaseArtifact();
    const callable = operationContract(artifact);
    return {
      artifact,
      serving: {
        ...fakeServing(artifact),
        applicationTransactionFor: () =>
          applicationAuthority(journal, { databaseArtifact: artifact }),
        invokeModule,
      } satisfies RuntimeServing,
      body: {
        ref: mintServerFunctionRef({ callableId: callable.callableId, version: callable.version }),
        args: ["one"],
      },
    };
  }

  it.each([
    ["succeeded", "committed", async (): Promise<unknown> => true],
    [
      "failed",
      "rolled-back",
      async () => {
        throw new Error("handler failed");
      },
    ],
    [
      "rejected",
      "rolled-back",
      async () => {
        throw Object.assign(new Error("coded"), { code: "KST_WRITE_TARGET_STALE", fault: "user" });
      },
    ],
  ] as const)(
    "reads nothing for a server function that ends %s",
    async (kind, status, invokeModule) => {
      const backing = memoryJournal();
      const { journal, gets } = countingGets(backing);
      const { artifact, serving, body } = await moduleServing(journal, invokeModule);
      const { runtime } = runtimeFor(artifact, journal, serving);

      await runtime.invokeWithAmbientAuthority(body);

      expect(gets()).toBe(0);
      expect(await backing.get(mintInvocationId("inv:runtime:1"))).toMatchObject({
        phase: "settled",
        attempts: [{ fence: 1, status }],
        terminal: { kind },
      });
    },
  );

  it("rolls the attempt back and runs no module when insert preparation fails", async () => {
    const backing = memoryJournal();
    const { journal, gets } = countingGets(backing);
    const artifact = await compiledDatabaseArtifact();
    const invokeModule = vi.fn(async () => true);
    const broken: VersionArtifact = {
      ...artifact,
      routes: artifact.routes.map((route) => ({
        ...route,
        // Without a `db` import the module stage is not needed, so insert preparation is what fails.
        capabilityImports: [],
        envelope: {
          name: route.envelope.name,
          effects: [{ kind: "writes" as const, subject: "Task", tier: "envelope" as const }],
        },
      })),
      serverTableEntities: undefined,
    };
    const callable = operationContract(broken);
    const serving = {
      ...fakeServing(broken),
      applicationTransactionFor: () => applicationAuthority(journal),
      invokeModule,
    } satisfies RuntimeServing;
    const { runtime } = runtimeFor(broken, journal, serving);

    await expect(
      runtime.invokeWithAmbientAuthority({
        ref: mintServerFunctionRef({ callableId: callable.callableId, version: callable.version }),
        args: ["one"],
      }),
    ).resolves.toMatchObject({
      ok: false,
      fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" },
    });

    expect(invokeModule).not.toHaveBeenCalled();
    expect(gets()).toBe(0);
    expect(await backing.get(mintInvocationId("inv:runtime:1"))).toMatchObject({
      phase: "settled",
      attempts: [{ fence: 1, status: "rolled-back" }],
      terminal: { kind: "failed", fence: 1 },
    });
  });

  it("reads once for a correlated call, to verify the row its claim wrote", async () => {
    const backing = memoryJournal();
    const { journal, gets } = countingGets(backing);
    const { artifact, serving, body } = await moduleServing(journal, async () => true);
    const { runtime } = runtimeFor(artifact, journal, serving);

    await expect(
      runtime.invoke(body, {
        pinned: serving.pin(),
        handle: HANDLE,
        transport: "operation",
        session: SESSION,
        correlation: { revision: 1, token: "abcdefabcdefabcdefabcdefabcdefab" },
      }),
    ).resolves.toMatchObject({ ok: true, outcome: { kind: "succeeded" } });

    expect(gets()).toBe(1);
  });
});

describe("server-operation runtime — a page shown a partial component preview only reads", () => {
  const TOKEN = "abcdefabcdefabcdefabcdefabcdefab";
  async function fixture(effects?: readonly EffectEdge[]) {
    const compiled = await compiledDatabaseArtifact();
    const artifact: VersionArtifact =
      effects === undefined
        ? compiled
        : {
            ...compiled,
            routes: compiled.routes.map((route) => ({
              ...route,
              envelope: { ...route.envelope, effects },
            })),
          };
    const callable = operationContract(artifact);
    const journal = memoryJournal();
    const invokeModule = vi.fn(async () => true);
    const serving = {
      ...fakeServing(artifact),
      applicationTransactionFor: () =>
        applicationAuthority(journal, { databaseArtifact: artifact }),
      invokeModule,
    } satisfies RuntimeServing;
    const { runtime } = runtimeFor(artifact, journal, serving);
    const send = (partialPreview: boolean, token?: string) =>
      runtime.invoke(
        {
          ref: mintServerFunctionRef({
            callableId: callable.callableId,
            version: callable.version,
          }),
          args: ["one"],
        },
        {
          pinned: serving.pin(),
          handle: HANDLE,
          transport: "operation",
          session: SESSION,
          ...(token === undefined ? {} : { correlation: { revision: 1, token } }),
          ...(partialPreview ? { partialPreview: true } : {}),
        },
      );
    return { journal, invokeModule, send };
  }
  const REFUSED = {
    ok: false,
    handlerReject: {
      code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
      fault: "user",
      repair: { id: "retry-after", params: { reason: "preview-in-progress", use: "write" } },
    },
  };

  it.each([undefined, TOKEN])(
    "refuses a server function that writes before acceptance (correlation %s): it ran nothing and the journal holds nothing",
    async (token) => {
      const { journal, invokeModule, send } = await fixture();
      await expect(send(true, token)).resolves.toMatchObject(REFUSED);
      expect(invokeModule).not.toHaveBeenCalled();
      expect(await journal.get(mintInvocationId("inv:runtime:1"))).toBeUndefined();
      // After the preview, the same token runs once.
      await expect(send(false, token)).resolves.toMatchObject({ ok: true });
      expect(invokeModule).toHaveBeenCalledTimes(1);
    },
  );

  it("a retransmit of a call accepted before the preview joins it rather than refusing", async () => {
    const { invokeModule, send } = await fixture();
    await expect(send(false, TOKEN)).resolves.toMatchObject({
      ok: true,
      outcome: { kind: "succeeded" },
    });
    await expect(send(true, TOKEN)).resolves.toMatchObject({
      ok: true,
      outcome: { kind: "succeeded" },
    });
    expect(invokeModule).toHaveBeenCalledTimes(1);
  });

  it("runs a server function whose effects show it writes nothing but module state", async () => {
    const { invokeModule, send } = await fixture([
      { kind: "reads", subject: "Task", tier: "entity" },
      { kind: "writes", subject: "module:cache", tier: "exact" },
    ]);
    await expect(send(true)).resolves.toMatchObject({ ok: true, outcome: { kind: "succeeded" } });
    expect(invokeModule).toHaveBeenCalledTimes(1);
  });
});

describe("server-operation runtime — who asked, and a replay's recorded id", () => {
  async function fixture() {
    const artifact = await compiledDatabaseArtifact();
    const callable = operationContract(artifact);
    const memory = memoryJournal();
    const accepted: unknown[] = [];
    const journal: JournalPort = {
      ...memory,
      accept: (record) => {
        accepted.push(record);
        return memory.accept(record);
      },
    };
    const invokeModule = vi.fn(async () => true);
    const serving = {
      ...fakeServing(artifact),
      applicationTransactionFor: () =>
        applicationAuthority(journal, { databaseArtifact: artifact }),
      invokeModule,
    } satisfies RuntimeServing;
    const { runtime } = runtimeFor(artifact, journal, serving);
    const send = (extra: { requester?: "agent"; invocationId?: InvocationId }) =>
      runtime.invoke(
        {
          ref: mintServerFunctionRef({
            callableId: callable.callableId,
            version: callable.version,
          }),
          args: ["one"],
        },
        {
          pinned: serving.pin(),
          handle: HANDLE,
          transport: "operation",
          session: SESSION,
          ...extra,
        },
      );
    return { journal, accepted, send, runtime };
  }

  it("accepts the page's call as the agent's when it says so, and as the person's otherwise", async () => {
    const { accepted, send } = await fixture();
    await expect(send({ requester: "agent" })).resolves.toMatchObject({ ok: true });
    await expect(send({})).resolves.toMatchObject({ ok: true });
    expect(accepted).toMatchObject([{ requester: "agent" }, {}]);
    expect(accepted[1]).not.toHaveProperty("requester");
  });

  it("runs a replay's call under its recorded invocation id, and a second send joins it", async () => {
    const { journal, accepted, send } = await fixture();
    const recorded = mintInvocationId("inv:00000000-0000-4000-8000-000000000001");
    await expect(send({ invocationId: recorded })).resolves.toMatchObject({
      ok: true,
      outcome: { kind: "succeeded" },
    });
    expect(accepted).toMatchObject([{ invocationId: recorded }]);
    expect(await journal.get(recorded)).toMatchObject({ phase: "settled" });
    await expect(send({ invocationId: recorded })).resolves.toMatchObject({
      ok: true,
      outcome: { kind: "succeeded" },
    });
  });

  it("answers an invocation's terminal as its journal row holds it, kind and code", async () => {
    const { journal, send, runtime } = await fixture();
    const recorded = mintInvocationId("inv:00000000-0000-4000-8000-000000000002");
    await send({ invocationId: recorded });
    await expect(runtime.terminalOf(recorded)).resolves.toEqual({ kind: "succeeded" });
    // A kept-writes terminal reads as itself, not as a failure.
    const row = (await journal.get(recorded))!;
    const keptWrites = mintInvocationId("inv:00000000-0000-4000-8000-000000000003");
    journal.get = async (id) =>
      id === keptWrites
        ? ({
            ...row,
            terminal: { kind: "kept-writes", fence: 1, fault: { code: "KST_X" } },
          } as never)
        : undefined;
    await expect(runtime.terminalOf(keptWrites)).resolves.toEqual({
      kind: "kept-writes",
      code: "KST_X",
    });
    await expect(
      runtime.terminalOf(mintInvocationId("inv:00000000-0000-4000-8000-000000000004")),
    ).resolves.toBeUndefined();
  });
});

/**
 * A native query reads in one snapshot and writes nothing, so it has nothing for the journal to keep
 * from applying twice or losing: it runs its snapshot directly, as a program query does. Its
 * answers are the ones the journaled read gave, without a fence in a KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN's params.
 */
describe("server-operation runtime — a native query runs one snapshot and no journal call", () => {
  type SnapshotAttempt = NonNullable<
    ReturnType<
      NonNullable<Parameters<typeof createServerOperationRuntime>[0]["querySnapshotAttemptFor"]>
    >
  >["transactQuerySnapshotAttempt"];
  const HEAD = Object.freeze({ position: 1 }) as never;
  /** The snapshot a query runs in: it hands `work` its ops and answers the stream head. */
  const snapshotWith =
    (head: unknown): SnapshotAttempt =>
    async (work) =>
      ({ value: await work({ readHead: async () => undefined } as never), head }) as never;

  async function queryRun(
    invokeModule: NonNullable<RuntimeServing["invokeModule"]>,
    transactQuerySnapshotAttempt: SnapshotAttempt = snapshotWith(HEAD),
  ) {
    const backing = memoryJournal();
    // Every journal method, counted: a query calls none.
    const calls: string[] = [];
    const journal = Object.freeze(
      Object.fromEntries(
        Object.entries(backing).map(([name, method]) => [
          name,
          (...args: unknown[]) => {
            calls.push(name);
            return (method as (...input: unknown[]) => unknown)(...args);
          },
        ]),
      ),
    ) as unknown as JournalPort;
    const artifact = await compiledDatabaseArtifact();
    const callable = operationContract(artifact);
    const mint = vi.fn(() => ({ handle: "binding" }));
    const snapshots = vi.fn(transactQuerySnapshotAttempt);
    const serving: RuntimeServing = {
      ...fakeServing(artifact),
      applicationTransactionFor: () => applicationAuthority(journal),
      querySnapshotFor: () => ({ producer: { nextGeneration: () => 1, mint } }) as never,
      invokeModule,
    };
    const runtime = createServerOperationRuntime({
      tenantId: "tenant:host",
      serving,
      sessionStore: { currentSession: async () => SESSION },
      invocationStore: { currentHandle: async () => HANDLE },
      journal,
      budgets: BUDGETS,
      mintInvocationId: idMinter(),
      querySnapshotAttemptFor: () => ({
        transactQuerySnapshotAttempt: snapshots as SnapshotAttempt,
      }),
    });
    const result = await runtime.invoke(
      {
        ref: mintServerFunctionRef({ callableId: callable.callableId, version: callable.version }),
        args: ["one"],
      },
      {
        pinned: serving.pin(),
        handle: HANDLE,
        transport: "query",
        session: SESSION,
        queryRefresh: { versionId: "query-version" as never, pins: OPERATION_PINS },
      },
    );
    expect(calls).toEqual([]);
    expect(await backing.get(INVOCATION)).toBeUndefined();
    return { result, mint, snapshots, artifact, callable };
  }
  const INVOCATION = mintInvocationId("inv:runtime:1");

  it("answers its value with a binding minted at the snapshot's head", async () => {
    const { result, mint, snapshots, callable } = await queryRun(async () => true);

    expect(snapshots).toHaveBeenCalledOnce();
    expect(snapshots.mock.calls[0]?.[2]).toBe(callable.callableId);
    expect(mint).toHaveBeenCalledOnce();
    expect(mint.mock.calls[0]?.slice(1, 3)).toEqual([HEAD, callable.callableId]);
    expect(result).toEqual({
      ok: true,
      invocationId: INVOCATION,
      outcome: {
        kind: "succeeded",
        encodedResult: expect.any(String),
        result: true,
      },
      queryBindingHandle: "binding",
      querySnapshot: {
        binding: "binding",
        head: HEAD,
        encodedArguments: expect.any(String),
        coverage: null,
      },
    });
  });

  it("marks the invocation a query, whose Worker refusal of a write answers the user's KST_WRITE_IN_QUERY", async () => {
    const repair = {
      id: "move-write-out-of-query",
      params: { reason: "query-snapshot-write", query: "" },
    };
    const queries: (string | undefined)[] = [];
    const { result, mint, artifact } = await queryRun(async (input) => {
      queries.push(input.query);
      repair.params.query = input.query ?? "";
      throw Object.assign(new Error("KST_WRITE_IN_QUERY: query wrote"), {
        code: "KST_WRITE_IN_QUERY",
        fault: "user",
        repair,
      });
    });

    const route = artifact.routes.find((row) => row.handler.kind === "module");
    expect(route?.envelope.name).toEqual(expect.any(String));
    expect(queries).toEqual([route!.envelope.name]);
    expect(mint).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false,
      invocationId: INVOCATION,
      handlerReject: { code: "KST_WRITE_IN_QUERY", fault: "user", repair },
    });
  });

  it("answers an uncoded handler failure as KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN with no fence", async () => {
    const { result, mint } = await queryRun(async () => {
      throw new Error("handler failed");
    });

    expect(mint).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      invocationId: INVOCATION,
      fault: {
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        repair: { params: { invocationId: String(INVOCATION) } },
      },
    });
    const params = (result as { fault: { repair: { params: object } } }).fault.repair.params;
    expect(params).not.toHaveProperty("fence");
  });

  it.each([
    ["a result its contract refuses", async (): Promise<unknown> => "text", "string"],
    ["no value", async (): Promise<unknown> => undefined, "undefined"],
  ] as const)(
    "answers %s as the user rejection KST_SERVER_RESULT_NOT_TRANSPORTABLE",
    async (_case, invokeModule, type) => {
      const { result, mint } = await queryRun(invokeModule);

      expect(mint).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        ok: false,
        invocationId: INVOCATION,
        handlerReject: {
          code: "KST_SERVER_RESULT_NOT_TRANSPORTABLE",
          fault: "user",
          repair: {
            id: "return-plain-data",
            params: { operation: expect.any(String), path: "result", type },
          },
        },
      });
      expect(result).not.toHaveProperty("fault");
    },
  );

  it("answers a snapshot's coded refusal, as a preview's KST_SHAPE_CHANGED_DURING_WRITE after a save, with its code", async () => {
    const invokeModule = vi.fn(async () => true);
    const { result } = await queryRun(invokeModule, async () => {
      // The preview transaction's check found a newer activation before the read ran.
      throw imageShapeSuperseded();
    });

    expect(invokeModule).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      invocationId: INVOCATION,
      handlerReject: { code: "KST_SHAPE_CHANGED_DURING_WRITE", fault: "system" },
    });
    expect(result).not.toHaveProperty("fault");
  });

  it.each([
    [
      "an uncoded snapshot failure",
      (async () => {
        throw new Error("socket closed");
      }) as SnapshotAttempt,
    ],
    ["a snapshot with no stream head", snapshotWith(undefined)],
  ] as const)(
    "answers %s as KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN commit",
    async (_case, snapshot) => {
      const { result, mint } = await queryRun(async () => true, snapshot);

      expect(mint).not.toHaveBeenCalled();
      expect(result).toEqual({
        ok: false,
        invocationId: INVOCATION,
        fault: expect.objectContaining({
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          repair: {
            id: "report-system-fault",
            params: { phase: "commit", invocationId: "inv:runtime:1" },
          },
        }),
      });
    },
  );
});

/**
 * A real journal, runner and writer over each browser engine's database, whose chosen writes are
 * refused as SQLSTATE 53100, the only thing the Worker transports carry. The refused write is where
 * the browser reports it: SQLite's rollback journal writes at a transaction's first changed page, so
 * a statement, and PGlite's flush at COMMIT. `stopping` adds what a real Worker does next: no later
 * statement, boundary, frame or read answers, none of them coded, until the store reopens.
 */
describe.each([
  ["pglite", "browser-pglite"],
  ["sqlite", "browser-sqlite"],
] as const)("server-operation runtime — %s storage-quota refusal", (engine, component) => {
  beforeAll(installBrowserSqlitePhysicalEngine);

  const TOKEN = "fedcba9876543210fedcba9876543210";
  const REFUSED = {
    code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
    fault: "user",
    repair: { id: "free-browser-storage", params: { component } },
  };
  /** A user's rejection the rollback mark and settlement then have to record. */
  const AUTHORED_REJECT = { code: "KST_REQUEST_TRANSACTION_ABORTED", fault: "user" };
  const SQL = engine === "sqlite" ? SQLITE_JOURNAL_SQL : PG_JOURNAL_SQL;
  // The ordinals of the frames that reach COMMIT in one invocation. A retransmitted claim commits
  // nothing, because its row exists, and neither does the second `accept` of a correlated call.
  const CLAIM_OR_ACCEPT = 1;
  const OPEN = 2;
  const ATTEMPT = 3;
  const SETTLE = 4;

  function refusingStore() {
    // What the Worker transports carry. The port makes the vehicle failure of either.
    const quota = () => Object.assign(new Error("private OPFS quota detail"), { code: "53100" });
    const gone = () => new Error("browser worker is stopped");
    const REFUSE = Symbol("refuse-commit");
    let commits = 0;
    let refused: ReadonlySet<number> = new Set();
    let landing: number | undefined;
    let statement: string | undefined;
    let stopping = false;
    let stopped = false;
    let everyFrame = false;
    const refuseNow = () => {
      stopped = stopping;
      return quota();
    };
    const seam: TestEngineSeam = {
      beforeStatement(sql) {
        if (stopped) throw gone();
        if (statement === undefined || !sql.includes(statement)) return;
        statement = undefined;
        throw refuseNow();
      },
      async frame(open) {
        if (stopped) throw gone();
        let ordinal = 0;
        let value: Awaited<ReturnType<typeof open>>;
        try {
          value = await open(() => {
            ordinal = ++commits;
            if (stopped) throw gone();
            if (refused.has(ordinal) || everyFrame) throw REFUSE;
          });
        } catch (error) {
          if (error !== REFUSE && !everyFrame) throw error;
          throw refuseNow();
        }
        if (ordinal === landing) throw quota();
        return value;
      },
    };
    return {
      seam,
      /** Refuses these COMMITs, counted from one at this call, and reopens a stopped store. */
      refuse(...ordinals: readonly number[]) {
        commits = 0;
        refused = new Set(ordinals);
        landing = undefined;
        statement = undefined;
        stopping = false;
        stopped = false;
        everyFrame = false;
      },
      /** Refuses the next statement holding this text. */
      refuseStatement(text: string) {
        statement = text;
      },
      /** This COMMIT lands, and its frame reports the refusal anyway. */
      landThenReport(ordinal: number) {
        landing = ordinal;
      },
      /** The store stops at the next refusal. */
      stopAtRefusal() {
        stopping = true;
      },
      /** Fails each frame for quota even when it would only have read or rolled back. */
      refuseEveryFrame() {
        everyFrame = true;
      },
    };
  }

  async function fixture(
    options: {
      readonly invokeModule?: NonNullable<RuntimeServing["invokeModule"]>;
      readonly autocommit?: boolean;
    } = {},
  ) {
    const store = refusingStore();
    const database = await openTestEngineDatabase(engine, { hostTables: true, seam: store.seam });
    const base = await compiledDatabaseArtifact();
    const row = base.serverOperations![0]!;
    const baseContract = row.contract as ServerCallableContract;
    const artifact: VersionArtifact =
      options.autocommit === true
        ? {
            ...base,
            serverOperations: [
              {
                ...row,
                contract: {
                  ...baseContract,
                  execution: { ...baseContract.execution, commit: "autocommit" },
                },
              },
            ],
          }
        : base;
    const callable = operationContract(artifact);
    const journal = createInvocationJournalPg({
      database: database.hostPort,
      reportSystemFault() {},
    });
    const binding = createApplicationDatabaseBindingCache().getOrCreate({
      releaseImageId: artifact.v as ReleaseImageId,
      entities: artifact.entities ?? [],
      serverTableEntities: artifact.serverTableEntities,
    });
    if (engine === "pglite") await database.exec(renderKarstMetadataDdl());
    else
      await createShapeDatabaseTransactionBinding(
        database.hostPort,
        binding.projection,
      ).bootstrap();
    const invoke = vi.fn(options.invokeModule ?? (async () => true));
    const serving: RuntimeServing = {
      ...fakeServing(artifact),
      applicationTransactionFor: () => ({
        runner: createApplicationTransactionRunner(database.hostPort, binding.binder),
        writeStage: createApplicationWriteStage(database.hostPort, binding),
        projection: binding.projection,
      }),
      invokeModule: invoke,
    };
    let next = 0;
    const runtime = createServerOperationRuntime({
      tenantId: "tenant:host",
      serving,
      sessionStore: { currentSession: async () => SESSION },
      invocationStore: { currentHandle: async () => HANDLE },
      journal,
      budgets: BUDGETS,
      mintInvocationId: () => mintInvocationId(`inv:quota:${++next}`),
    });
    const body = {
      ref: mintServerFunctionRef({ callableId: callable.callableId, version: callable.version }),
      args: ["one"],
    };
    const authority = (token?: string) => ({
      pinned: serving.pin(),
      handle: HANDLE,
      transport: "operation" as const,
      session: SESSION,
      ...(token === undefined ? {} : { correlation: { revision: 1 as const, token } }),
    });
    const requestRecords = async (): Promise<number> => {
      const table = engine === "sqlite" ? "karst_request_records" : "karst.request_records";
      const counted = await database.query(`select count(*) as n from ${table}`);
      return Number(counted.rows[0]!["n"]);
    };
    return { database, journal, runtime, body, authority, invoke, requestRecords, store };
  }

  const id = (ordinal: number) => mintInvocationId(`inv:quota:${ordinal}`);
  const authoredReject = async () => {
    throw Object.assign(new Error("authored"), AUTHORED_REJECT);
  };

  it.each([
    ["COMMIT", CLAIM_OR_ACCEPT, undefined],
    ["insert", undefined, SQL.claimCorrelation],
  ])(
    "answers KST_BROWSER_STORAGE_QUOTA_EXCEEDED for a claim whose %s is refused, records nothing, and the same token later runs once",
    async (_, commit, statement) => {
      const { database, journal, runtime, body, authority, invoke, store } = await fixture();
      try {
        store.refuse(...(commit === undefined ? [] : [commit]));
        if (statement !== undefined) store.refuseStatement(statement);
        store.stopAtRefusal();
        const answer = await runtime.invoke(body, authority(TOKEN));
        expect(answer).toMatchObject({ ok: false, handlerReject: REFUSED });
        expect(answer).not.toHaveProperty("invocationId");
        expect(JSON.stringify(answer)).not.toContain("private OPFS");
        expect(invoke).not.toHaveBeenCalled();

        store.refuse();
        expect(await journal.get(id(1))).toBeUndefined();
        await expect(runtime.resolveCorrelation!(body, authority(TOKEN))).resolves.toMatchObject({
          correlationState: "unknown",
        });
        await expect(runtime.invoke(body, authority(TOKEN))).resolves.toMatchObject({
          ok: true,
          outcome: { kind: "succeeded", result: true },
        });
        expect(invoke).toHaveBeenCalledTimes(1);
      } finally {
        await database.close();
      }
    },
  );

  it.each([
    ["COMMIT", CLAIM_OR_ACCEPT, undefined],
    ["insert", undefined, SQL.insertAccepted],
  ])(
    "answers KST_BROWSER_STORAGE_QUOTA_EXCEEDED for an acceptance whose %s is refused, with no invocation id or record",
    async (_, commit, statement) => {
      const { database, journal, runtime, body, authority, invoke, store } = await fixture();
      try {
        store.refuse(...(commit === undefined ? [] : [commit]));
        if (statement !== undefined) store.refuseStatement(statement);
        store.stopAtRefusal();
        const answer = await runtime.invoke(body, authority());
        expect(answer).toMatchObject({ ok: false, handlerReject: REFUSED });
        expect(answer).not.toHaveProperty("invocationId");
        expect(invoke).not.toHaveBeenCalled();
        store.refuse();
        expect(await journal.get(id(1))).toBeUndefined();
      } finally {
        await database.close();
      }
    },
  );

  it("answers KST_BROWSER_STORAGE_QUOTA_EXCEEDED for a refused fence; the accepted record is what a retransmission runs", async () => {
    const { database, journal, runtime, body, authority, invoke, store } = await fixture();
    try {
      store.refuse(OPEN);
      await expect(runtime.invoke(body, authority(TOKEN))).resolves.toMatchObject({
        ok: false,
        invocationId: id(1),
        handlerReject: REFUSED,
      });
      expect(invoke).not.toHaveBeenCalled();
      expect(await journal.get(id(1))).toMatchObject({
        phase: "accepted",
        attempts: [],
        maxFence: 0,
      });

      store.refuse();
      await expect(runtime.invoke(body, authority(TOKEN))).resolves.toMatchObject({
        ok: true,
        invocationId: id(1),
        outcome: { kind: "succeeded", result: true },
      });
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      await database.close();
    }
  });

  it.each([
    ["the store then answers reads", false],
    ["the stopped store answers no read", true],
  ])(
    "answers KST_BROWSER_STORAGE_QUOTA_EXCEEDED for a refused attempt commit when %s: nothing landed and the prior commit stays",
    async (_, stops) => {
      const { database, journal, runtime, body, authority, invoke, requestRecords, store } =
        await fixture();
      try {
        await expect(runtime.invoke(body, authority())).resolves.toMatchObject({ ok: true });
        expect(await requestRecords()).toBe(1);

        store.refuse(ATTEMPT);
        if (stops) store.stopAtRefusal();
        await expect(runtime.invoke(body, authority())).resolves.toMatchObject({
          ok: false,
          invocationId: id(2),
          handlerReject: REFUSED,
        });
        expect(invoke).toHaveBeenCalledTimes(2);

        store.refuse();
        expect(await requestRecords()).toBe(1);
        // No terminal claims a rollback nobody wrote, and the open fence commits nothing later.
        const record = await journal.get(id(2));
        expect(record).toMatchObject({
          phase: "attempting",
          attempts: [{ fence: 1, status: "open" }],
        });
        expect(record).not.toHaveProperty("committedFence");
        expect(record).not.toHaveProperty("terminal");
        expect(await journal.get(id(1))).toMatchObject({
          phase: "settled",
          terminal: { kind: "succeeded" },
        });
      } finally {
        await database.close();
      }
    },
  );

  it.each([
    ["a transactional function", false],
    ["an immediate function", true],
  ])(
    "reads the committed result of %s when the commit landed and its frame still reports quota",
    async (_, autocommit) => {
      const { database, journal, runtime, body, authority, invoke, requestRecords, store } =
        await fixture({ autocommit });
      try {
        store.refuse();
        store.landThenReport(ATTEMPT);
        const answer = await runtime.invoke(body, authority());
        expect(answer).toMatchObject({
          ok: true,
          invocationId: id(1),
          outcome: { kind: "succeeded", result: true },
        });
        expect(answer).not.toHaveProperty("handlerReject");
        expect(invoke).toHaveBeenCalledTimes(1);
        expect(await requestRecords()).toBe(1);
        expect(await journal.get(id(1))).toMatchObject({
          phase: "settled",
          terminal: { kind: "succeeded" },
        });
      } finally {
        await database.close();
      }
    },
  );

  it("answers KST_BROWSER_STORAGE_QUOTA_EXCEEDED for a refused authored statement when the stopped store refuses everything after it", async () => {
    const { database, journal, runtime, body, authority, requestRecords, store } = await fixture();
    try {
      store.refuse();
      store.refuseStatement("request_records");
      store.stopAtRefusal();
      await expect(runtime.invoke(body, authority())).resolves.toMatchObject({
        ok: false,
        invocationId: id(1),
        handlerReject: REFUSED,
      });

      store.refuse();
      expect(await requestRecords()).toBe(0);
      const record = await journal.get(id(1));
      expect(record).toMatchObject({ phase: "attempting" });
      expect(record).not.toHaveProperty("terminal");
    } finally {
      await database.close();
    }
  });

  it("settles a refused statement durably when the store keeps answering, and replays it without running again", async () => {
    const { database, journal, runtime, body, authority, invoke, store } = await fixture();
    try {
      store.refuse();
      store.refuseStatement("request_records");
      await expect(runtime.invoke(body, authority(TOKEN))).resolves.toMatchObject({
        ok: false,
        invocationId: id(1),
        handlerReject: REFUSED,
      });
      expect(await journal.get(id(1))).toMatchObject({
        phase: "settled",
        attempts: [{ fence: 1, status: "rolled-back" }],
        terminal: { kind: "rejected", fence: 1, reject: REFUSED },
      });
      await expect(runtime.invoke(body, authority(TOKEN))).resolves.toMatchObject({
        handlerReject: REFUSED,
      });
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      await database.close();
    }
  });

  it("answers KST_BROWSER_STORAGE_QUOTA_EXCEEDED when the first refused write is the attempt's own commit mark", async () => {
    const { database, journal, runtime, body, authority, requestRecords, store } = await fixture();
    try {
      store.refuse();
      store.refuseStatement(`set "status" = 'committed'`);
      store.stopAtRefusal();
      await expect(runtime.invoke(body, authority())).resolves.toMatchObject({
        ok: false,
        invocationId: id(1),
        handlerReject: REFUSED,
      });
      store.refuse();
      expect(await requestRecords()).toBe(0);
      expect(await journal.get(id(1))).toMatchObject({ phase: "attempting" });
    } finally {
      await database.close();
    }
  });

  it("answers KST_BROWSER_STORAGE_QUOTA_EXCEEDED when the first refused write is a rejected attempt's rollback mark", async () => {
    const { database, journal, runtime, body, authority, store } = await fixture({
      invokeModule: authoredReject,
    });
    try {
      store.refuse();
      store.refuseStatement(`set "status" = 'rolled-back'`);
      store.stopAtRefusal();
      await expect(runtime.invoke(body, authority())).resolves.toMatchObject({
        ok: false,
        invocationId: id(1),
        handlerReject: REFUSED,
      });
      store.refuse();
      const record = await journal.get(id(1));
      expect(record).toMatchObject({ attempts: [{ fence: 1, status: "open" }] });
      expect(record).not.toHaveProperty("terminal");
    } finally {
      await database.close();
    }
  });

  it("answers KST_BROWSER_STORAGE_QUOTA_EXCEEDED when the first refused write is a rejected attempt's settlement", async () => {
    const { database, journal, runtime, body, authority, store } = await fixture({
      invokeModule: authoredReject,
    });
    try {
      store.refuse(SETTLE);
      store.stopAtRefusal();
      await expect(runtime.invoke(body, authority())).resolves.toMatchObject({
        ok: false,
        invocationId: id(1),
        handlerReject: REFUSED,
      });
      store.refuse();
      const record = await journal.get(id(1));
      expect(record).toMatchObject({ attempts: [{ fence: 1, status: "rolled-back" }] });
      expect(record).not.toHaveProperty("terminal");
    } finally {
      await database.close();
    }
  });

  it("never answers KST_BROWSER_STORAGE_QUOTA_EXCEEDED for a token it did not insert, whose first attempt committed", async () => {
    const { database, runtime, body, authority, invoke, store } = await fixture();
    try {
      await expect(runtime.invoke(body, authority(TOKEN))).resolves.toMatchObject({ ok: true });

      store.refuseEveryFrame();
      for (const answer of [
        await runtime.invoke(body, authority(TOKEN)),
        await runtime.resolveCorrelation!(body, authority(TOKEN)),
      ]) {
        expect(answer).toMatchObject({
          ok: false,
          fault: { code: "KST_SERVER_TRANSPORT_UNAVAILABLE" },
        });
        expect(answer).not.toHaveProperty("handlerReject");
      }

      store.refuse();
      // The claim commits nothing here, so this is the retransmission's duplicate `accept`.
      store.refuseStatement(SQL.selectAccepted);
      store.stopAtRefusal();
      const answer = await runtime.invoke(body, authority(TOKEN));
      expect(answer).toMatchObject({
        ok: false,
        fault: { code: "KST_SERVER_TRANSPORT_UNAVAILABLE" },
      });
      expect(answer).not.toHaveProperty("handlerReject");

      store.refuse();
      await expect(runtime.invoke(body, authority(TOKEN))).resolves.toMatchObject({
        ok: true,
        invocationId: id(1),
        outcome: { kind: "succeeded", result: true },
      });
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      await database.close();
    }
  });

  it("never reports a committed attempt as refused when only its settlement is", async () => {
    const { database, journal, runtime, body, authority, invoke, requestRecords, store } =
      await fixture();
    try {
      store.refuse(SETTLE);
      const answer = await runtime.invoke(body, authority(TOKEN));
      expect(answer).toMatchObject({
        ok: false,
        invocationId: id(1),
        fault: {
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          repair: { params: { phase: "settle" } },
        },
      });
      expect(answer).not.toHaveProperty("handlerReject");
      expect(await requestRecords()).toBe(1);
      expect(await journal.get(id(1))).toMatchObject({ phase: "committed", committedFence: 1 });

      store.refuse();
      await expect(runtime.invoke(body, authority(TOKEN))).resolves.toMatchObject({
        ok: true,
        invocationId: id(1),
        outcome: { kind: "succeeded", result: true },
      });
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(await requestRecords()).toBe(1);
    } finally {
      await database.close();
    }
  });

  it("answers KST_BROWSER_STORAGE_QUOTA_EXCEEDED for an immediate function's refused result; its retransmission reports the writes that may stand", async () => {
    const { database, journal, runtime, body, authority, invoke, store } = await fixture({
      autocommit: true,
    });
    try {
      // Its authored code begins no transaction here, so the result write is the next COMMIT, and
      // the stopped store then refuses the settlement uncoded.
      store.refuse(ATTEMPT);
      store.stopAtRefusal();
      await expect(runtime.invoke(body, authority(TOKEN))).resolves.toMatchObject({
        ok: false,
        invocationId: id(1),
        handlerReject: REFUSED,
      });

      store.refuse();
      const record = await journal.get(id(1));
      expect(record).toMatchObject({
        phase: "attempting",
        attempts: [{ fence: 1, status: "open" }],
      });
      expect(record).not.toHaveProperty("terminal");
      await expect(runtime.invoke(body, authority(TOKEN))).resolves.toMatchObject({
        ok: false,
        invocationId: id(1),
        fault: { code: "KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN" },
      });
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      await database.close();
    }
  });
});

describe("server-operation runtime — immediate server functions", () => {
  async function immediateArtifact(): Promise<VersionArtifact> {
    const artifact = await compiledDatabaseArtifact();
    const row = artifact.serverOperations![0]!;
    const contract = row.contract as ServerCallableContract;
    return {
      ...artifact,
      serverOperations: [
        {
          ...row,
          contract: { ...contract, execution: { ...contract.execution, commit: "autocommit" } },
        },
      ],
    };
  }

  /** One image's serving, a fresh runtime per `build()` as a successor host has. */
  async function fixture(
    invokeModule: NonNullable<RuntimeServing["invokeModule"]>,
    options: { readonly onWriteIn?: () => void; readonly preview?: true } = {},
  ) {
    const artifact = await immediateArtifact();
    const callable = operationContract(artifact);
    const journal = memoryJournal();
    const onPrepare = vi.fn();
    const begin = vi.fn();
    const invoke = vi.fn(invokeModule);
    const serving: RuntimeServing = {
      ...fakeServing(artifact),
      applicationTransactionFor: () => {
        const authority = applicationAuthority(journal, {
          databaseArtifact: artifact,
          onPrepare,
          ...(options.onWriteIn === undefined ? {} : { onWriteIn: options.onWriteIn }),
        });
        return options.preview === undefined
          ? authority
          : {
              ...authority,
              runner: {
                ...authority.runner,
                transaction: (callback) => {
                  begin();
                  return authority.runner.transaction(callback);
                },
              },
              preview: true,
            };
      },
      invokeModule: invoke,
    };
    const mintId = idMinter();
    const build = () =>
      createServerOperationRuntime({
        tenantId: "tenant:host",
        serving,
        sessionStore: { currentSession: async () => SESSION },
        invocationStore: { currentHandle: async () => HANDLE },
        journal,
        budgets: BUDGETS,
        mintInvocationId: mintId,
      });
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });
    const token = "0123456789abcdef0123456789abcdef";
    const send = (runtime: ReturnType<typeof build>) =>
      runtime.invoke(
        { ref, args: ["one"] },
        {
          pinned: serving.pin(),
          handle: HANDLE,
          transport: "operation",
          correlation: { revision: 1, token },
        },
      );
    return { journal, invoke, onPrepare, begin, build, send };
  }

  const ID = mintInvocationId("inv:runtime:1");

  it("runs outside the attempt and writes its record and result in one transaction", async () => {
    const { journal, invoke, onPrepare, build, send } = await fixture(async (input) => {
      expect(input.immediate).toBe(true);
      expect(await journal.get(ID)).toMatchObject({ phase: "attempting", maxFence: 1 });
      return true;
    });
    await expect(send(build())).resolves.toMatchObject({
      ok: true,
      outcome: { kind: "succeeded", result: true },
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(onPrepare).toHaveBeenCalledTimes(1);
    expect(await journal.get(ID)).toMatchObject({ phase: "settled", committedFence: 1 });
  });

  it("keeps writes after a throw and a retransmission joins it without running again", async () => {
    const { journal, invoke, build, send } = await fixture(async () => {
      throw new Error("after two creates");
    });
    const first = await send(build());
    expect(first).toMatchObject({
      ok: false,
      invocationId: ID,
      fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" },
    });
    expect(await journal.get(ID)).toMatchObject({
      phase: "settled",
      terminal: {
        kind: "kept-writes",
        fence: 1,
        fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" },
      },
    });
    expect(((await journal.get(ID)) as { committedFence?: number }).committedFence).toBeUndefined();
    await expect(send(build())).resolves.toMatchObject({
      ok: false,
      invocationId: ID,
      fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" },
    });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("keeps a typed reject's payload", async () => {
    const repair = {
      id: "refresh-row-and-retry",
      params: { op: "update", entity: "Task", id: "00000000-0000-8000-8000-000000000025" },
    };
    const { journal, build, send } = await fixture(async () => {
      throw Object.assign(new Error("coded"), {
        code: "KST_WRITE_TARGET_STALE",
        fault: "user",
        repair,
      });
    });
    await expect(send(build())).resolves.toMatchObject({
      ok: false,
      invocationId: ID,
      handlerReject: { code: "KST_WRITE_TARGET_STALE", fault: "user", repair },
    });
    expect(await journal.get(ID)).toMatchObject({
      terminal: {
        kind: "kept-writes",
        fence: 1,
        reject: { code: "KST_WRITE_TARGET_STALE", repair },
      },
    });
    await expect(send(build())).resolves.toMatchObject({
      handlerReject: { code: "KST_WRITE_TARGET_STALE", repair },
    });
  });

  it("under a server preview refuses its first data use KST_PREVIEW_BLOCKS_DATA_ACCESS before its transaction begins, and settles rejected: it wrote nothing", async () => {
    const { journal, invoke, begin, build, send } = await fixture(
      async (input) => {
        await input.databaseQuery!({
          sql: "select title from task",
          params: [],
          method: "execute",
          reach: { reads: ["public.task"], writes: [] },
          operation: { kind: "select", metadataKind: "select" },
        } as unknown as AuthorizedModulePacket);
        return true;
      },
      { preview: true },
    );
    const refused = {
      code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
      fault: "user",
      repair: { id: "retry-after", params: { reason: "preview-in-progress", use: "transaction" } },
    };
    await expect(send(build())).resolves.toMatchObject({
      ok: false,
      invocationId: ID,
      handlerReject: refused,
    });
    expect(begin).not.toHaveBeenCalled();
    expect(await journal.get(ID)).toMatchObject({
      phase: "settled",
      attempts: [{ fence: 1, status: "rolled-back" }],
      terminal: { kind: "rejected", fence: 1, reject: { code: "KST_PREVIEW_BLOCKS_DATA_ACCESS" } },
    });
    await expect(send(build())).resolves.toMatchObject({ handlerReject: refused });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("under a server preview runs when it uses no data", async () => {
    const { journal, begin, build, send } = await fixture(async () => true, { preview: true });
    await expect(send(build())).resolves.toMatchObject({
      ok: true,
      outcome: { kind: "succeeded", result: true },
    });
    expect(begin).not.toHaveBeenCalled();
    expect(await journal.get(ID)).toMatchObject({ phase: "settled", committedFence: 1 });
  });

  it("keeps writes when its result write fails", async () => {
    const { journal, invoke, build, send } = await fixture(async () => true, {
      onWriteIn() {
        throw new Error("record write failed");
      },
    });
    await expect(send(build())).resolves.toMatchObject({
      ok: false,
      invocationId: ID,
      fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" },
    });
    expect(await journal.get(ID)).toMatchObject({
      phase: "settled",
      terminal: { kind: "kept-writes", fence: 1 },
    });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("keeps writes when its contract refuses its result", async () => {
    const { journal, build, send } = await fixture(async () => "not a boolean");
    await expect(send(build())).resolves.toMatchObject({
      ok: false,
      invocationId: ID,
      handlerReject: {
        code: "KST_SERVER_RESULT_NOT_TRANSPORTABLE",
        fault: "user",
        repair: { params: { path: "result", type: "string", expected: "boolean" } },
      },
    });
    expect(await journal.get(ID)).toMatchObject({
      phase: "settled",
      terminal: { kind: "kept-writes", fence: 1 },
    });
  });

  it("joins a run in progress on this runtime and never runs it twice", async () => {
    let release!: (value: boolean) => void;
    const { invoke, build, send } = await fixture(
      () => new Promise<boolean>((resolve) => (release = resolve)),
    );
    const runtime = build();
    const first = send(runtime);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    const second = send(runtime);
    release(true);
    await expect(first).resolves.toMatchObject({ ok: true, outcome: { kind: "succeeded" } });
    await expect(second).resolves.toMatchObject({ ok: true, outcome: { kind: "succeeded" } });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("a join on a successor settles outcome-unknown and the predecessor changes nothing", async () => {
    let release!: (value: boolean) => void;
    const { journal, invoke, build, send } = await fixture(
      () => new Promise<boolean>((resolve) => (release = resolve)),
    );
    const predecessor = send(build());
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));

    const fault = {
      code: "KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN",
      repair: { id: "check-kept-writes" },
    };
    await expect(send(build())).resolves.toMatchObject({ ok: false, invocationId: ID, fault });
    const settled = await journal.get(ID);
    expect(settled).toMatchObject({
      phase: "settled",
      terminal: { kind: "outcome-unknown", fence: 1 },
    });

    release(true);
    await expect(predecessor).resolves.toMatchObject({ ok: false, invocationId: ID, fault });
    expect(await journal.get(ID)).toEqual(settled);
    await expect(send(build())).resolves.toMatchObject({ ok: false, invocationId: ID, fault });
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe("server-operation runtime — a server function that only reads, under a server preview", () => {
  /** The compiled database function with a read-only envelope, in `commit` mode. */
  async function readOnlyArtifact(
    commit: "transaction" | "autocommit",
    effectsAnalysis?: false,
  ): Promise<VersionArtifact> {
    const artifact = await compiledDatabaseArtifact();
    const row = artifact.serverOperations![0]!;
    const contract = row.contract as ServerCallableContract;
    return {
      ...artifact,
      ...(effectsAnalysis === undefined ? {} : { effectsAnalysis }),
      routes: artifact.routes.map((route) => ({
        ...route,
        envelope: {
          ...route.envelope,
          effects: [{ kind: "reads" as const, subject: "Task", tier: "entity" as const }],
        },
      })),
      serverOperations: [
        {
          ...row,
          contract: {
            ...contract,
            effects: { direct: ["reads Task (entity)"], transitive: [] },
            ...(commit === "autocommit"
              ? { execution: { ...contract.execution, commit: "autocommit" } }
              : {}),
          },
        },
      ],
    };
  }

  const SELECT = {
    sql: "select title from task",
    params: [],
    method: "execute",
    reach: { reads: ["public.task"], writes: [] },
    operation: { kind: "select", metadataKind: "select" },
  } as unknown as AuthorizedModulePacket;

  /**
   * One preview image's serving. `snapshot` stands in for the preview transaction: by default it
   * runs the body with a select that answers one row.
   */
  async function fixture(
    commit: "transaction" | "autocommit",
    invokeModule: NonNullable<RuntimeServing["invokeModule"]>,
    options: {
      readonly snapshot?: (work: () => Promise<unknown>) => Promise<{ readonly value: unknown }>;
      readonly effectsAnalysis?: false;
    } = {},
  ) {
    const artifact = await readOnlyArtifact(commit, options.effectsAnalysis);
    const callable = operationContract(artifact);
    const journal = memoryJournal();
    const onPrepare = vi.fn();
    const begin = vi.fn();
    const select = vi.fn(async () => [{ title: "first" }]);
    const snapshots = vi.fn();
    const invoke = vi.fn(invokeModule);
    const serving: RuntimeServing = {
      ...fakeServing(artifact),
      applicationTransactionFor: () => {
        const authority = applicationAuthority(journal, { databaseArtifact: artifact, onPrepare });
        return {
          ...authority,
          runner: {
            ...authority.runner,
            transaction: (callback) => {
              begin();
              return authority.runner.transaction(callback);
            },
          },
          preview: true,
        };
      },
      invokeModule: invoke,
    };
    const runtime = createServerOperationRuntime({
      tenantId: "tenant:host",
      serving,
      sessionStore: { currentSession: async () => SESSION },
      invocationStore: { currentHandle: async () => HANDLE },
      journal,
      budgets: BUDGETS,
      mintInvocationId: idMinter(),
      querySnapshotAttemptFor: () => ({
        async transactQuerySnapshotAttempt(work) {
          snapshots();
          const run = async (): Promise<unknown> =>
            await work({ executeAuthorized: select, storageReads: {} } as never);
          return (await (options.snapshot?.(run) ?? run().then((value) => ({ value })))) as never;
        },
      }),
    });
    const send = () =>
      runtime.invoke(
        {
          ref: mintServerFunctionRef({
            callableId: callable.callableId,
            version: callable.version,
          }),
          args: ["one"],
        },
        { pinned: serving.pin(), handle: HANDLE, transport: "operation", session: SESSION },
      );
    return { journal, invoke, onPrepare, begin, select, snapshots, send };
  }

  const ID = mintInvocationId("inv:runtime:1");

  describe.each(["transaction", "autocommit"] as const)("%s mode", (commit) => {
    it("runs its body in the preview's read snapshot, in the Worker's query mode, and settles succeeded with no request record", async () => {
      const { journal, onPrepare, begin, select, snapshots, send } = await fixture(
        commit,
        async (input) => {
          expect(input.query).toBe("insertTask");
          expect(input.immediate).toBeUndefined();
          expect(input.insertPreparation).toBeUndefined();
          return (await input.databaseQuery!(SELECT)).length === 1;
        },
      );
      await expect(send()).resolves.toMatchObject({
        ok: true,
        outcome: { kind: "succeeded", result: true },
      });
      expect(snapshots).toHaveBeenCalledTimes(1);
      expect(select).toHaveBeenCalledTimes(1);
      expect(begin).not.toHaveBeenCalled();
      expect(onPrepare).not.toHaveBeenCalled();
      expect(await journal.get(ID)).toMatchObject({ phase: "settled", committedFence: 1 });
    });

    it("a write the Worker's query mode refused answers KST_PREVIEW_BLOCKS_DATA_ACCESS write, a user refusal, and settles rejected", async () => {
      const { journal, onPrepare, send } = await fixture(commit, async (input) => {
        throw Object.assign(new Error("KST_WRITE_IN_QUERY: query wrote"), {
          code: "KST_WRITE_IN_QUERY",
          fault: "user",
          repair: {
            id: "move-write-out-of-query",
            params: { reason: "query-snapshot-write", query: input.query },
          },
        });
      });
      await expect(send()).resolves.toMatchObject({
        ok: false,
        handlerReject: {
          code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
          fault: "user",
          repair: { params: { reason: "preview-in-progress", use: "write" } },
        },
      });
      expect(onPrepare).not.toHaveBeenCalled();
      expect(await journal.get(ID)).toMatchObject({
        phase: "settled",
        attempts: [{ fence: 1, status: "rolled-back" }],
        terminal: { kind: "rejected", reject: { code: "KST_PREVIEW_BLOCKS_DATA_ACCESS" } },
      });
    });

    it("an idle snapshot and a snapshot a landing save refused answer KST_PREVIEW_BLOCKS_DATA_ACCESS read", async () => {
      const idle = await fixture(commit, async () => true, {
        snapshot: async (run) => {
          await run();
          throw new DatabasePortRefusal("snapshot-idle-timeout");
        },
      });
      await expect(idle.send()).resolves.toMatchObject({
        ok: false,
        handlerReject: {
          code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
          fault: "user",
          repair: { params: { reason: "preview-in-progress", use: "read" } },
        },
      });
      expect(await idle.journal.get(ID)).toMatchObject({ terminal: { kind: "rejected" } });
      const landed = await fixture(commit, async () => true, {
        snapshot: async () => {
          throw imageShapeSuperseded();
        },
      });
      await expect(landed.send()).resolves.toMatchObject({
        ok: false,
        handlerReject: {
          code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
          fault: "user",
          repair: { params: { reason: "preview-in-progress", use: "read" } },
        },
      });
      expect(landed.invoke).not.toHaveBeenCalled();
    });

    it("under admission.effectsAnalysis: false takes no snapshot: its data use refuses as before", async () => {
      const { snapshots, send } = await fixture(commit, async () => true, {
        effectsAnalysis: false,
      });
      await send();
      expect(snapshots).not.toHaveBeenCalled();
    });
  });
});

describe("server-operation runtime — admitted catalog and interpreted coordinator", () => {
  it("does not execute an accepted in-flight correlation during lookup-only resolution", async () => {
    const artifact = await compiledDatabaseArtifact();
    const callable = operationContract(artifact);
    const journal = memoryJournal();
    let release!: (value: boolean) => void;
    const pending = new Promise<boolean>((resolve) => {
      release = resolve;
    });
    const invokeModule = vi.fn(async () => pending);
    const serving: RuntimeServing = {
      ...fakeServing(artifact),
      applicationTransactionFor: () =>
        applicationAuthority(journal, { databaseArtifact: artifact }),
      invokeModule,
    };
    const runtime = createServerOperationRuntime({
      tenantId: "tenant:host",
      serving,
      sessionStore: { currentSession: async () => ({ ...SESSION, incarnation: 999 }) },
      invocationStore: { currentHandle: async () => HANDLE },
      journal,
      budgets: BUDGETS,
      mintInvocationId: idMinter(),
    });
    const body = {
      ref: mintServerFunctionRef({ callableId: callable.callableId, version: callable.version }),
      args: ["one"],
    };
    const acceptedOwner = vi.fn(() => true);
    const authority = (observe = false) => ({
      pinned: serving.pin(),
      handle: HANDLE,
      transport: "operation" as const,
      session: SESSION,
      ...(observe ? { onAcceptedCorrelation: acceptedOwner } : {}),
      correlation: { revision: 1 as const, token: "dddddddddddddddddddddddddddddddd" },
    });
    const original = runtime.invoke(body, authority(true));
    await vi.waitFor(() => expect(invokeModule).toHaveBeenCalledTimes(1));
    expect(acceptedOwner).toHaveBeenCalledExactlyOnceWith(
      "dddddddddddddddddddddddddddddddd",
      SESSION,
    );
    expect(await runtime.resolveCorrelation!(body, authority())).toMatchObject({
      ok: false,
      correlationState: "unknown",
    });
    expect(invokeModule).toHaveBeenCalledTimes(1);
    release(true);
    expect(await original).toMatchObject({ ok: true, outcome: { kind: "succeeded" } });
  });

  it("resolves a durable same-token action after runtime reconstruction without executing twice", async () => {
    const artifact = await compiledDatabaseArtifact();
    const callable = operationContract(artifact);
    const journal = memoryJournal();
    const serving: RuntimeServing = {
      ...fakeServing(artifact),
      applicationTransactionFor: () =>
        applicationAuthority(journal, { databaseArtifact: artifact }),
      invokeModule: vi.fn(async () => true),
    };
    const mintId = idMinter();
    const build = (sessionIncarnation: number) =>
      createServerOperationRuntime({
        tenantId: "tenant:host",
        serving,
        sessionStore: {
          currentSession: async () => ({ ...SESSION, incarnation: sessionIncarnation }),
        },
        invocationStore: { currentHandle: async () => HANDLE },
        journal,
        budgets: BUDGETS,
        mintInvocationId: mintId,
      });
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });
    const body = { ref, args: ["one"] };
    const token = "0123456789abcdef0123456789abcdef";
    const authority = () => ({
      pinned: serving.pin(),
      handle: HANDLE,
      transport: "operation" as const,
      correlation: { revision: 1 as const, token },
    });

    const first = await build(SESSION.incarnation).invoke(body, authority());
    expect(first).toMatchObject({
      ok: true,
      invocationId: "inv:runtime:1",
      outcome: { kind: "succeeded" },
    });
    expect(await build(SESSION.incarnation).resolveCorrelation!(body, authority())).toMatchObject({
      ok: true,
      invocationId: "inv:runtime:1",
      outcome: { kind: "succeeded" },
    });
    expect(await build(SESSION.incarnation).invoke(body, authority())).toMatchObject({
      ok: true,
      invocationId: "inv:runtime:1",
      outcome: { kind: "succeeded" },
    });
    expect(serving.invokeModule).toHaveBeenCalledTimes(1);
    expect(
      await build(SESSION.incarnation + 1).resolveCorrelation!(body, authority()),
    ).toMatchObject({ ok: false, correlationState: "refused" });
    expect(
      await build(SESSION.incarnation).resolveCorrelation!(body, {
        ...authority(),
        correlation: { revision: 1, token: "00000000000000000000000000000000" },
      }),
    ).toMatchObject({ ok: false, correlationState: "unknown" });
  });

  it("finds nothing for another user's or a signed-out retransmit; the same user recovers", async () => {
    const artifact = await compiledDatabaseArtifact();
    const callable = operationContract(artifact);
    const journal = memoryJournal();
    const serving: RuntimeServing = {
      ...fakeServing(artifact),
      applicationTransactionFor: () =>
        applicationAuthority(journal, { databaseArtifact: artifact }),
      invokeModule: vi.fn(async () => true),
    };
    const runtime = createServerOperationRuntime({
      tenantId: "tenant:host",
      serving,
      sessionStore: { currentSession: async () => SESSION },
      invocationStore: { currentHandle: async () => HANDLE },
      journal,
      budgets: BUDGETS,
      mintInvocationId: idMinter(),
    });
    const body = {
      ref: mintServerFunctionRef({ callableId: callable.callableId, version: callable.version }),
      args: ["one"],
    };
    const as = (id: string | null) => ({
      pinned: serving.pin(),
      handle: HANDLE,
      transport: "operation" as const,
      correlation: { revision: 1 as const, token: "0123456789abcdef0123456789abcdef" },
      me: id === null ? null : Object.freeze({ id }),
    });

    const first = await runtime.invoke(body, as("user:ada"));
    expect(first).toMatchObject({ ok: true, outcome: { kind: "succeeded" } });
    for (const other of ["user:bob", null]) {
      const absent = await runtime.resolveCorrelation!(body, {
        ...as(other),
        correlation: { revision: 1, token: "00000000000000000000000000000000" },
      });
      expect(await runtime.resolveCorrelation!(body, as(other))).toEqual(absent);
      expect(absent).toMatchObject({ ok: false, correlationState: "unknown" });
      // A retransmit ran under another identity's session is never a second, fresh execution.
      expect(await runtime.invoke(body, as(other))).toEqual(absent);
    }
    expect(serving.invokeModule).toHaveBeenCalledTimes(1);
    const recovered = await runtime.invoke(body, as("user:ada"));
    expect(recovered).toMatchObject({
      ok: true,
      invocationId: (first as { invocationId: string }).invocationId,
      outcome: { kind: "succeeded" },
    });
    expect(serving.invokeModule).toHaveBeenCalledTimes(1);
  });

  it("re-runs a joined invocation after a restart as the user the token belongs to", async () => {
    const artifact = await compiledDatabaseArtifact();
    const callable = operationContract(artifact);
    const journal = memoryJournal();
    const invokeModule = vi.fn(async () => true);
    const serving: RuntimeServing = {
      ...fakeServing(artifact),
      applicationTransactionFor: () =>
        applicationAuthority(journal, { databaseArtifact: artifact }),
      invokeModule,
    };
    const start = (port: JournalPort) =>
      createServerOperationRuntime({
        tenantId: "tenant:host",
        serving,
        sessionStore: { currentSession: async () => SESSION },
        invocationStore: { currentHandle: async () => HANDLE },
        journal: port,
        budgets: BUDGETS,
        mintInvocationId: idMinter(),
      });
    const body = {
      ref: mintServerFunctionRef({ callableId: callable.callableId, version: callable.version }),
      args: ["one"],
    };
    const as = (id: string | null) => ({
      pinned: serving.pin(),
      handle: HANDLE,
      transport: "operation" as const,
      correlation: { revision: 1 as const, token: "feedfacefeedfacefeedfacefeedface" },
      me: id === null ? null : Object.freeze({ id }),
    });
    // The process died between the durable claim and its first attempt.
    const dying: JournalPort = {
      ...journal,
      openAttempt: () => Promise.reject(new Error("process died")),
    };
    await start(dying).invoke(body, as("user:ada"));
    expect(invokeModule).not.toHaveBeenCalled();

    const restarted = start(journal);
    expect(await restarted.invoke(body, as("user:bob"))).toMatchObject({
      ok: false,
      correlationState: "unknown",
    });
    expect(invokeModule).not.toHaveBeenCalled();
    expect(await restarted.invoke(body, as("user:ada"))).toMatchObject({
      ok: true,
      outcome: { kind: "succeeded" },
    });
    expect(invokeModule).toHaveBeenCalledTimes(1);
    expect((invokeModule.mock.calls as unknown[][])[0]![0]).toMatchObject({
      me: { id: "user:ada" },
    });
  });

  it("commits an action's response selection with its result and replays it after reconstruction", async () => {
    const artifact = await compiledDatabaseArtifact();
    const callable = operationContract(artifact);
    const journal = memoryJournal();
    const serving: RuntimeServing = {
      ...fakeServing(artifact),
      applicationTransactionFor: () =>
        applicationAuthority(journal, { databaseArtifact: artifact }),
      invokeModule: vi.fn(async (input) => {
        input.onResponse?.({ revalidate: "orders[1],customers" });
        return true;
      }),
    };
    const mintId = idMinter();
    const build = () =>
      createServerOperationRuntime({
        tenantId: "tenant:host",
        serving,
        sessionStore: { currentSession: async () => SESSION },
        invocationStore: { currentHandle: async () => HANDLE },
        journal,
        budgets: BUDGETS,
        mintInvocationId: mintId,
      });
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });
    const body = { ref, args: ["one"] };
    const authority = () => ({
      pinned: serving.pin(),
      handle: HANDLE,
      transport: "operation" as const,
      correlation: { revision: 1 as const, token: "0123456789abcdef0123456789abcdef" },
    });
    const expected = {
      ok: true,
      invocationId: "inv:runtime:1",
      outcome: { kind: "succeeded", result: true, revalidate: "orders[1],customers" },
    };
    expect(await build().invoke(body, authority())).toMatchObject(expected);
    expect(await build().invoke(body, authority())).toMatchObject(expected);
    expect(serving.invokeModule).toHaveBeenCalledTimes(1);
    expect(vi.mocked(serving.invokeModule!).mock.calls[0]![0].onResponse).toBeTypeOf("function");
  });

  it("admits a direct operation row into the selected operation catalog", async () => {
    const artifact = await linkedArtifact("echo");
    expect(admitPreviewArtifact(artifact)).toEqual([]);
    const selected = await selectedArtifact(artifact);

    expect(selected.operationCatalog.get("app/linked.tsx#echo")?.callableId).toBe(
      "app/linked.tsx#echo",
    );
  });

  it("treats an absent serverOperations field as an empty catalog without refusing the artifact", async () => {
    const module = await normalizeSource("const marker = 1;", {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const artifact: VersionArtifact = {
      v: module.id,
      tenantId: "tenant:host",
      emitterAbi: TEST_EMITTER_ABI,
      routes: [],
      residue: [],
      nfProto: new TextEncoder().encode(encodeToString(module)),
    };

    expect(() => operationCatalogFor(artifact)).not.toThrow();
    expect(operationCatalogFor(artifact).size).toBe(0);
  });

  it("keys admitted operation contracts with callableIdentityKey", async () => {
    const callable = contract("echo@odd", "v\u001f1");
    const artifact = await artifactWithOperation(
      "function echo(args) { return args[0]; }",
      "echo",
      callable,
    );

    const catalog = operationCatalogFor(artifact);

    expect([...catalog.keys()]).toEqual([
      callableIdentityKey({
        callableId: callable.callableId,
        version: callable.version,
      }),
    ]);
    expect(catalog.values().next().value).toBe(callable);
  });

  it("uses one exact application transaction for module packets, an empty write drain, request record, and attempt commit", async () => {
    const artifact = await linkedArtifact("echo");
    const callable = operationContract(artifact);
    const backing = memoryJournal();
    const lifecycle = lifecycleWithoutAttempt(backing);
    const order: string[] = [];
    let attemptTransaction: ApplicationTransaction | undefined;
    let packetTransaction: ApplicationTransaction | undefined;
    let writerTransaction: ApplicationTransaction | undefined;
    let preparedRecord: unknown;
    const transaction = applicationTransaction(async () => {
      packetTransaction = transaction;
      order.push("packet");
      return Object.freeze([["row"]]);
    });
    const authority = applicationAuthority(backing, {
      transaction,
      onAttempt(received) {
        attemptTransaction = received;
        order.push("attempt");
      },
      onPrepare(ops, record) {
        expect(ops).toEqual([]);
        preparedRecord = record;
        order.push("prepare");
      },
      onWriteIn(received) {
        writerTransaction = received;
        order.push("write-request");
      },
    });
    const selected = await selectedArtifact(artifact);
    const baseServing = fakeServing(artifact, { selected });
    const serving = {
      ...baseServing,
      applicationTransactionFor(releaseImageId) {
        expect(releaseImageId).toBe(selected.releaseImageId);
        return authority;
      },
      async invokeLinked(input) {
        expect(input.databaseQuery).toBeTypeOf("function");
        await input.databaseQuery!(Object.freeze({}) as AuthorizedModulePacket);
        order.push("handler");
        return { value: input.args[0], meters: { fuelUsed: 0, allocUnits: 0 } };
      },
    } satisfies RuntimeServing;
    const { runtime } = runtimeFor(artifact, lifecycle.journal, serving);
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    const result = await runtime.invokeWithAmbientAuthority({ ref, args: ["one"] });

    expect(result).toMatchObject({
      ok: true,
      outcome: { kind: "succeeded", result: "one" },
    });
    expect(order).toEqual(["attempt", "packet", "handler", "prepare", "write-request"]);
    expect(packetTransaction).toBe(attemptTransaction);
    expect(writerTransaction).toBe(attemptTransaction);
    expect(preparedRecord).toMatchObject({
      requestId: "inv:runtime:1",
      route: "[server-operation]",
      outcome: "ok",
    });
    expect(lifecycle.transactAttempt).not.toHaveBeenCalled();
    expect((await backing.get(mintInvocationId("inv:runtime:1")))?.terminal).toMatchObject({
      kind: "succeeded",
    });
  });

  it("prepares a compiled database operation's inserts from the pinned image's entities", async () => {
    const artifact = await compiledDatabaseArtifact();
    const callable = operationContract(artifact);
    const journal = memoryJournal();
    const events: string[] = [];
    const serving: RuntimeServing = {
      ...fakeServing(artifact),
      applicationTransactionFor: () =>
        applicationAuthority(journal, {
          databaseArtifact: artifact,
          onAttempt() {
            events.push("transaction");
          },
        }),
      async invokeModule(input) {
        events.push("module");
        expect(input.insertPreparation).toMatchObject({
          mutationId: "inv:runtime:1",
          contexts: {
            "public.task": {
              entity: { name: "Task" },
            },
          },
        });
        return true;
      },
    };
    const runtime = createServerOperationRuntime({
      tenantId: "tenant:host",
      serving,
      sessionStore: { currentSession: async () => SESSION },
      invocationStore: { currentHandle: async () => HANDLE },
      journal,
      budgets: BUDGETS,
      mintInvocationId: idMinter(),
    });
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    await expect(runtime.invokeWithAmbientAuthority({ ref, args: ["one"] })).resolves.toMatchObject(
      { ok: true, outcome: { kind: "succeeded", result: true } },
    );
    expect(events).toEqual(["transaction", "module"]);
  });

  it("prepares the selected collection contexts for raw db.*", async () => {
    const base = await compiledDatabaseArtifact();
    const artifact: VersionArtifact = {
      ...base,
      routes: base.routes.map((route) => ({
        ...route,
        envelope: {
          name: route.envelope.name,
          effects: [
            { kind: "reads" as const, subject: "db.*", tier: "envelope" as const },
            { kind: "writes" as const, subject: "db.*", tier: "envelope" as const },
          ],
        },
      })),
    };
    const callable = operationContract(artifact);
    const journal = memoryJournal();
    const events: string[] = [];
    const serving: RuntimeServing = {
      ...fakeServing(artifact),
      applicationTransactionFor: () =>
        applicationAuthority(journal, {
          databaseArtifact: artifact,
          onAttempt() {
            events.push("transaction");
          },
        }),
      async invokeModule(input) {
        events.push("module");
        expect(input.insertPreparation).toMatchObject({
          mutationId: "inv:runtime:1",
          contexts: {
            "public.task": {
              entity: { name: "Task" },
            },
          },
        });
        expect(Object.keys(input.insertPreparation!.contexts)).toEqual(["public.task"]);
        return true;
      },
    };
    const runtime = createServerOperationRuntime({
      tenantId: "tenant:host",
      serving,
      sessionStore: { currentSession: async () => SESSION },
      invocationStore: { currentHandle: async () => HANDLE },
      journal,
      budgets: BUDGETS,
      mintInvocationId: idMinter(),
    });
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    await expect(runtime.invokeWithAmbientAuthority({ ref, args: ["one"] })).resolves.toMatchObject(
      { ok: true, outcome: { kind: "succeeded", result: true } },
    );
    expect(events).toEqual(["transaction", "module"]);
  });

  it("does not treat a module-state write beside a database read as an insert entity", async () => {
    const base = await compiledDatabaseArtifact();
    const artifact: VersionArtifact = {
      ...base,
      routes: base.routes.map((route) => ({
        ...route,
        envelope: {
          name: route.envelope.name,
          effects: [
            { kind: "reads" as const, subject: "db.*", tier: "envelope" as const },
            { kind: "writes" as const, subject: "module:hits", tier: "exact" as const },
          ],
        },
      })),
    };
    const callable = operationContract(artifact);
    const journal = memoryJournal();
    const events: string[] = [];
    const serving: RuntimeServing = {
      ...fakeServing(artifact),
      applicationTransactionFor: () =>
        applicationAuthority(journal, {
          databaseArtifact: artifact,
          onAttempt() {
            events.push("transaction");
          },
        }),
      async invokeModule(input) {
        events.push("module");
        expect(input.insertPreparation).toBeUndefined();
        return true;
      },
    };
    const runtime = createServerOperationRuntime({
      tenantId: "tenant:host",
      serving,
      sessionStore: { currentSession: async () => SESSION },
      invocationStore: { currentHandle: async () => HANDLE },
      journal,
      budgets: BUDGETS,
      mintInvocationId: idMinter(),
    });
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    await expect(runtime.invokeWithAmbientAuthority({ ref, args: ["one"] })).resolves.toMatchObject(
      { ok: true, outcome: { kind: "succeeded", result: true } },
    );
    expect(events).toEqual(["transaction", "module"]);
  });

  it("publishes a durable committed result after an ambiguous adapter return without invoking the module twice", async () => {
    const artifact = await compiledDatabaseArtifact();
    const callable = operationContract(artifact);
    const backing = memoryJournal();
    const events: string[] = [];
    const transaction = applicationTransaction();
    const authority = applicationAuthority(backing, { transaction, databaseArtifact: artifact });
    const serving: RuntimeServing = {
      ...fakeServing(artifact),
      applicationTransactionFor: () => ({
        ...authority,
        runner: {
          moduleAuthority: authority.runner.moduleAuthority,
          transaction: authority.runner.transaction,
          async transactInvocationAttempt(invocationId, fence, work) {
            const committed = await backing.transactAttempt(invocationId, fence, () =>
              work(transaction),
            );
            expect(committed).toMatchObject({ ok: true, value: { kind: "committed" } });
            return { ok: false, reason: "adapter-failure" };
          },
        },
      }),
      async invokeModule() {
        events.push("module");
        return true;
      },
    };
    const runtime = createServerOperationRuntime({
      tenantId: "tenant:host",
      serving,
      sessionStore: { currentSession: async () => SESSION },
      invocationStore: { currentHandle: async () => HANDLE },
      journal: backing,
      budgets: BUDGETS,
      mintInvocationId: idMinter(),
    });
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    await expect(runtime.invokeWithAmbientAuthority({ ref, args: ["one"] })).resolves.toMatchObject(
      { ok: true, outcome: { kind: "succeeded", result: true } },
    );
    expect(events.filter((event) => event === "module")).toHaveLength(1);
    expect(await backing.get(mintInvocationId("inv:runtime:1"))).toMatchObject({
      phase: "settled",
      terminal: { kind: "succeeded" },
    });
  });

  it("stores successor defaults while recovering a committed PGlite insert without executing twice", async () => {
    const initialArtifact = await compiledDatabaseArtifact();
    const initialEntity = initialArtifact.entities![0]!;
    const successorDue = Date.parse("2028-09-10T11:12:13.456Z");
    const successorEntity = {
      ...initialEntity,
      fields: {
        ...initialEntity.fields,
        done: { type: { kind: "boolean" as const }, default: true },
        due: { type: { kind: "date" as const }, default: successorDue },
      },
    };
    const successorProjection = projectShape([successorEntity]);
    const artifact: VersionArtifact = {
      ...initialArtifact,
      entities: [successorEntity],
      serverCollectionFacts: successorProjection.collectionFacts,
      serverModules: {
        ...initialArtifact.serverModules,
        "__karst/db-schema.js": protectedSchemaModule(successorProjection),
        "app/main.js": `
import { drizzle } from "../__karst/capabilities/db.js";
import { Task } from "../__karst/db-schema.js";
let execution = 0;
export async function insertTask(title) {
  await drizzle.insert(Task).values({ title: title + "-0" });
  await drizzle.insert(Task).values({ title: title + "-1" });
  if (execution++ === 0) throw new Error("first attempt rolls back");
  return true;
}
`,
      },
    };
    expect(initialEntity.fields["done"]?.default).toBe(false);
    expect(initialEntity.fields["due"]?.default).not.toBe(successorDue);
    const callable = operationContract(artifact);
    const invocationId = mintInvocationId("inv:runtime:pglite-compiled-recovery");
    const image = artifact.v as ReleaseImageId;
    const database = await openFreshPGlite();
    const root = await mkdtemp(join(tmpdir(), "karst-operation-pglite-"));
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: "tenant-pglite-recovery",
      deadlineMs: 5_000,
    });
    try {
      await database.exec(renderKarstMetadataDdl());
      await database.exec(INVOCATION_JOURNAL_DDL);
      await database.exec(`create table public.task (
        id uuid primary key,
        title text not null,
        done boolean not null,
        due timestamptz not null
      )`);
      const source: PGliteDatabaseSource = {
        query: (sql, params, options) => database.query(sql, params, options),
        transaction: (callback) =>
          database.transaction((session) =>
            callback({
              query: (sql, params, options) => session.query(sql, params, options),
            }),
          ),
      };
      const port = createPGliteDatabasePort(source);
      const binding = createApplicationDatabaseBindingCache().getOrCreate({
        releaseImageId: image,
        entities: artifact.entities ?? [],
        serverTableEntities: artifact.serverTableEntities,
      });
      const physicalRunner = createApplicationTransactionRunner(port, binding.binder);
      const writeStage = createApplicationWriteStage(port, binding);
      const journal = createInvocationJournalPg({
        database: port,
        reportSystemFault() {},
      });
      const rollbackAttempt = vi.fn(journal.rollbackAttempt.bind(journal));
      let failedSettleReturns = 0;
      const lifecycle: JournalPort = Object.freeze({
        ...journal,
        rollbackAttempt,
        settle(invocationId: InvocationId, outcome: Parameters<JournalPort["settle"]>[1]) {
          if (outcome.kind === "failed" && failedSettleReturns++ === 0) {
            return Promise.resolve({ ok: false as const, reason: "adapter-failure" as const });
          }
          return journal.settle(invocationId, outcome);
        },
      });
      await executor.loadVersion(
        artifact.v,
        artifact.serverModules,
        artifact.routes,
        artifact.serverPackages,
      );

      let injectedAmbiguity = false;
      let moduleCount = 0;
      const preparedIds: string[][] = [];
      const serving: RuntimeServing = {
        pin: () => ({
          v: artifact.v,
          releaseImageId: image,
          artifact,
          release() {},
        }),
        onRetire() {},
        applicationTransactionFor: () => ({
          writeStage,
          projection: binding.projection,
          runner: {
            moduleAuthority: physicalRunner.moduleAuthority,
            transaction: physicalRunner.transaction,
            async transactInvocationAttempt(receivedId, fence, work) {
              expect(receivedId).toBe(invocationId);
              const committed = await physicalRunner.transactInvocationAttempt(
                receivedId,
                fence,
                work,
              );
              if (committed.ok && committed.value.kind === "committed" && !injectedAmbiguity) {
                injectedAmbiguity = true;
                return { ok: false as const, reason: "adapter-failure" as const };
              }
              return committed;
            },
          },
        }),
        async invokeModule(input) {
          moduleCount += 1;
          const attemptIds: string[] = [];
          preparedIds.push(attemptIds);
          if (input.route.handler.kind !== "module") throw new Error("expected module route");
          return executor.invoke(image, input.route.handler.id, input.args, {
            event: { url: "http://karst.invalid/insertTask", method: "POST" },
            requestId: input.requestId,
            insertPreparation: input.insertPreparation,
            capabilityCall: moduleCapabilityCall(input.ctx, {
              version: input.version,
              route: input.route,
              serverTableEntities: artifact.serverTableEntities,
              collectionGeneration: artifact.serverCollectionFacts?.generation,
              moduleAuthority: physicalRunner.moduleAuthority,
              insertPreparation: input.insertPreparation,
              databaseQuery: async (packet) => {
                if (packet.operation.kind === "insert") {
                  attemptIds.push(String(packet.operation.values["id"]));
                }
                return input.databaseQuery!(packet);
              },
            }),
          });
        },
      };
      const runtimeForRecovery = () =>
        createServerOperationRuntime({
          tenantId: "tenant-pglite-recovery",
          serving,
          sessionStore: { currentSession: async () => SESSION },
          invocationStore: { currentHandle: async () => HANDLE },
          journal: lifecycle,
          budgets: BUDGETS,
          mintInvocationId: () => invocationId,
        });
      let runtime = runtimeForRecovery();
      const ref = mintServerFunctionRef({
        callableId: callable.callableId,
        version: callable.version,
      });

      await expect(
        runtime.invokeWithAmbientAuthority({ ref, args: ["one"] }),
      ).resolves.toMatchObject({
        ok: false,
        invocationId,
        fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" },
      });
      const rolledBack = await journal.get(invocationId);
      expect(rolledBack).toMatchObject({
        attempts: [{ fence: 1, status: "rolled-back" }],
      });
      expect(rolledBack?.terminal).toBeUndefined();
      runtime = runtimeForRecovery();
      const recovered = await runtime.invokeWithAmbientAuthority({ ref, args: ["one"] });
      expect(recovered).toMatchObject({
        ok: true,
        invocationId,
        outcome: { kind: "succeeded", result: true },
      });
      runtime = runtimeForRecovery();
      await expect(
        runtime.invokeWithAmbientAuthority({ ref, args: ["one"] }),
      ).resolves.toMatchObject({
        ok: true,
        invocationId,
        outcome: { kind: "succeeded", result: true },
      });
      expect(moduleCount).toBe(2);
      expect(preparedIds).toEqual([
        [mintRowId(invocationId, 0), mintRowId(invocationId, 1)],
        [mintRowId(invocationId, 0), mintRowId(invocationId, 1)],
      ]);
      expect(rollbackAttempt).not.toHaveBeenCalled();
      await expect(
        database.query(`select id, title, done, due from public.task`),
      ).resolves.toMatchObject({
        rows: [
          {
            id: mintRowId(invocationId, 0),
            title: "one-0",
            done: true,
            due: new Date(successorDue),
          },
          {
            id: mintRowId(invocationId, 1),
            title: "one-1",
            done: true,
            due: new Date(successorDue),
          },
        ],
      });
      await expect(journal.get(invocationId)).resolves.toMatchObject({
        phase: "settled",
        attempts: [
          { fence: 1, status: "rolled-back" },
          { fence: 2, status: "committed" },
        ],
        terminal: { kind: "succeeded" },
      });
    } finally {
      await executor.disposeAll().catch(() => undefined);
      await rm(root, { recursive: true, force: true });
      await database.close();
    }
  }, 20_000);

  it("rolls back packet failure through the application attempt and settles afterward without the legacy transactor", async () => {
    const artifact = await linkedArtifact("echo");
    const callable = operationContract(artifact);
    const backing = memoryJournal();
    const lifecycle = lifecycleWithoutAttempt(backing);
    let wrote = false;
    const transaction = applicationTransaction(async () => {
      throw new Error("packet failed");
    });
    const authority = applicationAuthority(backing, {
      transaction,
      onWriteIn() {
        wrote = true;
      },
    });
    const selected = await selectedArtifact(artifact);
    const serving = {
      ...fakeServing(artifact, { selected }),
      applicationTransactionFor: () => authority,
      async invokeLinked(input) {
        await input.databaseQuery!(Object.freeze({}) as AuthorizedModulePacket);
        return { value: "unreachable", meters: { fuelUsed: 0, allocUnits: 0 } };
      },
    } satisfies RuntimeServing;
    const { runtime } = runtimeFor(artifact, lifecycle.journal, serving);
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    const result = await runtime.invokeWithAmbientAuthority({ ref, args: ["one"] });
    const durable = await backing.get(mintInvocationId("inv:runtime:1"));

    expect(result).toMatchObject({
      ok: false,
      fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" },
    });
    expect(wrote).toBe(false);
    expect(lifecycle.transactAttempt).not.toHaveBeenCalled();
    expect(durable).toMatchObject({
      phase: "settled",
      attempts: [{ fence: 1, status: "rolled-back" }],
      terminal: { kind: "failed", fence: 1 },
    });
  });

  it("rolls back an invalid result after the request write and then settles it rejected", async () => {
    const artifact = await linkedArtifact("echo");
    const callable = operationContract(artifact);
    const backing = memoryJournal();
    const lifecycle = lifecycleWithoutAttempt(backing);
    let writes = 0;
    const authority = applicationAuthority(backing, {
      onWriteIn() {
        writes += 1;
      },
    });
    const selected = await selectedArtifact(artifact);
    const serving = {
      ...fakeServing(artifact, { selected }),
      applicationTransactionFor: () => authority,
      async invokeLinked() {
        return { value: Symbol("invalid-result"), meters: { fuelUsed: 0, allocUnits: 0 } };
      },
    } satisfies RuntimeServing;
    const { runtime } = runtimeFor(artifact, lifecycle.journal, serving);
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    const result = await runtime.invokeWithAmbientAuthority({ ref, args: ["one"] });
    const durable = await backing.get(mintInvocationId("inv:runtime:1"));

    const reject = {
      code: "KST_SERVER_RESULT_NOT_TRANSPORTABLE",
      fault: "user",
      repair: { params: { path: "result", type: "symbol" } },
    };
    expect(result).toMatchObject({ ok: false, handlerReject: reject });
    expect(writes).toBe(1);
    expect(lifecycle.transactAttempt).not.toHaveBeenCalled();
    expect(durable).toMatchObject({
      phase: "settled",
      attempts: [{ status: "rolled-back" }],
      terminal: { kind: "rejected", reject },
    });
  });

  it("turns a transaction-local writer rejection into a durable rejected terminal", async () => {
    const artifact = await linkedArtifact("echo");
    const callable = operationContract(artifact);
    const backing = memoryJournal();
    const lifecycle = lifecycleWithoutAttempt(backing);
    const selected = await selectedArtifact(artifact);
    const branded = await trustedApplicationWriteReject(selected.releaseImageId);
    const authority = applicationAuthority(backing, {
      onWriteIn() {
        throw branded;
      },
    });
    const serving = {
      ...fakeServing(artifact, { selected, invokeLinked }),
      applicationTransactionFor: () => authority,
    } satisfies RuntimeServing;
    const { runtime } = runtimeFor(artifact, lifecycle.journal, serving);
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    const result = await runtime.invokeWithAmbientAuthority({ ref, args: ["one"] });
    const durable = await backing.get(mintInvocationId("inv:runtime:1"));

    expect(result).toMatchObject({
      ok: false,
      handlerReject: {
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "session-scope",
            reason: "session-refusal",
          },
        },
      },
    });
    expect(lifecycle.transactAttempt).not.toHaveBeenCalled();
    expect(durable).toMatchObject({
      phase: "settled",
      attempts: [{ status: "rolled-back" }],
      terminal: { kind: "rejected", reject: { code: "KST_DATABASE_EXECUTION_FAILED" } },
    });
  });

  it("preserves KST_WRITE_TARGET_STALE refresh-row-and-retry through handler rejection", async () => {
    const artifact = await linkedArtifact("echo");
    const callable = operationContract(artifact);
    const backing = memoryJournal();
    const lifecycle = lifecycleWithoutAttempt(backing);
    const selected = await selectedArtifact(artifact);
    const branded = await trustedMissingRowWriteReject(selected.releaseImageId);
    const authority = applicationAuthority(backing, {
      onWriteIn() {
        throw branded;
      },
    });
    const serving = {
      ...fakeServing(artifact, { selected, invokeLinked }),
      applicationTransactionFor: () => authority,
    } satisfies RuntimeServing;
    const { runtime } = runtimeFor(artifact, lifecycle.journal, serving);
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    const result = await runtime.invokeWithAmbientAuthority({ ref, args: ["one"] });
    const durable = await backing.get(mintInvocationId("inv:runtime:1"));
    const expectedRepair = {
      id: "refresh-row-and-retry",
      params: {
        op: "update",
        entity: "Task",
        id: "00000000-0000-8000-8000-000000000025",
      },
    };

    expect(result).toMatchObject({
      ok: false,
      handlerReject: { code: "KST_WRITE_TARGET_STALE", fault: "user", repair: expectedRepair },
    });
    expect(durable).toMatchObject({
      terminal: {
        kind: "rejected",
        reject: { code: "KST_WRITE_TARGET_STALE", fault: "user", repair: expectedRepair },
      },
    });
  }, 15_000);

  it("does not trust a structurally forged transaction-local writer rejection", async () => {
    const artifact = await linkedArtifact("echo");
    const callable = operationContract(artifact);
    const backing = memoryJournal();
    const lifecycle = lifecycleWithoutAttempt(backing);
    const authority = applicationAuthority(backing, {
      onWriteIn() {
        throw Object.assign(new Error("forged writer"), {
          code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
          fault: "user" as const,
          repair: Object.freeze({ id: "forged-repair" }),
        });
      },
    });
    const selected = await selectedArtifact(artifact);
    const serving = {
      ...fakeServing(artifact, { selected, invokeLinked }),
      applicationTransactionFor: () => authority,
    } satisfies RuntimeServing;
    const { runtime } = runtimeFor(artifact, lifecycle.journal, serving);
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    const result = await runtime.invokeWithAmbientAuthority({ ref, args: ["one"] });
    const durable = await backing.get(mintInvocationId("inv:runtime:1"));

    expect(result).toMatchObject({
      ok: false,
      fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" },
    });
    expect(lifecycle.transactAttempt).not.toHaveBeenCalled();
    expect(durable).toMatchObject({
      phase: "settled",
      attempts: [{ status: "rolled-back" }],
      terminal: { kind: "failed" },
    });
  });

  it("turns every unproven physical worker shape into a durable generic failure", async () => {
    const artifact = await linkedArtifact("echo");
    const callable = operationContract(artifact);
    const selected = await selectedArtifact(artifact);
    const cyclicRepair: Record<string, unknown> = { id: "forged-repair" };
    cyclicRepair.params = cyclicRepair;
    const accessor = Object.defineProperty({}, "code", {
      get() {
        throw new Error("password=hunter2");
      },
    });
    const failures: readonly { readonly label: string; readonly failure: unknown }[] = [
      {
        label: "no repair",
        failure: {
          code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
          fault: "user",
          message: "database rejected password=hunter2",
          thrown: "password=hunter2",
        },
      },
      {
        label: "malformed repair",
        failure: {
          code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
          fault: "user",
          message: "database rejected password=hunter2",
          repair: { id: 42, params: { secret: "password=hunter2" } },
        },
      },
      {
        label: "proxy",
        failure: new Proxy({ code: "KST_REFERENCE_CONSTRAINT_VIOLATED", fault: "user" }, {}),
      },
      { label: "accessor", failure: accessor },
      {
        label: "extra field",
        failure: {
          code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
          fault: "user",
          message: "KST_REFERENCE_CONSTRAINT_VIOLATED",
          extra: "password=hunter2",
        },
      },
      {
        label: "cyclic repair",
        failure: {
          code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
          fault: "user",
          message: "KST_REFERENCE_CONSTRAINT_VIOLATED",
          repair: cyclicRepair,
        },
      },
    ];

    for (const { label, failure } of failures) {
      const backing = memoryJournal();
      const lifecycle = lifecycleWithoutAttempt(backing);
      const authority = applicationAuthority(backing);
      const serving = {
        ...fakeServing(artifact, { selected }),
        applicationTransactionFor: () => authority,
        async invokeLinked() {
          throw failure;
        },
      } satisfies RuntimeServing;
      const { runtime } = runtimeFor(artifact, lifecycle.journal, serving);
      const ref = mintServerFunctionRef({
        callableId: callable.callableId,
        version: callable.version,
      });

      const result = await runtime.invokeWithAmbientAuthority({ ref, args: ["one"] });
      const durable = await backing.get(mintInvocationId("inv:runtime:1"));

      expect(result, label).toMatchObject({
        ok: false,
        invocationId: "inv:runtime:1",
        fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN", fault: "system" },
      });
      expect(result, label).not.toHaveProperty("handlerReject");
      expect(durable, label).toMatchObject({
        phase: "settled",
        attempts: [{ status: "rolled-back" }],
        terminal: {
          kind: "failed",
          fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN", fault: "system" },
        },
      });
      expect(JSON.stringify({ result, durable }), label).not.toContain("hunter2");
      expect(lifecycle.transactAttempt, label).not.toHaveBeenCalled();
    }
  });

  it("restores a captured physical failure only after an exact bounded descriptor match", async () => {
    const artifact = await linkedArtifact("echo");
    const callable = operationContract(artifact);
    const selected = await selectedArtifact(artifact);
    const physical = await trustedApplicationDatabaseFailure(selected.releaseImageId);
    const exactWire = () => ({
      code: physical.details.code,
      fault: physical.details.fault,
      message: physical.details.message,
      ...(physical.details.repair === undefined ? {} : { repair: physical.details.repair }),
    });
    const accessorWire = exactWire();
    Object.defineProperty(accessorWire, "repair", {
      get: () => physical.details.repair,
      enumerable: true,
    });
    const cyclicRepair: Record<string, unknown> = { id: physical.details.repair?.id };
    cyclicRepair.params = cyclicRepair;
    const customRepairPrototype = Object.assign(
      Object.create({ inherited: "password=hunter2" }) as Record<string, unknown>,
      physical.details.repair,
    );
    const customParamsPrototype = {
      ...exactWire(),
      repair: {
        ...physical.details.repair,
        params: Object.assign(
          Object.create({ inherited: "password=hunter2" }) as Record<string, unknown>,
          physical.details.repair?.params,
        ),
      },
    };
    const cases: readonly {
      readonly label: string;
      readonly wire: unknown;
      readonly exact: boolean;
    }[] = [
      { label: "exact", wire: exactWire(), exact: true },
      { label: "proxy", wire: new Proxy(exactWire(), {}), exact: false },
      { label: "accessor", wire: accessorWire, exact: false },
      { label: "extra", wire: { ...exactWire(), extra: "password=hunter2" }, exact: false },
      { label: "cycle", wire: { ...exactWire(), repair: cyclicRepair }, exact: false },
      {
        label: "custom repair prototype",
        wire: { ...exactWire(), repair: customRepairPrototype },
        exact: false,
      },
      { label: "custom params prototype", wire: customParamsPrototype, exact: false },
    ];

    for (const testCase of cases) {
      const backing = memoryJournal();
      const lifecycle = lifecycleWithoutAttempt(backing);
      const transaction = applicationTransaction(async () => {
        throw physical.error;
      });
      const authority = applicationAuthority(backing, { transaction });
      const serving = {
        ...fakeServing(artifact, { selected }),
        applicationTransactionFor: () => authority,
        async invokeLinked(input) {
          try {
            await input.databaseQuery!(Object.freeze({}) as AuthorizedModulePacket);
          } catch {
            throw testCase.wire;
          }
          throw new Error("expected packet failure");
        },
      } satisfies RuntimeServing;
      const { runtime } = runtimeFor(artifact, lifecycle.journal, serving);
      const ref = mintServerFunctionRef({
        callableId: callable.callableId,
        version: callable.version,
      });

      const result = await runtime.invokeWithAmbientAuthority({ ref, args: ["one"] });
      const durable = await backing.get(mintInvocationId("inv:runtime:1"));

      if (testCase.exact) {
        expect(result, testCase.label).toMatchObject({
          ok: false,
          handlerReject: { code: "KST_DATABASE_EXECUTION_FAILED", fault: "system" },
        });
        expect(durable, testCase.label).toMatchObject({
          terminal: {
            kind: "rejected",
            reject: { code: "KST_DATABASE_EXECUTION_FAILED", fault: "system" },
          },
        });
      } else {
        expect(result, testCase.label).toMatchObject({
          ok: false,
          fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN", fault: "system" },
        });
        expect(result, testCase.label).not.toHaveProperty("handlerReject");
        expect(durable, testCase.label).toMatchObject({
          terminal: {
            kind: "failed",
            fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN", fault: "system" },
          },
        });
      }
      expect(JSON.stringify({ result, durable }), testCase.label).not.toContain("hunter2");
      expect(lifecycle.transactAttempt, testCase.label).not.toHaveBeenCalled();
    }
  });

  it("keeps overlapping same-version invocations on their exact image coordinators", async () => {
    const first = await linkedArtifact("echo");
    const second: VersionArtifact = {
      ...first,
      assets: [
        {
          path: "assets/second.css",
          contentType: "text/css",
          bytesBase64: Buffer.from("second", "utf8").toString("base64"),
          contentId: hashCanonicalId("b3:", Buffer.from("second")),
        },
      ],
    };
    const callable = operationContract(first);
    const firstSelected = await selectedArtifact(first);
    const secondSelected = await selectedArtifact(second);
    const backing = memoryJournal();
    const lifecycle = lifecycleWithoutAttempt(backing);
    const events: string[] = [];
    const transactionA = applicationTransaction();
    const transactionB = applicationTransaction();
    const authorityA = applicationAuthority(backing, {
      transaction: transactionA,
      onAttempt(transaction) {
        expect(transaction).toBe(transactionA);
        events.push("attempt:A");
      },
      onWriteIn(transaction) {
        expect(transaction).toBe(transactionA);
        events.push("write:A");
      },
    });
    const authorityB = applicationAuthority(backing, {
      transaction: transactionB,
      onAttempt(transaction) {
        expect(transaction).toBe(transactionB);
        events.push("attempt:B");
      },
      onWriteIn(transaction) {
        expect(transaction).toBe(transactionB);
        events.push("write:B");
      },
    });
    let enterA!: () => void;
    const enteredA = new Promise<void>((resolve) => {
      enterA = resolve;
    });
    let releaseA!: () => void;
    const heldA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const baseServing = fakeServing(first, { selected: firstSelected });
    const serving = {
      ...baseServing,
      applicationTransactionFor(releaseImageId) {
        if (releaseImageId === firstSelected.releaseImageId) return authorityA;
        if (releaseImageId === secondSelected.releaseImageId) return authorityB;
        return undefined;
      },
      async invokeLinked(input) {
        if (input.releaseImageId === firstSelected.releaseImageId) {
          enterA();
          await heldA;
        }
        return { value: input.args[0], meters: { fuelUsed: 0, allocUnits: 0 } };
      },
    } satisfies RuntimeServing & Pick<typeof baseServing, "replace" | "retire">;
    const { runtime } = runtimeFor(first, lifecycle.journal, serving);
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    const firstRun = runtime.invokeWithAmbientAuthority({ ref, args: ["A"] });
    await enteredA;
    serving.replace(second, secondSelected);
    const secondRun = await runtime.invokeWithAmbientAuthority({ ref, args: ["B"] });
    releaseA();
    const completedFirst = await firstRun;

    expect(completedFirst).toMatchObject({
      ok: true,
      outcome: { kind: "succeeded", result: "A" },
    });
    expect(secondRun).toMatchObject({
      ok: true,
      outcome: { kind: "succeeded", result: "B" },
    });
    expect(events).toEqual(["attempt:A", "attempt:B", "write:B", "write:A"]);
    expect(lifecycle.transactAttempt).not.toHaveBeenCalled();
  });

  it("validates and replays native FormData through the durable operation runtime", async () => {
    const artifact = await linkedArtifact(
      "saveForm",
      'export async function saveForm(form: FormData): Promise<string> { "use server"; return "unused"; }',
    );
    const callable = operationContract(artifact);
    let received: unknown;
    const serving = await admittedServing(artifact, async ({ args }) => {
      received = args[0];
      return {
        value: (args[0] as FormData).get("title"),
        meters: { fuelUsed: 0, allocUnits: 0 },
      };
    });
    const { runtime } = runtimeFor(artifact, memoryJournal(), serving);
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });
    const form = new FormData();
    form.append("title", "first");
    form.append("title", "second");

    const result = await runtime.invokeWithAmbientAuthority({ ref, args: [form] });

    expect(result).toMatchObject({
      ok: true,
      outcome: { kind: "succeeded", result: "first" },
    });
    expect(received).toBeInstanceOf(FormData);
    expect(received).not.toBe(form);
    expect([...(received as FormData)]).toEqual([
      ["title", "first"],
      ["title", "second"],
    ]);
  });

  it("NF: the admitted server-operation uses its record's interpreted entry", async () => {
    const artifact = await linkedArtifact("echo");
    const callable = operationContract(artifact);
    const admitted = operationCatalogFor(artifact).get(
      callableIdentityKey({ callableId: callable.callableId, version: callable.version }),
    );
    const { runtime } = runtimeFor(artifact, memoryJournal(), await admittedServing(artifact));
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    expect(admitted?.execution.vehicle).toBe("interpreted-rpc-shell");
    expect(artifact.routes).toEqual([]);
    expect(interpretedRouteOf(artifact, "echo").handler).toMatchObject({
      kind: "nf",
      partitionId: "nf",
      entryId: "app/linked.tsx#echo",
      id: expect.stringMatching(/^nf:decl:echo@/u),
    });
    await expect(
      runtime.invokeWithAmbientAuthority({ ref, args: ["retained"] }),
    ).resolves.toMatchObject({
      ok: true,
      outcome: { kind: "succeeded", result: "retained" },
    });
  });

  it("normalizes a coded linked-worker failure as a durable HandlerReject", async () => {
    const artifact = await linkedArtifact("echo");
    const callable = operationContract(artifact);
    const workerFailure = Object.assign(new Error("validation failed"), {
      code: "KST_UNCAUGHT_THROW",
      fault: "user" as const,
      thrown: "Error: validation failed",
      repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
      linkedMeters: { fuelUsed: 17, allocUnits: 23 },
    });
    const serving = await admittedServing(artifact, async () => {
      throw workerFailure;
    });
    const journal = memoryJournal();
    const { runtime } = runtimeFor(artifact, journal, serving);
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    const result = await runtime.invokeWithAmbientAuthority({
      ref,
      args: ["rejected"],
    });

    expect(result).toMatchObject({
      ok: false,
      invocationId: "inv:runtime:1",
      handlerReject: {
        code: "KST_UNCAUGHT_THROW",
        fault: "user",
        thrown: "Error: validation failed",
        repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
      },
    });
    expect(await journal.get(mintInvocationId("inv:runtime:1"))).toMatchObject({
      terminal: {
        kind: "rejected",
        reject: {
          code: "KST_UNCAUGHT_THROW",
          fault: "user",
          thrown: "Error: validation failed",
          repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
        },
      },
    });
  });

  it("builds the catalog once per version and drops it from the host retirement hook", async () => {
    const base = await linkedArtifact("echo");
    const callable = operationContract(base);
    const selected = await selectedArtifact(base);
    let reads = 0;
    const artifact = {
      ...base,
      get serverOperations() {
        reads += 1;
        return base.serverOperations;
      },
    } as VersionArtifact;
    const serving = fakeServing(artifact, { selected, invokeLinked });
    const { runtime } = runtimeFor(artifact, memoryJournal(), serving);
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    expect((await runtime.invokeWithAmbientAuthority({ ref, args: ["one"] })).ok).toBe(true);
    expect((await runtime.invokeWithAmbientAuthority({ ref, args: ["two"] })).ok).toBe(true);
    expect(reads).toBe(2);

    serving.retire(artifact.v, selected.releaseImageId);
    expect((await runtime.invokeWithAmbientAuthority({ ref, args: ["three"] })).ok).toBe(true);
    expect(reads).toBe(4);
  });

  it("keeps same-v operation caches isolated by exact ReleaseImageId while the prior image drains", async () => {
    const base = await linkedArtifact("echo");
    const callable = operationContract(base);
    let firstReads = 0;
    let secondReads = 0;
    const secondBase: VersionArtifact = {
      ...base,
      assets: [
        {
          path: "assets/cache-generation.css",
          contentType: "text/css",
          bytesBase64: Buffer.from("second", "utf8").toString("base64"),
          contentId: hashCanonicalId("b3:", Buffer.from("second")),
        },
      ],
    };
    const firstSelected = await selectedArtifact(base);
    const secondSelected = await selectedArtifact(secondBase);
    const first = {
      ...base,
      get serverOperations() {
        firstReads += 1;
        return base.serverOperations;
      },
    } as VersionArtifact;
    const second = {
      ...secondBase,
      get serverOperations() {
        secondReads += 1;
        return base.serverOperations;
      },
    } as VersionArtifact;
    const serving = fakeServing(first, {
      selected: firstSelected,
      invokeLinked,
    });
    const { runtime } = runtimeFor(first, memoryJournal(), serving);
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    expect((await runtime.invokeWithAmbientAuthority({ ref, args: ["A"] })).ok).toBe(true);
    serving.replace(second, secondSelected);
    expect((await runtime.invokeWithAmbientAuthority({ ref, args: ["B"] })).ok).toBe(true);
    expect([firstReads, secondReads]).toEqual([2, 2]);

    serving.retire(first.v, firstSelected.releaseImageId);
    expect((await runtime.invokeWithAmbientAuthority({ ref, args: ["B2"] })).ok).toBe(true);
    expect(secondReads).toBe(2);
  });

  it("settles an authored result-union alternative as succeeded with no diagnostic", async () => {
    const artifact = await linkedArtifact(
      "findTodo",
      `export async function findTodo(value: string): Promise<
  { ok: false; reason: "not-found" } | { ok: true; value: string }
> {
  "use server";
  return { ok: false, reason: "not-found" };
}
`,
    );
    const callable = operationContract(artifact);
    const journal = memoryJournal();
    const { runtime } = runtimeFor(artifact, journal, await admittedServing(artifact));
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    const result = await runtime.invokeWithAmbientAuthority({ ref, args: ["missing"] });

    expect(result).toMatchObject({
      ok: true,
      outcome: {
        kind: "succeeded",
        result: { ok: false, reason: "not-found" },
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/KST_[A-Z0-9_]+/u);
    if (!result.ok) throw new Error("expected success");
    expect((await journal.get(result.invocationId))?.terminal).toMatchObject({
      kind: "succeeded",
    });
  });

  it("refuses a declarationId that is not an executable body as KST_SERVER_TRANSPORT_UNAVAILABLE before acceptance and never falls back to a route", async () => {
    const callable = contract("broken", "v1");
    const artifact = await artifactWithOperation(
      "export const marker = 1; export function broken(args) { return args[0]; }",
      "broken",
      callable,
      "non-function",
      true,
    );
    const { runtime, journal } = runtimeFor(artifact);
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    const result = await runtime.invokeWithAmbientAuthority({ ref, args: ["secret"] });

    expect(result).toMatchObject({
      ok: false,
      fault: {
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        repair: {
          id: "retry-after",
          params: { phase: "pre-accept" },
        },
      },
    });
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(await journal.get(mintInvocationId("inv:runtime:1"))).toBeUndefined();
  });

  it("preserves a client envelope refusal as KST_SERVER_OPERATION_IDENTITY_REFUSED and accepts nothing durable", async () => {
    const callable = contract("echo", "v1");
    const artifact = await artifactWithOperation(
      "function echo(args) { return args[0]; }",
      "echo",
      callable,
    );
    const { runtime, journal } = runtimeFor(artifact);
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    const result = await runtime.invokeWithAmbientAuthority({
      ref,
      args: ["value"],
      owner: { ownerId: "owner:request" },
    });

    expect(result).toMatchObject({
      ok: false,
      refusal: {
        code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
        fault: "user",
        repair: {
          id: "use-opaque-operation-ref",
          params: { reason: "envelope-attachment-material" },
        },
      },
    });
    expect(await journal.get(mintInvocationId("inv:runtime:1"))).toBeUndefined();
  });

  it("returns KST_SERVER_TRANSPORT_UNAVAILABLE when the host session store cannot mint trusted context, before acceptance", async () => {
    const callable = contract("echo", "v1");
    const artifact = await artifactWithOperation(
      "function echo(args) { return args[0]; }",
      "echo",
      callable,
    );
    const serving = fakeServing(artifact);
    const journal = memoryJournal();
    const runtime = createServerOperationRuntime({
      tenantId: "tenant:host",
      serving,
      sessionStore: {
        currentSession: async () => undefined,
      },
      invocationStore: {
        currentHandle: async () => HANDLE,
      },
      journal,
      budgets: BUDGETS,
      mintInvocationId: idMinter(),
    });
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    const result = await runtime.invokeWithAmbientAuthority({ ref, args: ["value"] });

    expect(result).toMatchObject({
      ok: false,
      fault: {
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        repair: {
          id: "retry-after",
          params: { phase: "pre-accept" },
        },
      },
    });
    expect(await journal.get(mintInvocationId("inv:runtime:1"))).toBeUndefined();
  });

  it("fails closed when an untyped caller omits explicit authority instead of reading the ambient handle", async () => {
    const callable = contract("echo", "v1");
    const artifact = await artifactWithOperation(
      "function echo(args) { return args[0]; }",
      "echo",
      callable,
    );
    const currentSession = vi.fn(async () => SESSION);
    const currentHandle = vi.fn(async () => HANDLE);
    const runtime = createServerOperationRuntime({
      tenantId: "tenant:host",
      serving: fakeServing(artifact),
      sessionStore: { currentSession },
      invocationStore: { currentHandle },
      journal: memoryJournal(),
      budgets: BUDGETS,
      mintInvocationId: idMinter(),
    });
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });
    const bodyOnlyInvoke = runtime.invoke as unknown as (
      body: unknown,
    ) => Promise<Awaited<ReturnType<typeof runtime.invoke>>>;

    const result = await bodyOnlyInvoke({ ref, args: ["value"] });

    expect(result).toMatchObject({
      ok: false,
      fault: {
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        repair: {
          id: "retry-after",
          params: { phase: "pre-accept" },
        },
      },
    });
    expect(currentSession).not.toHaveBeenCalled();
    expect(currentHandle).not.toHaveBeenCalled();
  });

  it("refuses a wrong-vehicle contract before coordinator publication or durable acceptance", async () => {
    const admitted = contract("echo", "v1");
    const wrongVehicle = {
      ...admitted,
      execution: {
        ...admitted.execution,
        vehicle: "compiled",
      },
    } as unknown as ServerCallableContract;
    const artifact = await artifactWithOperation(
      "function echo(args) { return args[0]; }",
      "echo",
      wrongVehicle,
    );
    const { runtime, journal } = runtimeFor(artifact);
    const ref = mintServerFunctionRef({
      callableId: admitted.callableId,
      version: admitted.version,
    });

    const result = await runtime.invokeWithAmbientAuthority({ ref, args: ["value"] });

    expect(result).toMatchObject({
      ok: false,
      fault: {
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        repair: {
          id: "retry-after",
          params: { phase: "pre-accept" },
        },
      },
    });
    expect(await journal.get(mintInvocationId("inv:runtime:1"))).toBeUndefined();
  });

  it("uses the accepted contract snapshot as the coordinator-only result-publication contract", async () => {
    const artifact = await linkedArtifact("wrongResult");
    const callable = operationContract(artifact);
    const journal = memoryJournal();
    const baseServing = await admittedServing(artifact);
    const serving: RuntimeServing = {
      ...baseServing,
      applicationTransactionFor: () => applicationAuthority(journal),
    };
    const runtime = createServerOperationRuntime({
      tenantId: "tenant:host",
      serving,
      sessionStore: {
        currentSession: async () => SESSION,
      },
      invocationStore: {
        currentHandle: async () => HANDLE,
      },
      journal,
      budgets: BUDGETS,
      mintInvocationId: () => {
        // The transport snapshots before minting. Mutating the admitted catalog
        // here distinguishes that accepted snapshot from a later catalog read.
        (
          callable as unknown as {
            result: ServerCallableContract["result"];
          }
        ).result = { kind: "number" };
        return mintInvocationId("inv:runtime:1");
      },
      nowSource: () => 1_234,
    });
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });

    const result = await runtime.invokeWithAmbientAuthority({ ref, args: ["value"] });

    const reject = {
      code: "KST_SERVER_RESULT_NOT_TRANSPORTABLE",
      fault: "user",
      repair: { id: "return-plain-data", params: { path: "result", type: "symbol" } },
    };
    expect(result).toMatchObject({
      ok: false,
      invocationId: "inv:runtime:1",
      handlerReject: reject,
    });
    expect(callable.result).toEqual({ kind: "number" });
    expect((await journal.get(mintInvocationId("inv:runtime:1")))?.terminal).toMatchObject({
      kind: "rejected",
      reject,
    });
  });

  it("drives invoke and refuses request attachment fields without reading them into trusted context", async () => {
    const callable = contract("echo", "v1");
    const artifact = await artifactWithOperation(
      "function echo(args) { return args[0]; }",
      "echo",
      callable,
    );
    const journal = memoryJournal();
    const serving: RuntimeServing = {
      ...fakeServing(artifact),
      applicationTransactionFor: () => applicationAuthority(journal),
    };
    const currentSession = vi.fn(async () => SESSION);
    const currentHandle = vi.fn(async () => HANDLE);
    const runtime = createServerOperationRuntime({
      tenantId: "tenant:host",
      serving,
      sessionStore: { currentSession },
      invocationStore: { currentHandle },
      journal,
      budgets: BUDGETS,
      mintInvocationId: idMinter(),
    });
    const ref = mintServerFunctionRef({
      callableId: callable.callableId,
      version: callable.version,
    });
    let forbiddenReads = 0;
    const body: Record<string, unknown> = {
      ref,
      args: ["value"],
    };
    Object.defineProperties(body, {
      session: {
        enumerable: true,
        get() {
          forbiddenReads += 1;
          return { sessionId: "session:request", incarnation: 999 };
        },
      },
      owner: {
        enumerable: true,
        get() {
          forbiddenReads += 1;
          return { ownerId: "owner:request" };
        },
      },
      occurrence: {
        enumerable: true,
        get() {
          forbiddenReads += 1;
          return {
            occurrenceId: "occurrence:request",
            sequence: 999,
          };
        },
      },
    });

    const result = await runtime.invokeWithAmbientAuthority(body);

    expect(result).toMatchObject({
      ok: false,
      refusal: {
        code: "KST_SERVER_OPERATION_INPUT_REFUSED",
        repair: {
          id: "correct-server-operation-input",
          params: { reason: "envelope-accessor" },
        },
      },
    });
    expect(forbiddenReads).toBe(0);
    expect(currentSession).toHaveBeenCalledTimes(1);
    expect(currentHandle).toHaveBeenCalledTimes(1);
    expect(await journal.get(mintInvocationId("inv:runtime:1"))).toBeUndefined();
  });
});
