import { AsyncLocalStorage } from "node:async_hooks";
import type { EntityStatement } from "@karst/nf-core";
import { authoredThrowAnswer, type AuthoredThrowAnswer } from "@karst/nf-core/authored-throw";
import { and, eq, type Column, type Table } from "drizzle-orm";

import { prepareInsertRow } from "./shape/prepare-insert";
import { validate, type ShapeDiagnostic } from "./shape/validate";
import {
  CollectionOperationError,
  installCollectionDatabase,
  prepareCollectionDatabase,
  collectionIncrementSet,
  renderCollectionGuard,
  type CollectionDatabase,
  type CollectionDefinition,
  type CollectionOperationPort,
  type CollectionWrittenRow,
} from "./collection-runtime";
import type { CollectionDialect } from "./collection-dialect";
import type { AccessCaller, AccessContext } from "./collection-access";
import type { CollectionDrizzle } from "./collection-authoring";
import type { StandaloneCollectionSchema } from "./standalone-schema";

/*
 * The exported app's database scopes, commit modes and collection port, shared by its bindings:
 * `standalone-postgres.ts` (`pg`), `standalone-sqlite.ts` (`node:sqlite`) and
 * `standalone-save-at-end.ts` (a store that saves a request's writes at its end). It imports no
 * driver.
 */

/**
 * The code of a statement refused because its transaction already ended in an abort: PostgreSQL's
 * SQLSTATE, which the SQLite binding raises too when SQLite rolled the transaction back itself.
 */
export const TRANSACTION_ABORTED = "25P02";

/** How a handler or server function saves: one transaction, or each collection operation alone. */
export type CommitMode = "transaction" | "autocommit";

export type StandaloneRefusalCode =
  | "KST_STANDALONE_BLOB_WRITE"
  | "KST_STANDALONE_DATABASE_UNAVAILABLE"
  | "KST_CAPABILITY_USED_AFTER_RETURN"
  | "KST_REQUEST_TRANSACTION_ABORTED"
  | "KST_DRIZZLE_TRANSACTION_UNAVAILABLE"
  | "KST_COMMIT_MODE_CONFLICT"
  | "KST_TRANSACTION_WORK_OUTLIVED_CALLBACK"
  | "KST_UNIQUE_FIELD_CONFLICT"
  | "KST_REFERENCE_CONSTRAINT_VIOLATED"
  | "KST_READ_AFTER_UNSAVED_WRITE";
const STANDALONE_REFUSALS: Readonly<
  Record<StandaloneRefusalCode, { readonly reason: string; readonly repair: string }>
> = {
  KST_STANDALONE_BLOB_WRITE: {
    reason: "standalone-blob-unavailable",
    repair: "omit-standalone-blob-value",
  },
  KST_STANDALONE_DATABASE_UNAVAILABLE: {
    reason: "standalone-database-unconfigured",
    repair: "configure-standalone-database",
  },
  KST_CAPABILITY_USED_AFTER_RETURN: {
    reason: "http-capability-lifetime",
    repair: "http-capability-lifetime",
  },
  KST_REQUEST_TRANSACTION_ABORTED: {
    reason: "request-transaction-aborted",
    repair: "isolate-failed-statement",
  },
  KST_DRIZZLE_TRANSACTION_UNAVAILABLE: {
    reason: "request-transaction-nested",
    repair: "remove-request-transaction",
  },
  KST_COMMIT_MODE_CONFLICT: {
    reason: "immediate-inside-transaction",
    repair: "fix-commit-directive",
  },
  KST_TRANSACTION_WORK_OUTLIVED_CALLBACK: {
    reason: "transaction-work-outlived",
    repair: "keep-work-inside-transaction",
  },
  KST_UNIQUE_FIELD_CONFLICT: {
    reason: "unique-field-conflict",
    repair: "deduplicate-values-and-retry",
  },
  KST_REFERENCE_CONSTRAINT_VIOLATED: {
    reason: "reference-rejected",
    repair: "resolve-reference-constraint",
  },
  KST_READ_AFTER_UNSAVED_WRITE: {
    reason: "read-after-unsaved-write",
    repair: "read-before-writing",
  },
};

export class StandaloneDatabaseError extends CollectionOperationError {
  constructor(code: StandaloneRefusalCode, params: Readonly<Record<string, unknown>> = {}) {
    const refusal = STANDALONE_REFUSALS[code];
    super(code, refusal.reason, params, refusal.repair);
    Object.assign(this, {
      repair: {
        id: refusal.repair,
        params:
          code === "KST_STANDALONE_DATABASE_UNAVAILABLE" ? { environment: "DATABASE_URL" } : params,
      },
    });
    Object.defineProperty(this, Symbol.for("solid.SafeError"), { value: true });
  }
}

class ShapeWriteError extends Error {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly field?: string;
  constructor(diagnostic: ShapeDiagnostic) {
    super(diagnostic.message);
    this.code = diagnostic.code;
    this.fault = diagnostic.fault;
    this.field = diagnostic.field;
    Object.defineProperty(this, Symbol.for("solid.SafeError"), { value: true });
  }
}

