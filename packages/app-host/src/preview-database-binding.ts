/**
 * The database binding of a server preview's provisional image: its queries read the candidate's
 * shape through temporary views over the saved tables, and every other use of project data or a
 * storage write refuses KST_PREVIEW_BLOCKS_DATA_ACCESS before any statement.
 */
import type { ReleaseImageId } from "@karst/atlas";
import {
  MSG_DATA_KST_PREVIEW_BLOCKS_DATA_ACCESS,
  MSG_ENVIRONMENT_KST_PREVIEW_BLOCKS_DATA_ACCESS,
  MSG_PROGRAM_KST_PREVIEW_BLOCKS_DATA_ACCESS,
  MSG_KST_PREVIEW_BLOCKS_UPLOAD_GRANT,
} from "@karst/server-operation";
import {
  deriveShapeTransition,
  previewShapeLocks,
  previewViews,
  shapeRowRuleDrops,
  type PreviewView,
  type PreviewViewDialect,
  type ShapeRename,
  type ShapeRowRule,
} from "@karst/db/shape";
import type { EntityStatement } from "@karst/nf-core";

import {
  createApplicationDatabaseBindingCache,
  type ApplicationDatabaseBindingCache,
  type ApplicationDatabaseImageBinding,
} from "./application-database-binding.js";
import {
  createApplicationTransactionRunner,
  mapSurface,
  type ApplicationTransaction,
  type ApplicationTransactionRunner,
} from "./application-transaction.js";
import {
  createApplicationWriteStage,
  type ApplicationWriteStage,
} from "./application-write-stage.js";
import type {
  DatabasePort,
  DatabasePreview,
  DatabaseProviderKind,
  DatabaseSession,
} from "./database-port.js";
import type { AuthorizedModulePacket } from "./module-database.js";
import {
  admitChangeCursor,
  changeCursor,
  changeFloor,
  type ChangeCursor,
  type ChangeRead,
} from "@karst/server-operation/query";

import {
  decodeSuccessorCatalog,
  imageShapeSuperseded,
  journalTableNamesOf,
  PROJECT_CHANGE_JOURNAL_ID,
  PROJECT_CHANGE_JOURNAL_INCARNATION,
  successorCatalogStatement,
  type PhysicalChangeJournalHead,
  type PhysicalChangeJournalReader,
} from "./physical-database.js";
import { rememberApplicationDatabaseError } from "./physical-engine.js";
import type { QueryRefreshBindingRegistry } from "./query-refresh-binding.js";
import {
  createQuerySnapshotAssembly,
  type QueryReadUnions,
  type QuerySnapshotAssembly,
} from "./query-snapshot-producer.js";
import {
  createQuerySnapshotRunner,
  type QuerySnapshotOpen,
  type QuerySnapshotRunner,
} from "./query-snapshot.js";

/** What a refused invocation used: the `use` param of KST_PREVIEW_BLOCKS_DATA_ACCESS. */
export type PreviewDataUse = "read" | "write" | "transaction" | "program";

/** KST_PREVIEW_BLOCKS_UPLOAD_GRANT: `grantUpload` while a server preview is in progress; nothing is signed. */
export function previewUploadRefused(): Error {
  return Object.assign(new Error(MSG_KST_PREVIEW_BLOCKS_UPLOAD_GRANT), {
    code: "KST_PREVIEW_BLOCKS_UPLOAD_GRANT" as const,
    fault: "user" as const,
    repair: Object.freeze({
      id: "retry-after" as const,
      params: Object.freeze({ reason: "preview-in-progress" as const }),
    }),
  });
}

/**
 * KST_PREVIEW_BLOCKS_DATA_ACCESS `environment-apply`: a program call, activation or update refused or cancelled because
 * an environment change is updating the program instances in place.
 */
export function environmentApplyInProgress(): Error {
  const error = Object.assign(new Error(MSG_ENVIRONMENT_KST_PREVIEW_BLOCKS_DATA_ACCESS), {
    code: "KST_PREVIEW_BLOCKS_DATA_ACCESS" as const,
    fault: "user" as const,
    repair: Object.freeze({
      id: "retry-after" as const,
      params: Object.freeze({ reason: "environment-apply" as const, use: "program" as const }),
    }),
  });
  // Trusted, so it crosses the Worker and the write stage with its code.
  rememberApplicationDatabaseError(error, error);
  return error;
}