function validationError(diagnostic: ShapeDiagnostic): ShapeWriteError {
  return new ShapeWriteError(diagnostic);
}

function refuseBlobs(
  entity: EntityStatement,
  data: Readonly<Record<string, unknown>>,
  collection: CollectionDefinition,
): void {
  for (const [field, spec] of Object.entries(entity.fields)) {
    if (spec.type.kind === "blob" && data[field] !== undefined && data[field] !== null) {
      throw new StandaloneDatabaseError("KST_STANDALONE_BLOB_WRITE", {
        collection: collection.key,
        field,
      });
    }
  }
}

/** A Drizzle database whose write builders the port uses; every Drizzle dialect has them. */
// oxlint-disable-next-line typescript/no-explicit-any -- pg and SQLite databases share only the builder shape
export type StandaloneWriter = any;

/** The port's reads and writes; a binding may supply its own through {@link StandalonePortBinding.writes}. */
export type StandaloneWrites = Pick<
  CollectionOperationPort,
  | "query"
  | "insert"
  | "insertMany"
  | "update"
  | "remove"
  | "pendingRow"
  | "checkAtSave"
  | "holdAtSave"
>;

/** What a binding's own writes reuse from the port: its tables and its write preparation. */
export interface StandaloneWriteContext {
  readonly db: StandaloneWriter;
  readonly input: StandaloneCollectionSchema;
  /** The installed tables and relations, which render reads and guards. */
  database(): CollectionDatabase;
  entityFor(collection: CollectionDefinition): StandaloneCollectionSchema["entities"][number];
  tableFor(collection: CollectionDefinition): Table;
  /** A create's row: id, defaults and validation, as the admitted Karst port prepares it. */
  prepare(
    collection: CollectionDefinition,
    raw: Readonly<Record<string, unknown>>,
  ): Readonly<Record<string, unknown>>;
  /** An update's validated values. */
  prepareUpdate(
    collection: CollectionDefinition,
    raw: Readonly<Record<string, unknown>>,
  ): Readonly<Record<string, unknown>>;
}

/** What a binding supplies to the port: its reads, its own transaction, its error translation. */
export interface StandalonePortBinding {
  readonly dialect: CollectionDialect;
  /** Positional rows of one read on `db`, undecoded. */
  rows(
    db: StandaloneWriter,
    statement: { readonly sql: string; readonly params: readonly unknown[] },
  ): Promise<unknown[]>;
  /** Runs `run` in a transaction of its own, outside any request scope. */
  own<T>(db: StandaloneWriter, run: (db: StandaloneWriter) => Promise<T>): Promise<T>;
  /** Prepares `db` before each port over it is built. */
  prepare?(db: StandaloneWriter): void;
  /** Replaces the port's reads and writes; `transaction`, `group` and `validateCreate` stay. */
  writes?(context: StandaloneWriteContext): StandaloneWrites;
}

/** A unique or foreign-key violation a driver reported. */
interface ConstraintFailure {
  readonly kind: "unique" | "reference";
  /** Postgres names the constraint. */
  readonly constraint?: string;
  /** SQLite (and D1) name a unique violation's table and column in the message. */
  readonly table?: string;
  readonly column?: string;
}