/** KST_PREVIEW_BLOCKS_DATA_ACCESS: refused before any statement because a server preview is in progress. */
export function previewInProgress(use: PreviewDataUse): Error {
  const error = Object.assign(
    new Error(
      use === "program"
        ? MSG_PROGRAM_KST_PREVIEW_BLOCKS_DATA_ACCESS
        : MSG_DATA_KST_PREVIEW_BLOCKS_DATA_ACCESS,
    ),
    {
      code: "KST_PREVIEW_BLOCKS_DATA_ACCESS" as const,
      fault: "user" as const,
      repair: Object.freeze({
        id: "retry-after" as const,
        params: Object.freeze({ reason: "preview-in-progress" as const, use }),
      }),
    },
  );
  // Trusted, so it crosses the Worker and the write stage with its code.
  rememberApplicationDatabaseError(error, error);
  return error;
}

/**
 * The facet methods a preview invocation may call: its result and request record, which write
 * Karst tables only, and a status read that runs no statement. Every other method refuses, a
 * method added later included.
 */
const ALLOWED_FACET_METHODS = new Set([
  "request.append",
  "request.appendSuccess",
  "invocation.transactAttempt",
  "project.transactionAborted",
]);

const FACET_METHOD_USE: Readonly<Record<string, PreviewDataUse>> = Object.freeze({
  "project.selectById": "read",
  "project.selectByIdForUpdate": "read",
  "project.readable": "read",
  "project.insert": "write",
  "project.update": "write",
  "project.delete": "write",
  "project.operationSavepoint": "transaction",
  "storage.lookupObject": "read",
  "storage.lookupRefs": "read",
  "storage.executeWriteBatch": "write",
});

function facetMethodUse(key: string, args: readonly unknown[]): PreviewDataUse {
  if (key === "project.executeAuthorized") {
    const packet = args[0] as Partial<AuthorizedModulePacket> | undefined;
    return (packet?.reach?.writes.length ?? 0) > 0 ? "write" : "read";
  }
  return FACET_METHOD_USE[key] ?? "write";
}

/** Each refusing surface, and the runner's transaction it stands for. */
const REFUSING_TRANSACTIONS = new WeakMap<ApplicationTransaction, ApplicationTransaction>();

function refusingTransaction(transaction: ApplicationTransaction): ApplicationTransaction {
  const surface = mapSurface(transaction, (facet, name, method) => {
    const key = `${facet}.${name}`;
    return ALLOWED_FACET_METHODS.has(key)
      ? method
      : async (...args: unknown[]) => {
          throw previewInProgress(facetMethodUse(key, args));
        };
  });
  REFUSING_TRANSACTIONS.set(surface, transaction);
  return surface;
}

function refusingRunner(inner: ApplicationTransactionRunner): ApplicationTransactionRunner {
  return Object.freeze({
    ...(inner.moduleAuthority === undefined ? {} : { moduleAuthority: inner.moduleAuthority }),
    transaction: <T>(callback: (transaction: ApplicationTransaction) => T | Promise<T>) =>
      inner.transaction((transaction) => callback(refusingTransaction(transaction))),
    transactInvocationAttempt: (
      ...[invocationId, fence, work]: Parameters<
        ApplicationTransactionRunner["transactInvocationAttempt"]
      >
    ) =>
      inner.transactInvocationAttempt(invocationId, fence, (transaction) =>
        work(refusingTransaction(transaction)),
      ),
  });
}

/** A packet with rows to write refuses; a request record alone passes. */
function refuseStagedWrites(ops: Parameters<ApplicationWriteStage["prepare"]>[0]): void {
  // A malformed packet is the inner stage's fault to report.
  if (Array.isArray(ops) && ops.length > 0) throw previewInProgress("write");
}

function refusingWriteStage(inner: ApplicationWriteStage): ApplicationWriteStage {
  return Object.freeze({
    prepare(...[ops, record]: Parameters<ApplicationWriteStage["prepare"]>) {
      refuseStagedWrites(ops);
      return inner.prepare(ops, record);
    },
    // A prepared packet of this stage holds only a request record.
    writeIn: (...[transaction, prepared]: Parameters<ApplicationWriteStage["writeIn"]>) =>
      inner.writeIn(REFUSING_TRANSACTIONS.get(transaction) ?? transaction, prepared),
    async writeRowsIn(): Promise<never> {
      throw previewInProgress("write");
    },
    async write(...[ops, record]: Parameters<ApplicationWriteStage["write"]>) {
      refuseStagedWrites(ops);
      return inner.write(ops, record);
    },
  });
}

/** The catalog a preview's views were generated from, as `successorCatalogSql` reads it. */
interface CatalogRead {
  /** Whether the Karst activation table exists; `successorCatalogSql` fails without it. */
  readonly present: boolean;
  /** The latest accepted activation row as JSON text, `[]` when there is none. */
  readonly latest: string;
  /** The latest row, the roster and the retained rows, as JSON text. */
  readonly fingerprint: string;
  readonly rows: readonly unknown[] | undefined;
}

const ABSENT: CatalogRead = Object.freeze({
  present: false,
  latest: "[]",
  fingerprint: "absent",
  rows: undefined,
});

function activationTableProbe(provider: DatabaseProviderKind): string {
  return provider === "sqlite"
    ? `select exists (select 1 from sqlite_schema where type = 'table' and name = 'karst_version_activations') as "present"`
    : `select to_regclass('karst.version_activations') is not null as "present"`;
}

async function readCatalog(
  session: DatabaseSession,
  provider: DatabaseProviderKind,
  tenantId: string,
  acceptedRecordId: string,
  present: boolean,
): Promise<CatalogRead> {
  if (!present) {
    const probe = await session.execute({
      sql: activationTableProbe(provider),
      params: [],
      result: "rows",
      rowMode: "object",
    });
    const cell = (probe.rows[0] as { readonly present?: unknown } | undefined)?.present;
    if (cell !== true && Number(cell) !== 1) return ABSENT;
  }
  const { rows } = await session.execute(
    successorCatalogStatement(provider, tenantId, acceptedRecordId),
  );
  const cell = (rows[0] as { readonly catalog?: unknown } | undefined)?.catalog;
  let parsed: Readonly<Record<string, unknown>> | undefined;
  try {
    parsed = typeof cell === "string" ? JSON.parse(cell) : undefined;
  } catch {
    parsed = undefined;
  }
  // A malformed answer faults in the decoder.
  if (parsed === undefined) await decodeSuccessorCatalog(provider, tenantId, rows);
  const part = (name: string) => JSON.stringify(parsed?.[name] ?? null);
  return Object.freeze({
    present: true,
    latest: part("latest"),
    fingerprint: JSON.stringify([
      part("latest"),
      part("roster"),
      part("retainedFields"),
      part("retainedEntities"),
    ]),
    rows,
  });
}

function changeJournalProbe(provider: DatabaseProviderKind): string {
  return provider === "sqlite"
    ? `select exists (select 1 from sqlite_schema where type = 'table' and name = 'karst_change_stream_heads') as "present"`
    : `select to_regclass('karst.change_stream_heads') is not null as "present"`;
}

/** The project journal before anything initialized it: what its initialization would write. */
const UNINITIALIZED_HEAD: PhysicalChangeJournalHead = Object.freeze({
  head: changeCursor(PROJECT_CHANGE_JOURNAL_INCARNATION, "0"),
  floor: changeFloor(PROJECT_CHANGE_JOURNAL_INCARNATION, "0"),
});

/** A scan of {@link UNINITIALIZED_HEAD}, as `scanChangeFacts` reads a journal with no facts. */
function uninitializedScan(after: ChangeCursor | undefined): ChangeRead {
  const { head, floor } = UNINITIALIZED_HEAD;
  const full = (reason: Extract<ChangeRead, { type: "full-snapshot" }>["reason"]): ChangeRead =>
    Object.freeze({ type: "full-snapshot", reason, head, floor });
  if (after === undefined) return full("initial");
  const admitted = admitChangeCursor(after);
  if (admitted === undefined) return full("malformed");
  if (admitted.streamId !== head.streamId) return full("stream-mismatch");
  if (admitted.position !== head.position) return full("gap");
  return Object.freeze({ type: "incremental", head, floor, groups: Object.freeze([]) });
}