/** Postgres by SQLSTATE and constraint name; SQLite and D1 by their message. */
function constraintFailure(error: unknown): ConstraintFailure | undefined {
  const seen = new Set<unknown>();
  for (let cause = error; cause !== null && typeof cause === "object" && !seen.has(cause);) {
    seen.add(cause);
    const record = cause as {
      code?: unknown;
      constraint?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (record.code === "23505" || record.code === "23503")
      return {
        kind: record.code === "23505" ? "unique" : "reference",
        ...(typeof record.constraint === "string" ? { constraint: record.constraint } : {}),
      };
    const message = typeof record.message === "string" ? record.message : "";
    const unique = /UNIQUE constraint failed: (\w+)\.(\w+)/u.exec(message);
    if (unique) return { kind: "unique", table: unique[1], column: unique[2] };
    if (message.includes("FOREIGN KEY constraint failed")) return { kind: "reference" };
    cause = record.cause;
  }
  return undefined;
}

const bareTable = (physical: string): string => physical.slice(physical.indexOf(".") + 1);

/**
 * The collection field a failure names: by the export's derived constraint name
 * (`<table>_<column>_unique`, `<table>_<column>_reference_fk`) or by SQLite's table and column.
 */
function failedField(
  input: StandaloneCollectionSchema,
  failure: ConstraintFailure,
  suffix: "_unique" | "_reference_fk",
): { readonly collection: CollectionDefinition; readonly field: string } | undefined {
  for (const collection of Object.values(input.collectionSchema.collections)) {
    const table = bareTable(collection.physicalTable);
    for (const [field, spec] of Object.entries(collection.fields)) {
      if (
        failure.constraint === `${table}_${spec.physicalName}${suffix}` ||
        (failure.table === table && failure.column === spec.physicalName)
      )
        return { collection, field };
    }
  }
  return undefined;
}

/** A driver's unique violation as KST_UNIQUE_FIELD_CONFLICT, when it names a collection field. */
export function uniqueConflict(
  input: StandaloneCollectionSchema,
  error: unknown,
): StandaloneDatabaseError | undefined {
  const failure = constraintFailure(error);
  const named = failure?.kind === "unique" ? failedField(input, failure, "_unique") : undefined;
  return named === undefined
    ? undefined
    : new StandaloneDatabaseError("KST_UNIQUE_FIELD_CONFLICT", {
        entity: named.collection.entity,
        field: named.field,
      });
}

/** True for a driver's foreign-key violation. */
export function isReferenceFailure(error: unknown): boolean {
  return constraintFailure(error)?.kind === "reference";
}

/**
 * A driver's unique or foreign-key violation at a collection write, coded as Karst codes it, or
 * undefined when the failure names no field of the write. A write's reference field is the one the
 * constraint names, else its only reference field with a value; a delete's referencing field is the
 * one the constraint names, if any.
 */
function constraintRefusal(
  input: StandaloneCollectionSchema,
  error: unknown,
  write: {
    readonly collection: CollectionDefinition;
    readonly entity: EntityStatement;
    readonly rows: readonly Readonly<Record<string, unknown>>[];
    readonly removed?: string;
  },
): StandaloneDatabaseError | undefined {
  const failure = constraintFailure(error);
  if (failure?.kind === "unique") return uniqueConflict(input, error);
  if (failure?.kind !== "reference") return undefined;
  const named = failedField(input, failure, "_reference_fk");
  const { collection, entity, rows, removed } = write;
  if (removed !== undefined)
    return new StandaloneDatabaseError("KST_REFERENCE_CONSTRAINT_VIOLATED", {
      reason: "restrict-delete",
      ...(named === undefined ? {} : { sourceEntity: named.collection.entity, field: named.field }),
      targetEntity: collection.entity,
      targetId: removed,
    });
  if (named !== undefined && named.collection !== collection) return undefined;
  const candidates = Object.entries(entity.fields).filter(
    ([name, spec]) =>
      spec.type.kind === "reference" &&
      (named === undefined || named.field === name) &&
      rows.some((row) => row[name] !== undefined && row[name] !== null),
  );
  if (candidates.length !== 1) return undefined;
  const [field, spec] = candidates[0]!;
  const targets = new Set(
    rows.map((row) => row[field]).filter((value) => value !== undefined && value !== null),
  );
  return new StandaloneDatabaseError("KST_REFERENCE_CONSTRAINT_VIOLATED", {
    reason: "missing-target",
    sourceEntity: entity.name,
    field,
    targetEntity: (spec.type as { readonly entity: string }).entity,
    // A validated reference is a uuid string.
    ...(targets.size === 1 ? { targetId: [...targets][0] as string } : {}),
  });
}

/** The Node bindings' writes: one statement each, a driver's constraint violation coded. */
function statementWrites(
  context: StandaloneWriteContext,
  binding: StandalonePortBinding,
): StandaloneWrites {
  const { db, input, entityFor, tableFor } = context;
  const columnsFor = (table: Table) => table as unknown as Record<string, Column>;
  /** The id and the named fields, under the same keys `findById` reads. */
  const returningFor = (collection: CollectionDefinition, returning: readonly string[]) => {
    const columns = columnsFor(tableFor(collection));
    return Object.fromEntries(
      [collection.idField ?? "id", ...returning].map((field) => [field, columns[field]!]),
    );
  };
  const guarded = (collection: CollectionDefinition, id: string, guard: unknown) => {
    const target = eq(columnsFor(tableFor(collection))[collection.idField ?? "id"]!, id);
    return guard === undefined
      ? target
      : and(renderCollectionGuard(context.database(), collection.key, guard).condition, target);
  };
  const coded = async <T>(
    collection: CollectionDefinition,
    rows: readonly Readonly<Record<string, unknown>>[],
    write: () => Promise<T>,
    removed?: string,
  ): Promise<T> => {
    try {
      return await write();
    } catch (error) {
      throw (
        constraintRefusal(input, error, {
          collection,
          entity: entityFor(collection),
          rows,
          ...(removed === undefined ? {} : { removed }),
        }) ?? error
      );
    }
  };
  return {
    query: (statement) => binding.rows(db, statement),
    async insert(collection, raw, _operation, returning) {
      const row = context.prepare(collection, raw);
      const rows: readonly CollectionWrittenRow[] = await coded(collection, [row], () =>
        db.insert(tableFor(collection)).values(row).returning(returningFor(collection, returning)),
      );
      return rows[0]!;
    },
    async insertMany(collection, raw, _operation, returning) {
      const rows = raw.map((row) => context.prepare(collection, row));
      return coded(collection, rows, () =>
        db.insert(tableFor(collection)).values(rows).returning(returningFor(collection, returning)),
      );
    },
    async update(collection, id, raw, _operation, returning, guard, increments) {
      const values = context.prepareUpdate(collection, raw);
      const columns = columnsFor(tableFor(collection));
      const rows: readonly CollectionWrittenRow[] = await coded(collection, [values], () =>
        db
          .update(tableFor(collection))
          .set(
            increments === undefined
              ? values
              : { ...values, ...collectionIncrementSet(columns, increments) },
          )
          .where(guarded(collection, id, guard))
          .returning(returningFor(collection, returning)),
      );
      return rows[0];
    },
    async remove(collection, id, _operation, returning, guard) {
      const rows: readonly CollectionWrittenRow[] = await coded(
        collection,
        [],
        () =>
          db
            .delete(tableFor(collection))
            .where(guarded(collection, id, guard))
            .returning(returningFor(collection, returning)),
        id,
      );
      return rows[0];
    },
  };
}

/**
 * A port's id allocation key, drawn at its first create: the installed port is built when the
 * Worker's module loads, where workerd refuses to generate a random value.
 */
function allocationKey(): () => string {
  let key: string | undefined;
  return () => (key ??= globalThis.crypto.randomUUID());
}

/** Logical writes use the same preparation and validation as the admitted Karst port. */
export function createCollectionPort(
  database: StandaloneWriter,
  input: StandaloneCollectionSchema,
  binding: StandalonePortBinding,
): CollectionOperationPort {
  const entities = new Map(input.entities.map((entity) => [entity.name, entity]));
  const entityFor = (collection: CollectionDefinition): EntityStatement => {
    const entity = entities.get(collection.entity);
    if (!entity) throw new Error(`standalone schema has no entity ${collection.entity}`);
    return entity;
  };
  const tableFor = (collection: CollectionDefinition): Table => {
    const table = input.tables[collection.key];
    if (!table) throw new Error(`standalone schema has no table ${collection.key}`);
    return table;
  };
  let preparedDatabase: CollectionDatabase | undefined;
  const guardDatabase = (): CollectionDatabase =>
    (preparedDatabase ??= prepareCollectionDatabase(
      input.collectionSchema,
      input.tables,
      binding.dialect,
    ));
  function portFor(
    db: StandaloneWriter,
    mutationId: () => string,
    state: { ordinal: number },
  ): CollectionOperationPort {
    binding.prepare?.(db);
    function prepare(
      collection: CollectionDefinition,
      raw: Readonly<Record<string, unknown>>,
      preflight = false,
    ): Readonly<Record<string, unknown>> {
      const entity = entityFor(collection);
      refuseBlobs(entity, raw, collection);
      const hasId = Object.hasOwn(raw, "id");
      const result = prepareInsertRow({
        context: { entity },
        mutationId: preflight ? "standalone-create-preflight" : mutationId(),
        raw,
        ...(hasId ? {} : { allocationOrdinal: preflight ? 0 : state.ordinal }),
      });
      if (!result.ok) throw validationError(result.diagnostics[0]!);
      refuseBlobs(entity, result.row, collection);
      if (!hasId && !preflight) state.ordinal += 1;
      return result.row;
    }
    const context: StandaloneWriteContext = {
      db,
      input,
      database: guardDatabase,
      entityFor,
      tableFor,
      prepare: (collection, raw) => prepare(collection, raw),
      prepareUpdate(collection, raw) {
        const entity = entityFor(collection);
        refuseBlobs(entity, raw, collection);
        const result = validate(entity, "update", { ...raw });
        if (!result.ok) throw validationError(result.diagnostics[0]!);
        return result.row;
      },
    };
    const writes = binding.writes?.(context) ?? statementWrites(context, binding);
    const port: CollectionOperationPort = {
      transaction: (operation) => {
        // Drizzle wraps what a read's callback throws: a coded refusal reaches the author as itself.
        const run = (inner: CollectionOperationPort) =>
          operation(inner).catch((error: unknown) => {
            const cause = (error as { cause?: unknown } | null)?.cause;
            throw cause instanceof StandaloneDatabaseError ? cause : error;
          });
        const scope = requestScopes.getStore();
        const own = () =>
          binding.own(db, (tx) => run(portFor(tx, allocationKey(), { ordinal: 0 })));
        // Outside a request scope the operation keeps its own transaction. An immediate scope
        // queues it and leaves the scope's context, because the scoped pool refuses a checkout.
        if (scope === undefined) return own();
        if (scope.immediate) return scope.alone(() => requestScopes.exit(own));
        // Otherwise it joins the request's transaction under its own savepoint.
        return scope.operation(() => run(portFor(db, allocationKey(), { ordinal: 0 })));
      },
      group: (callback) => {
        const scope = requestScopes.getStore();
        return scope === undefined
          ? runInRequestScope({ kind: "server-function" }, callback, undefined, "transaction")
          : scope.group(callback);
      },
      validateCreate(collection, raw) {
        try {
          prepare(collection, raw, true);
          return undefined;
        } catch (error) {
          if (error instanceof StandaloneDatabaseError)
            return {
              code: error.code,
              fault: error.fault,
              message: error.message,
              repair: error.repair,
            };
          if (!(error instanceof ShapeWriteError) || error.fault !== "user") throw error;
          return { code: error.code, fault: error.fault, message: error.message };
        }
      },
      query: writes.query,
      async insert(...args) {
        refuseImmediateWrite();
        return writes.insert(...args);
      },
      async insertMany(...args) {
        refuseImmediateWrite();
        return writes.insertMany(...args);
      },
      async update(...args) {
        refuseImmediateWrite();
        return writes.update(...args);
      },
      async remove(...args) {
        refuseImmediateWrite();
        return writes.remove(...args);
      },
      ...(writes.pendingRow === undefined ? {} : { pendingRow: writes.pendingRow }),
      ...(writes.checkAtSave === undefined ? {} : { checkAtSave: writes.checkAtSave }),
      ...(writes.holdAtSave === undefined ? {} : { holdAtSave: writes.holdAtSave }),
    };
    return port;
  }
  return portFor(database, allocationKey(), { ordinal: 0 });
}

/**
 * The signed-in user of the operation about to run, or null for a signed-out visitor. It is
 * synchronous because a collection operation captures its rules before its first await, so the app
 * resolves its session first. `roles` is what the app supplies, `author` included when the app wants
 * that authority: standalone adds nothing to it.
 */
export type StandaloneCurrentUser = () => AccessCaller | null;

/** Installs the collection operations over a binding's database. */
export function installCollectionPort(
  database: StandaloneWriter,
  input: StandaloneCollectionSchema,
  binding: StandalonePortBinding,
  options: { readonly currentUser?: StandaloneCurrentUser } = {},
): void {
  const { currentUser } = options;
  // A schema with no rule needs no provider. With rules and none, an operation that reaches one refuses.
  const noProvider: AccessContext = Object.values(input.collectionSchema.collections).some(
    (collection) => collection.access !== undefined,
  )
    ? "unprovided"
    : "off";
  const accessContext = (): AccessContext =>
    currentUser === undefined ? noProvider : { caller: currentUser() };
  installCollectionDatabase({
    schema: input.collectionSchema,
    entities: input.entities,
    tables: input.tables,
    port: createCollectionPort(database, input, binding),
    drizzle: database as unknown as CollectionDrizzle,
    dialect: binding.dialect,
    accessContext,
  });
}

type RequestScopeOwner =
  | {
      readonly kind: "http";
      readonly method: string;
      readonly path: string;
      readonly file: string;
      readonly export: string;
    }
  | { readonly kind: "server-function" };

/** One connection inside a transaction its binding began. */
export interface StandaloneTransactionConnection {
  statement(config: unknown, values?: unknown): Promise<unknown>;
  /** Commits or rolls back. True when a commit found the transaction already discarded. */
  end(commit: boolean): Promise<boolean>;
  /** Returns the connection; `failure` when it may be unusable. */
  release(failure?: Error): void;
}

/** A binding's statements outside a transaction, and its transactions. */
export interface StandaloneEngine {
  statement(config: unknown, values?: unknown): Promise<unknown>;
  /** A connection with an open transaction. */
  begin(): Promise<StandaloneTransactionConnection>;
}

/** One connection's transaction, shared by a transaction scope and the savepoint scopes under it. */
class ScopeTransaction {
  #connection: Promise<StandaloneTransactionConnection> | undefined;
  savepoints = 0;

  constructor(readonly engine: StandaloneEngine) {}

  statement(config: unknown, values?: unknown): Promise<unknown> {
    this.#connection ??= this.engine.begin();
    return this.#connection.then((connection) => connection.statement(config, values));
  }

  async end(commit: boolean, aborted: () => StandaloneDatabaseError): Promise<void> {
    if (this.#connection === undefined) return;
    let connection: StandaloneTransactionConnection;
    try {
      connection = await this.#connection;
    } catch (error) {
      if (commit) throw error;
      return;
    }
    let failure: Error | undefined;
    try {
      if (await connection.end(commit)) throw aborted();
    } catch (error) {
      if (!(error instanceof StandaloneDatabaseError)) failure = error as Error;
      throw error;
    } finally {
      connection.release(failure);
    }
  }
}

/**
 * The database scope of one exported HTTP handler or server function and every call that joins it.
 *
 * A transaction scope holds one transaction: the first statement takes a connection from the
 * engine and BEGINs, and a scope without database work opens nothing. Each collection operation runs under its
 * own savepoint, so a caught operation failure leaves the transaction usable. Settlement commits or
 * rolls back once.
 *
 * An immediate scope holds no client: each collection operation commits alone. It exists so that
 * use after settlement refuses, where the plain pool would commit.
 *
 * A `transaction` callback runs in a child transaction scope with its own queue, because its parent's
 * queue waits for the callback. Later statements on a settled scope refuse with its lifetime code.
 */
class RequestScope {
  #settled = false;
  /** Queued work that has not finished. */
  #running = 0;
  /** The tail of the request's queued database work: operations and raw statements. */
  #operations: Promise<unknown> = Promise.resolve();
  /** Undefined on an immediate scope. */
  readonly #transaction: ScopeTransaction | undefined;
  readonly #isGroup: boolean;

  constructor(
    readonly owner: RequestScopeOwner,
    readonly engine: StandaloneEngine,
    transaction: ScopeTransaction | undefined,
    isGroup = false,
  ) {
    this.#transaction = transaction;
    this.#isGroup = isGroup;
  }

  /** True once the handler returned or threw: new work refuses, work already sent drains. */
  get settled(): boolean {
    return this.#settled;
  }

  get immediate(): boolean {
    return this.#transaction === undefined;
  }

  #lifetime(): Error {
    if (this.#isGroup) {
      return new StandaloneDatabaseError("KST_TRANSACTION_WORK_OUTLIVED_CALLBACK", {
        reason: "used-after-callback",
      });
    }
    if (this.owner.kind === "server-function") {
      return Object.assign(
        new Error(
          "KST_CAPABILITY_USED_OUTSIDE_REQUEST: database operations require an active admitted server invocation",
        ),
        {
          code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
          fault: "user",
          [Symbol.for("solid.SafeError")]: true,
        },
      );
    }
    const { kind: _kind, ...params } = this.owner;
    return new StandaloneDatabaseError("KST_CAPABILITY_USED_AFTER_RETURN", params);
  }

  #aborted(): StandaloneDatabaseError {
    return new StandaloneDatabaseError(
      "KST_REQUEST_TRANSACTION_ABORTED",
      this.owner.kind === "http" ? { method: this.owner.method, path: this.owner.path } : {},
    );
  }

  #enqueue<T>(work: () => Promise<T>): Promise<T> {
    this.#running += 1;
    const result = this.#operations.then(work).finally(() => {
      this.#running -= 1;
    });
    this.#operations = result.catch(() => undefined);
    return result;
  }

  /**
   * One statement. On a transaction scope the first one opens the transaction, and statements
   * outside a collection operation queue with the operations, as Karst serializes an invocation's
   * database work, so a raw statement never lands inside another operation's savepoint and is
   * never undone by that operation's rollback. Statements of the running operation bypass it.
   */
  query(config: unknown, values?: unknown): Promise<unknown> {
    if (operationScopes.getStore() === this) return this.#statement(config, values);
    if (this.#settled) return Promise.reject(this.#lifetime());
    try {
      refuseImmediateWrite(config);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.#enqueue(() => this.#statement(config, values));
  }

  #statement(config: unknown, values?: unknown): Promise<unknown> {
    return this.#transaction === undefined
      ? this.engine.statement(config, values)
      : this.#transaction.statement(config, values);
  }

  /** Immediate scope: one operation in its own transaction, one at a time. */
  alone<T>(run: () => Promise<T>): Promise<T> {
    if (this.#settled) return Promise.reject(this.#lifetime());
    return this.#enqueue(run);
  }

  /** Collection operations run one at a time, each under its own savepoint. */
  operation<T>(run: () => Promise<T>): Promise<T> {
    if (this.#settled) return Promise.reject(this.#lifetime());
    return this.#enqueue(() =>
      operationScopes.run(this, async () => {
        const name = `karst_collection_operation_${++this.#transaction!.savepoints}`;
        // An earlier statement aborted the transaction: refuse coded, as the commit would.
        await this.query(`savepoint ${name}`).catch((error: unknown) => {
          throw (error as { code?: unknown }).code === TRANSACTION_ABORTED
            ? this.#aborted()
            : error;
        });
        try {
          const value = await run();
          await this.query(`release savepoint ${name}`);
          return value;
        } catch (error) {
          // A failed rollback leaves the transaction aborted; the commit then refuses KST_REQUEST_TRANSACTION_ABORTED.
          await this.query(`rollback to savepoint ${name}`).then(
            () => this.query(`release savepoint ${name}`),
            () => undefined,
          );
          throw error;
        }
      }),
    );
  }

  /**
   * Authored `transaction`: a real transaction on an immediate scope, a savepoint on a transaction
   * scope. It holds this scope's queue, so other work on this scope waits for it.
   */
  group<T>(callback: () => T | Promise<T>): Promise<T> {
    if (this.#settled) return Promise.reject(this.#lifetime());
    return this.#enqueue(async () => {
      if (this.#transaction === undefined) {
        const transaction = new ScopeTransaction(this.engine);
        return this.#runGroup(transaction, callback, (commit) =>
          transaction.end(commit, () => this.#aborted()),
        );
      }
      const settle = await this.#openSavepoint(this.#transaction);
      return this.#runGroup(this.#transaction, callback, settle);
    });
  }

  async #openSavepoint(transaction: ScopeTransaction): Promise<(commit: boolean) => Promise<void>> {
    const name = `karst_transaction_${++transaction.savepoints}`;
    // A statement failed outside any savepoint and aborted the transaction.
    const refuseAborted = (error: unknown): unknown =>
      (error as { code?: unknown }).code === TRANSACTION_ABORTED ? this.#aborted() : error;
    await transaction.statement(`savepoint ${name}`).catch((error: unknown) => {
      throw refuseAborted(error);
    });
    const rollback = () =>
      transaction
        .statement(`rollback to savepoint ${name}`)
        .then(() => transaction.statement(`release savepoint ${name}`));
    return async (commit) => {
      if (!commit) {
        await rollback().catch((error: unknown) => {
          throw refuseAborted(error);
        });
        return;
      }
      try {
        await transaction.statement(`release savepoint ${name}`);
      } catch (error) {
        await rollback().catch(() => undefined);
        throw refuseAborted(error);
      }
    };
  }

  async #runGroup<T>(
    transaction: ScopeTransaction,
    callback: () => T | Promise<T>,
    settle: (commit: boolean) => Promise<void>,
  ): Promise<T> {
    const child = new RequestScope(this.owner, this.engine, transaction, true);
    let value: T;
    try {
      value = await requestScopes.run(child, callback);
    } catch (error) {
      await child.#drain();
      await settle(false).catch(() => undefined);
      throw error;
    }
    const running = child.#running > 0;
    await child.#drain();
    if (running) {
      await settle(false).catch(() => undefined);
      throw new StandaloneDatabaseError("KST_TRANSACTION_WORK_OUTLIVED_CALLBACK", {
        reason: "operation-still-running",
      });
    }
    await settle(true);
    return value;
  }

  async #drain(): Promise<void> {
    this.#settled = true;
    await this.#operations;
  }

  /**
   * Commit (or roll back) once, after every statement already sent has settled. Work still running
   * when the handler returned finishes, and then the request answers KST_CAPABILITY_USED_AFTER_RETURN: nobody saw its result,
   * so a whole-handler transaction rolls back rather than claim it, reads included. An immediate
   * scope has nothing to roll back, and the work's commits stay.
   */
  async settle(commit: boolean): Promise<void> {
    if (this.#settled) throw new TypeError("request scope settled twice");
    const unawaited = commit && this.#running > 0;
    await this.#drain();
    if (this.#transaction !== undefined) {
      if (unawaited)
        await this.#transaction.end(false, () => this.#aborted()).catch(() => undefined);
      else await this.#transaction.end(commit, () => this.#aborted());
    }
    if (unawaited) {
      const { kind: _kind, ...params } = this.owner;
      throw new StandaloneDatabaseError("KST_CAPABILITY_USED_AFTER_RETURN", params);
    }
  }
}