function journalUninitialized(error: unknown): boolean {
  return (
    (error as { readonly repair?: { readonly params?: { readonly reason?: unknown } } } | null)
      ?.repair?.params?.reason === "change-journal-uninitialized"
  );
}

/**
 * The project change journal a preview reads, never writes. Before a shape activation creates its
 * tables, or before anything initialized its head row, it reads as the journal's initialization
 * would leave it: head and floor 0 of {@link PROJECT_CHANGE_JOURNAL_INCARNATION}, no facts. The
 * preview's bootstrap is a read of that head, so it creates no table, row or file.
 *
 * A cursor minted from that head stays exact once the real journal exists. Its head row is created
 * at 0 of the same incarnation and every write's facts take the positions after it, so a scan from
 * 0 finds each of them (past compaction, a full snapshot); another incarnation answers
 * `stream-mismatch`. Whether the tables exist is decided per snapshot: by the preview
 * transaction's check, in its snapshot, or by one statement just before a plain snapshot opens. A
 * plain snapshot opened just after an activation created them reads the uninitialized journal, and
 * its binding finds the activation's facts at its next scan. Once seen the tables never disappear,
 * so no later snapshot probes.
 */
function previewChangeJournal(port: DatabasePort, provider: DatabaseProviderKind) {
  const probe = Object.freeze({
    sql: changeJournalProbe(provider),
    params: Object.freeze([]),
    result: "rows" as const,
    rowMode: "object" as const,
  });
  let seen = false;
  const presentIn = (rows: readonly unknown[]): boolean => {
    const cell = (rows[0] as { readonly present?: unknown } | undefined)?.present;
    seen ||= cell === true || Number(cell) === 1;
    return seen;
  };
  /** Whether the journal tables exist in each snapshot's session. */
  const present = new WeakMap<DatabaseSession, boolean>();
  const presentFor = (session: DatabaseSession): boolean => {
    const here = present.get(session);
    if (here === undefined) throw new Error("a preview journal read outside its snapshot");
    return here;
  };
  return Object.freeze({
    /** In a preview transaction's check, on the check's own session in the same snapshot. */
    probe: async (session: DatabaseSession): Promise<boolean> =>
      seen || presentIn((await session.execute(probe)).rows),
    /** A plain snapshot whose journal reads see the tables as they were just before it opened. */
    open: (async (callback, signal) => {
      const here = seen || presentIn((await port.readStatement(probe)).rows);
      return port.readSnapshot((session) => {
        present.set(session, here);
        return callback(session);
      }, signal);
    }) as QuerySnapshotOpen,
    bind: (session: DatabaseSession, here: boolean): void => {
      present.set(session, here);
    },
    journal: (
      session: DatabaseSession,
      physical: PhysicalChangeJournalReader,
    ): PhysicalChangeJournalReader =>
      Object.freeze({
        async readChangeJournalHead(
          ...args: Parameters<PhysicalChangeJournalReader["readChangeJournalHead"]>
        ) {
          if (args[0] !== PROJECT_CHANGE_JOURNAL_ID) return physical.readChangeJournalHead(...args);
          if (!presentFor(session)) return UNINITIALIZED_HEAD;
          try {
            // Raised after its select returned no row: the transaction is intact.
            return await physical.readChangeJournalHead(...args);
          } catch (error) {
            if (journalUninitialized(error)) return UNINITIALIZED_HEAD;
            throw error;
          }
        },
        async scanChangeFacts(...args: Parameters<PhysicalChangeJournalReader["scanChangeFacts"]>) {
          if (args[0] !== PROJECT_CHANGE_JOURNAL_ID) return physical.scanChangeFacts(...args);
          if (!presentFor(session)) return uninitializedScan(args[1]);
          try {
            return await physical.scanChangeFacts(...args);
          } catch (error) {
            if (journalUninitialized(error)) return uninitializedScan(args[1]);
            throw error;
          }
        },
      }),
  });
}

/** What one preview transaction opens with, derived once per catalog read. */
interface PreviewInputs {
  readonly catalog: CatalogRead;
  readonly shapeLocks: readonly string[];
  readonly temporary: readonly string[];
  /** A stored ref's saved entity name, as the candidate names it. */
  readonly renamedEntities: ReadonlyMap<string, string>;
  /** The journal tables the views present. */
  readonly presented: ReadonlySet<string>;
}

/** The check found only the registry or retained rows changed: run once more with new inputs. */
const REDERIVED = Object.freeze({ kind: "preview-inputs-rederived" as const });

const REFUSED_TRANSITIONS = new Set([
  "KST_FIELD_TYPE_CHANGE_UNSUPPORTED",
  "KST_RETAINED_FIELD_COLLISION",
  "KST_SHAPE_ROW_RULE_INVALID",
]);

/**
 * A transition or row rule the save would refuse, or a default no view can print (`previewViews`,
 * KST_DATABASE_EXECUTION_FAILED).
 */
function heldCandidate(error: unknown): error is Error & { readonly code: string } {
  const { code, repair } = (error ?? {}) as {
    readonly code?: unknown;
    readonly repair?: { readonly params?: { readonly reason?: unknown } };
  };
  return (
    (typeof code === "string" && REFUSED_TRANSITIONS.has(code)) ||
    (code === "KST_DATABASE_EXECUTION_FAILED" && repair?.params?.reason === "default-not-prepared")
  );
}

export interface PreviewDatabaseBindingInput {
  readonly port: DatabasePort;
  readonly tenantId: string;
  /** The image the preview reads under: its declarations and the accepted record it activated. */
  readonly saved: {
    readonly entities: readonly EntityStatement[];
    readonly acceptedRecordId: string;
  };
  readonly candidate: {
    /** The key its image binding is cached under (a host's provisional key). */
    readonly releaseImageId: ReleaseImageId;
    readonly entities: readonly EntityStatement[];
    readonly serverTableEntities: Readonly<Record<string, string>> | undefined;
  };
  /**
   * The candidate's declared and answered renames, and its answered row rules, as activation takes
   * them. Kept for the binding's life: a re-derivation after a cleanup lowers them again, and a rule
   * whose misfit the cleanup removed is skipped.
   */
  readonly renames?: readonly ShapeRename[];
  readonly rowRules?: readonly ShapeRowRule[];
  /** Passed to `createQuerySnapshotAssembly`. */
  readonly assembly?: {
    readonly registry?: QueryRefreshBindingRegistry;
    readonly pollIntervalMs?: number;
    readonly disconnectGraceMs?: number;
    readonly retryDelayMs?: number;
    readonly readUnions?: () => QueryReadUnions;
  };
  /**
   * Whether the host runs an activation: a query snapshot whose turn on the connection comes while
   * it does refuses KST_SHAPE_CHANGED_DURING_WRITE before `BEGIN`.
   */
  readonly activating?: () => boolean;
  /** Where the candidate's image binding is cached; a fresh cache by default. */
  readonly bindings?: ApplicationDatabaseBindingCache;
  /** @internal Test seam: replaces the generated views. */
  readonly views?: (generated: readonly PreviewView[]) => readonly PreviewView[];
}

export interface PreviewDatabaseBinding {
  readonly preview: true;
  /** The candidate's projection and packet authority, bound to no image shapes. */
  readonly image: ApplicationDatabaseImageBinding;
  /** Each snapshot is one preview transaction over the candidate's views. */
  readonly queryRunner: QuerySnapshotRunner;
  /** Produce and refresh re-reads through `queryRunner`; journal scans through a plain snapshot. */
  readonly queryAssembly: QuerySnapshotAssembly;
  readonly runner: ApplicationTransactionRunner;
  readonly writeStage: ApplicationWriteStage;
  /** A stored ref's saved entity name, as the candidate names it. */
  readonly storageEntity: (entity: string) => string;
  /** What the next preview transaction locks and creates. */
  readonly inputs: () => Pick<DatabasePreview, "shapeLocks" | "temporary">;
  /** The journal tables the current views present (`readDependencyOf`'s names under the key). */
  readonly presented: () => ReadonlySet<string>;
  /** The journal table of a renamed entity, its saved table; undefined for any other. */
  readonly journalTable: (entity: string) => string | undefined;
  /** How often a check re-derived the inputs after a cleanup. */
  readonly rederivations: () => number;
}