const requestScopes = new AsyncLocalStorage<RequestScope>();
/** True inside an immediate server function that runs in its caller's transaction. */
const immediateCallees = new AsyncLocalStorage<boolean>();

/**
 * An immediate callee inside a transaction reads in it but refuses at its first write: its writes
 * could not save alone. A raw statement counts as a write unless it starts with `select`.
 */
function refuseImmediateWrite(statement?: unknown): void {
  if (immediateCallees.getStore() !== true) return;
  if (statement !== undefined) {
    const text = typeof statement === "string" ? statement : (statement as { text?: unknown }).text;
    if (typeof text === "string" && /^\s*select\b/iu.test(text)) return;
  }
  throw new StandaloneDatabaseError("KST_COMMIT_MODE_CONFLICT", {
    reason: "immediate-inside-transaction",
  });
}
/** The scope whose collection operation is running in this async context. */
const operationScopes = new AsyncLocalStorage<RequestScope>();
let installedEngine: StandaloneEngine | undefined;
/** The project's `data.database.commit`, given to `connect` by the generated `karst/db.server.ts`. */
let installedCommit: CommitMode = "transaction";

/** Installs the binding `connect` opened and the project's default commit mode. */
export function installStandaloneEngine(engine: StandaloneEngine, commit: CommitMode): void {
  installedEngine = engine;
  installedCommit = commit;
}

/**
 * One statement from a binding's Drizzle database: inside a request scope it goes through the
 * scope, so it joins the scope's transaction and queue; outside one it runs on the engine.
 */
export function scopedStatement(
  engine: StandaloneEngine,
  config: unknown,
  values?: unknown,
): Promise<unknown> {
  const scope = requestScopes.getStore();
  return scope === undefined ? engine.statement(config, values) : scope.query(config, values);
}

/** True inside a request scope, where the request already owns its transaction. */
export function insideRequestScope(): boolean {
  return requestScopes.getStore() !== undefined;
}

/** Each server function's directive, by the id Solid's compiler mints. */
const serverFunctionModes = new Map<string, CommitMode | undefined>();
/** Each top-level function's directive; only the HTTP handlers among them are read. */
const handlerModes = new WeakMap<object, CommitMode>();

/**
 * Records a function's commit directive. The generated Vite transform (`karst/commit-modes.ts`)
 * appends these calls to each server module. Every server function gets a row, even without a
 * directive, so a re-evaluated module in dev replaces the row of a directive removed from it.
 */
export function declareCommitMode(target: string | object, commit?: CommitMode): void {
  if (typeof target === "string") serverFunctionModes.set(target, commit);
  else if (commit !== undefined) handlerModes.set(target, commit);
}