export type PreviewDatabaseBindingResult =
  | { readonly ok: true; readonly binding: PreviewDatabaseBinding }
  /**
   * KST_FIELD_TYPE_CHANGE_UNSUPPORTED, KST_RETAINED_FIELD_COLLISION or KST_SHAPE_ROW_RULE_INVALID (the save would refuse this transition or a rule's value) or
   * KST_DATABASE_EXECUTION_FAILED `default-not-prepared` (a default no view can print): the caller holds the candidate.
   */
  | { readonly ok: false; readonly refusal: Error & { readonly code: string } };

/**
 * Bind a candidate for preview. Reads the saved catalog once and derives the transition as
 * activation does; KST_SHAPE_CHANGED_DURING_WRITE when the latest accepted activation is no longer the saved image's.
 */
export async function createPreviewDatabaseBinding(
  input: PreviewDatabaseBindingInput,
): Promise<PreviewDatabaseBindingResult> {
  const { port, tenantId } = input;
  const provider = port.provider ?? "pg";
  const { acceptedRecordId } = input.saved;
  const image = (input.bindings ?? createApplicationDatabaseBindingCache()).getOrCreate({
    releaseImageId: input.candidate.releaseImageId,
    entities: input.candidate.entities,
    serverTableEntities: input.candidate.serverTableEntities,
  });
  const target = Object.values(image.projection.validators);
  const journalTables = journalTableNamesOf(image.projection);
  const dropRetained = shapeRowRuleDrops(input.rowRules ?? []);
  // A SQLite project's first preview loads the SQLite dialect; a Postgres host never loads it.
  const dialect: PreviewViewDialect =
    provider === "sqlite"
      ? {
          engine: "sqlite",
          sqliteTablesOf: (await import("@karst/db/collection-dialect-sqlite")).sqliteTablesOf,
        }
      : { engine: "postgres" };

  const derive = async (catalog: CatalogRead): Promise<PreviewInputs> => {
    const decoded =
      catalog.rows === undefined
        ? undefined
        : await decodeSuccessorCatalog(provider, tenantId, catalog.rows);
    // No accepted activation (or no Karst tables): every entity is new, nothing is retained.
    const prior = decoded === undefined || decoded.latest === null ? undefined : decoded;
    if (
      prior !== undefined &&
      prior.latest.acceptedSelector.acceptedRecordId !== acceptedRecordId
    ) {
      throw imageShapeSuperseded();
    }
    const transition = deriveShapeTransition({
      prior: prior === undefined ? [] : input.saved.entities,
      retained: prior?.retained ?? [],
      retainedEntities: prior?.retainedEntities ?? [],
      target,
      dropRetained,
      ...(input.renames === undefined ? {} : { renames: input.renames }),
    });
    const generated = previewViews({
      ...dialect,
      transition,
      target: image.projection,
      ...(input.rowRules === undefined ? {} : { rowRules: input.rowRules }),
    });
    const views = input.views?.(generated) ?? generated;
    const renamedEntities = new Map(
      transition.renames.flatMap((rename) =>
        rename.kind === "entity" ? [[rename.from, rename.to] as const] : [],
      ),
    );
    const savedOf = new Map([...renamedEntities].map(([from, to]) => [to, from] as const));
    return Object.freeze({
      catalog,
      shapeLocks: previewShapeLocks(transition),
      temporary: Object.freeze(views.map((view) => view.sql)),
      renamedEntities,
      presented: new Set(
        views.map(
          (view) =>
            savedOf.get(view.entity)?.toLowerCase() ?? journalTables.get(view.entity) ?? view.table,
        ),
      ),
    });
  };

  let current: PreviewInputs;
  try {
    current = await derive(
      await port.readSnapshot((session) =>
        readCatalog(session, provider, tenantId, acceptedRecordId, false),
      ),
    );
  } catch (error) {
    if (heldCandidate(error)) return Object.freeze({ ok: false, refusal: error });
    throw error;
  }
  let rederivations = 0;

  /**
   * One statement, no lock. A save landed (the latest activation moved): KST_SHAPE_CHANGED_DURING_WRITE. A cleanup moved
   * only the registry or retained rows: derive again from this read and run the read once more,
   * since this transaction's views are already fixed; a second mismatch is KST_SHAPE_CHANGED_DURING_WRITE.
   */
  const checkOf =
    (inputs: PreviewInputs, rerun: boolean) =>
    async (session: DatabaseSession): Promise<void> => {
      const read = await readCatalog(
        session,
        provider,
        tenantId,
        acceptedRecordId,
        inputs.catalog.present,
      );
      if (read.latest !== inputs.catalog.latest) throw imageShapeSuperseded();
      if (read.fingerprint === inputs.catalog.fingerprint) return;
      if (rerun) throw imageShapeSuperseded();
      current = await derive(read);
      rederivations += 1;
      throw REDERIVED;
    };

  const journal = previewChangeJournal(port, provider);
  const open: QuerySnapshotOpen = (callback, signal) => {
    const run = async <T>(
      callback: (session: DatabaseSession, metadata: DatabaseSession) => T | Promise<T>,
      rerun: boolean,
    ): Promise<T> => {
      const inputs = current;
      let journalPresent = false;
      try {
        return await port.previewSnapshot(
          {
            shapeLocks: inputs.shapeLocks,
            // A save's activation is landing: the read would hold a one-connection database
            // ahead of its shape commit, and that commit refuses it.
            opening: () => {
              if (input.activating?.() === true) throw imageShapeSuperseded();
            },
            check: async (session) => {
              await checkOf(inputs, rerun)(session);
              journalPresent = await journal.probe(session);
            },
            temporary: inputs.temporary,
          },
          // The views are made at the first statement on `session`: a request that reads only
          // Karst's own tables, through `metadata`, makes none.
          (session, metadata) => {
            journal.bind(session, journalPresent);
            return callback(session, metadata);
          },
          signal,
        );
      } catch (error) {
        if (error === REDERIVED && !rerun) return run(callback, true);
        throw error;
      }
    };
    return run(callback, false);
  };

  const storageEntity = (entity: string): string => current.renamedEntities.get(entity) ?? entity;
  // The renames are this binding's inputs, so a re-derivation keeps them.
  const savedEntityOf = new Map(
    [...current.renamedEntities].map(([from, to]) => [to, from] as const),
  );
  // The change journal is a Karst table no view shadows: scans and the bootstrap read it in a
  // plain snapshot, and the bootstrap only reads (`previewChangeJournal`).
  const journalRunner = createQuerySnapshotRunner(port, image.snapshotBinder, {
    open: journal.open,
    journal: journal.journal,
  });
  const queryRunner = createQuerySnapshotRunner(port, image.snapshotBinder, {
    open,
    storageEntity,
    journal: journal.journal,
    initialize: () =>
      journalRunner.snapshot((snapshot) =>
        snapshot.journal.readChangeJournalHead(PROJECT_CHANGE_JOURNAL_ID),
      ),
  });
  const assembly = input.assembly ?? {};
  // A renamed entity's rows are still written to, and journaled under, its saved table, whose
  // name is the saved entity's in lower case (`projectShape`'s table).
  const journalTable = (entity: string): string | undefined =>
    savedEntityOf.get(entity)?.toLowerCase();
  const queryAssembly = createQuerySnapshotAssembly(
    queryRunner,
    image,
    assembly.registry,
    assembly.pollIntervalMs,
    assembly.disconnectGraceMs,
    assembly.retryDelayMs,
    assembly.readUnions,
    journalRunner,
    journalTable,
  );
  return Object.freeze({
    ok: true,
    binding: Object.freeze({
      preview: true,
      image,
      queryRunner,
      queryAssembly,
      runner: refusingRunner(createApplicationTransactionRunner(port, image.binder)),
      writeStage: refusingWriteStage(createApplicationWriteStage(port, image)),
      storageEntity,
      inputs: () => Object.freeze({ shapeLocks: current.shapeLocks, temporary: current.temporary }),
      presented: () => current.presented,
      journalTable,
      rederivations: () => rederivations,
    }),
  });
}