/** The directive of an HTTP handler; undefined means the project's default. */
export function commitModeOf(handler: unknown): CommitMode | undefined {
  return typeof handler === "function" ? handlerModes.get(handler) : undefined;
}

/**
 * Run `handler` in a new request scope: commit after it resolves, roll back and rethrow when it
 * throws. An immediate scope (`commit: "autocommit"`) has nothing to settle, so earlier writes stay.
 * `after` then runs inside the settled scope, so its database use refuses with the lifetime code;
 * the generated middleware falls through to page rendering there.
 */
export async function runInRequestScope<T, R = T>(
  owner: RequestScopeOwner,
  handler: () => T | Promise<T>,
  after?: (result: T) => R | Promise<R>,
  commit: CommitMode = installedCommit,
): Promise<R> {
  const engine = installedEngine;
  if (engine === undefined)
    throw new StandaloneDatabaseError("KST_STANDALONE_DATABASE_UNAVAILABLE");
  const scope = new RequestScope(
    owner,
    engine,
    commit === "autocommit" ? undefined : new ScopeTransaction(engine),
  );
  return requestScopes.run(scope, async () => {
    let result: T;
    try {
      result = await handler();
    } catch (error) {
      await scope.settle(false).catch(() => undefined);
      throw error;
    }
    await scope.settle(true);
    const scoped = scopedResponse(scope, result);
    return after === undefined ? (scoped as unknown as R) : await after(scoped);
  });
}

/**
 * A Response whose body reads run in `scope`: the server reads a streamed body after the scope
 * settled and outside its async context, where database use would otherwise reach the plain pool
 * and commit on its own. Inside the settled scope it refuses with the lifetime code (KST_CAPABILITY_USED_AFTER_RETURN).
 */
function scopedResponse<T>(scope: RequestScope, result: T): T {
  if (!(result instanceof Response) || result.body === null) return result;
  const reader = result.body.getReader();
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const part = await requestScopes.run(scope, () => reader.read());
        if (part.done) controller.close();
        else controller.enqueue(part.value);
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
  return new Response(body, {
    status: result.status,
    statusText: result.statusText,
    headers: result.headers,
  }) as T;
}

/**
 * Solid's `wrapInvocation` hook for exported server functions, registered through
 * `configureServerFunctionsServer`; it wraps the callable inside Solid's error conversion, so a
 * thrown error or redirect rolls the callee's transaction back. A call with no open scope opens its
 * own. Inside an immediate scope an immediate callee stays immediate, and a whole-handler callee
 * runs as an implicit `transaction`. Inside a transaction a whole-handler callee joins it, and an
 * immediate callee runs in it and refuses KST_COMMIT_MODE_CONFLICT at its first write.
 */
export function wrapServerFunctionInvocation(
  run: () => unknown,
  info?: { readonly id: string },
): unknown {
  const commit =
    (info === undefined ? undefined : serverFunctionModes.get(info.id)) ?? installedCommit;
  const current = requestScopes.getStore();
  if (current === undefined || current.settled)
    return runInRequestScope({ kind: "server-function" }, run, undefined, commit);
  if (current.immediate) return commit === "autocommit" ? run() : current.group(run);
  return immediateCallees.run(commit === "autocommit", run);
}

/** The prototype of each class an app's server module declares (`registerAuthoredClass`). */
const authoredClassPrototypes = new WeakSet<object>();
/** Each value an app's `throw` threw that is its own answer, with its name and message at the throw. */
const authoredThrows = new WeakMap<object, AuthoredThrowAnswer>();

/**
 * The generated Vite transform (`karst/authored-throws.ts`) calls this after each top-level class
 * declaration of the app's server modules, never for a package's class.
 */
export function registerAuthoredClass(constructor: { readonly prototype: object }): void {
  authoredClassPrototypes.add(constructor.prototype);
}

/**
 * The generated Vite transform wraps the value of each `throw` in the app's server modules in this
 * call. It returns the value itself, so a catch and a rethrow see it unchanged, and records the
 * app's own answer by Karst's rule (`authoredThrowAnswer`): its name and message at the throw.
 */
export function markAuthoredThrow<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  authoredThrows.delete(value);
  const answer = authoredThrowAnswer(
    value,
    (prototype) => prototype !== null && authoredClassPrototypes.has(prototype),
  );
  if (answer !== undefined) authoredThrows.set(value, answer);
  return value;
}

/**
 * Solid's server-error hook for an export, installed by `karst/server-config.ts` through
 * `configureServerErrors`. Solid asks it for the value to send wherever a failure leaves the
 * server: a server function's response, and the error a server render's `Errored` shows and
 * serializes for hydration. For the app's own answer it returns a new Error with its message (and
 * its name, when not "Error"), coded KST_UNCAUGHT_THROW as Karst codes it; Solid sends that in
 * place of `Error("Internal Server Error")`. For any other failure it returns undefined, and Solid
 * sends a value marked safe (a karst/db refusal) as it is. A direct call still gets the thrown
 * value. With a hook installed Solid no longer logs a failed request or a failed hydration serialization,
 * so the hook logs those, the thrown value's stack and cause included.
 */
export function serverErrorAnswer(
  value: unknown,
  context: { readonly handling?: string | undefined },
): Error | undefined {
  if (context.handling === "failed" || context.handling === "serialize") console.error(value);
  const answer =
    typeof value === "object" && value !== null ? authoredThrows.get(value) : undefined;
  if (answer === undefined) return undefined;
  const sent = Object.assign(new Error(answer.message), {
    code: "KST_UNCAUGHT_THROW",
    fault: "user",
  });
  if (answer.name !== "Error") sent.name = answer.name;
  return sent;
}
