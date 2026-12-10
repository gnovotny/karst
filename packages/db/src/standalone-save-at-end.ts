import type { EntityStatement } from "@karst/nf-core";
import { and, eq, sql, type Column, type SQL } from "drizzle-orm";
import { nodeSQLiteCodecs } from "drizzle-orm/node-sqlite/codecs";
import { drizzle as proxyDrizzle } from "drizzle-orm/sqlite-proxy";

import { rowVerdict, type LogicalWhere } from "./collection-access";
import { collectionDialect } from "./collection-dialect-sqlite";
import {
  COLLECTION_RECORD_NOT_FOUND,
  CollectionOperationError,
  collectionGuardRelationReads,
  collectionIncrementSet,
  renderCollectionGuard,
  whereReadsRelation,
  type CollectionDefinition,
  type CollectionWrittenRow,
} from "./collection-runtime";
import {
  StandaloneDatabaseError,
  installCollectionPort,
  installStandaloneEngine,
  isReferenceFailure,
  runInRequestScope,
  scopedStatement,
  uniqueConflict,
  type CommitMode,
  type StandaloneCurrentUser,
  type StandaloneEngine,
  type StandaloneTransactionConnection,
  type StandaloneWriteContext,
  type StandaloneWriter,
  type StandaloneWrites,
} from "./standalone-scope";
import { WRITE_GUARD, type StandaloneCollectionSchema } from "./standalone-schema";

/*
 * Save-at-end: the exported app's collection writes on a SQLite engine that cannot hold a
 * transaction across authored code (D1's `batch()`, a Durable Object's `transactionSync`). A
 * request's reads run at once on saved state; its writes are checked at the operation, recorded, and
 * saved when the request scope ends, as one atomic list of statements. Rules: hosted design §8.1.
 */

/** A value SQLite binds as is. */
export type SaveAtEndValue = null | number | bigint | string | Uint8Array;

/** One SQL statement and its bound values. */
export interface SaveAtEndStatement {
  readonly sql: string;
  readonly params: readonly SaveAtEndValue[];
}

/**
 * What a save-at-end engine needs of its database. The engine binds only {@link SaveAtEndValue}s:
 * a boolean arrives as 0 or 1, a date as epoch milliseconds.
 */
export interface SaveAtEndStore {
  /** Positional rows of one read on saved state. */
  read(sql: string, params: readonly SaveAtEndValue[]): Promise<unknown[][]>;
  /** Runs every statement as one atomic unit; throws, having saved nothing, on any failure. */
  commit(statements: readonly SaveAtEndStatement[]): Promise<void>;
}

/** A row this invocation wrote and has not saved: its latest value, null once removed. */
interface PendingWrite {
  readonly entity: string;
  readonly collection: string;
  readonly id: string;
  readonly row: Readonly<Record<string, unknown>> | null;
}

/** What a guard statement protects; its check names which kind failed. */
type Guard =
  /** An `update` or `remove` target: present and, with a `where`, still matching it. */
  | {
      readonly check: "stale";
      readonly op: "update" | "remove";
      readonly entity: string;
      readonly id: string;
    }
  /** Written rows that must satisfy an access rule. */
  | { readonly check: "denied"; readonly refusal: () => Error };

interface RecordedStatement extends SaveAtEndStatement {
  readonly pending?: PendingWrite;
  readonly guard?: Guard;
}

/** What the port sends the engine; a scope's own savepoint control arrives as a string. */
type SaveAtEndConfig =
  | { readonly kind: "read"; readonly text: string; readonly params: readonly unknown[] }
  | {
      readonly kind: "write";
      readonly text: string;
      readonly params: readonly unknown[];
      readonly pending?: PendingWrite;
      readonly guard?: Guard;
    }
  | { readonly kind: "pending" };

const SAVEPOINT = /^(savepoint|rollback to savepoint|release savepoint) (\w+)$/u;

/** A Drizzle-encoded value as SQLite binds it. */
function bindable(value: unknown): SaveAtEndValue {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof Date) return value.getTime();
  return value === undefined ? null : (value as SaveAtEndValue);
}

/**
 * A failed commit as Karst codes it: a failed guard is KST_WRITE_TARGET_STALE (naming the write
 * when the list's such guards all guard one write) or the access rule's refusal, a unique violation
 * KST_UNIQUE_FIELD_CONFLICT, a foreign-key violation KST_REFERENCE_CONSTRAINT_VIOLATED. Nothing
 * was saved.
 */
function commitRefusal(
  input: StandaloneCollectionSchema,
  list: readonly RecordedStatement[],
  error: unknown,
): unknown {
  const message = error instanceof Error ? error.message : String(error);
  const guards = list.flatMap((entry) => (entry.guard === undefined ? [] : [entry.guard]));
  if (message.includes(WRITE_GUARD.stale.check)) {
    const stale = guards.flatMap((guard) => (guard.check === "stale" ? [guard] : []));
    const [first] = stale;
    const one =
      first !== undefined &&
      stale.every(
        ({ op, entity, id }) => op === first.op && entity === first.entity && sameId(id, first.id),
      );
    const { check: _check, ...target } = one ? first : { check: "stale" };
    return new CollectionOperationError(
      COLLECTION_RECORD_NOT_FOUND,
      "record-not-found",
      target,
      "refresh-row-and-retry",
    );
  }
  // Every rule guard refuses with the same code; the store reports no failing statement.
  if (message.includes(WRITE_GUARD.denied.check))
    for (const guard of guards) if (guard.check === "denied") return guard.refusal();
  const unique = uniqueConflict(input, error);
  if (unique !== undefined) return unique;
  // The engine reports no failing statement, so the refusal names no field.
  if (isReferenceFailure(error))
    return new StandaloneDatabaseError("KST_REFERENCE_CONSTRAINT_VIOLATED");
  return error;
}

/**
 * An engine whose transaction is a recorded list. Savepoints mark and truncate the list; a read
 * goes to the store at once; `end(true)` saves the list through the store in one unit. Outside a
 * transaction a read goes to the store and a write is saved alone.
 */
export function saveAtEndEngine(
  store: SaveAtEndStore,
  input: StandaloneCollectionSchema,
): StandaloneEngine {
  const save = async (list: readonly RecordedStatement[]): Promise<void> => {
    if (list.length === 0) return;
    try {
      await store.commit(list.map(({ sql: text, params }) => ({ sql: text, params })));
    } catch (error) {
      throw commitRefusal(input, list, error);
    }
  };
  const recorded = (config: SaveAtEndConfig & { kind: "write" }): RecordedStatement => {
    const { kind: _kind, text, params, ...entry } = config;
    return { ...entry, sql: text, params: params.map(bindable) };
  };
  const read = (config: SaveAtEndConfig & { kind: "read" }) =>
    store.read(config.text, config.params.map(bindable));
  return {
    async statement(config) {
      if (typeof config === "string") throw new Error(`no transaction for ${config}`);
      const request = config as SaveAtEndConfig;
      if (request.kind === "read") return read(request);
      if (request.kind === "write") await save([recorded(request)]);
      return [];
    },
    async begin(): Promise<StandaloneTransactionConnection> {
      const list: RecordedStatement[] = [];
      const marks = new Map<string, number>();
      return {
        async statement(config) {
          if (typeof config === "string") {
            const [, verb, name] = SAVEPOINT.exec(config) ?? [];
            if (verb === undefined || name === undefined)
              throw new Error(`save-at-end runs no ${config}`);
            if (verb === "savepoint") marks.set(name, list.length);
            else if (verb === "release savepoint") marks.delete(name);
            else list.length = marks.get(name)!;
            return [];
          }
          const request = config as SaveAtEndConfig;
          if (request.kind === "read") return read(request);
          if (request.kind === "pending")
            return list.flatMap((entry) => (entry.pending === undefined ? [] : [entry.pending]));
          list.push(recorded(request));
          return [];
        },
        async end(commit) {
          if (commit) await save(list);
          return false;
        },
        release() {},
      };
    },
  };
}

const idOf = (collection: CollectionDefinition): string => collection.idField ?? "id";
/** Ids are uuids, which the store holds lowercased. */
const sameId = (left: unknown, right: unknown): boolean =>
  typeof left === "string" &&
  typeof right === "string" &&
  left.toLowerCase() === right.toLowerCase();

/** Two logical values of one field, compared as the database compares them for `unique`. */
function sameValue(collection: CollectionDefinition, field: string, left: unknown, right: unknown) {
  const kind = collection.fields[field]?.kind;
  if (kind === "uuid" || kind === "reference") return sameId(left, right);
  if (left instanceof Date && right instanceof Date) return left.getTime() === right.getTime();
  if (kind === "json") return JSON.stringify(left) === JSON.stringify(right);
  return left === right;
}

/** The id and the named fields of a row. */
function picked(
  collection: CollectionDefinition,
  row: Readonly<Record<string, unknown>>,
  returning: readonly string[],
): CollectionWrittenRow {
  return Object.fromEntries(
    [idOf(collection), ...returning].map((field) => [field, row[field] ?? null]),
  );
}

/** Every field of a row as a read returns it: an absent one null, a uuid lowercased. */
function fullRow(
  collection: CollectionDefinition,
  row: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(collection.fields).map(([field, { kind }]) => {
      const value = row[field] ?? null;
      return [
        field,
        (kind === "uuid" || kind === "reference") && typeof value === "string"
          ? value.toLowerCase()
          : value,
      ];
    }),
  );
}

/** The port's writes on a save-at-end engine: checked now, recorded, saved at the end. */
function saveAtEndWrites(
  context: StandaloneWriteContext,
  send: (config: SaveAtEndConfig) => Promise<unknown>,
): StandaloneWrites {
  const { db, input, entityFor, tableFor } = context;
  const collections = Object.values(input.collectionSchema.collections);
  const columnsFor = (collection: CollectionDefinition) =>
    tableFor(collection) as unknown as Record<string, Column>;
  const byId = (collection: CollectionDefinition, id: unknown): SQL =>
    eq(columnsFor(collection)[idOf(collection)]!, id);
  let reads: StandaloneWriter;
  /** A Drizzle reader whose reads go to the store; it decodes rows as a collection read does. */
  const reader = (): StandaloneWriter =>
    (reads ??= context
      .database()
      .dialect.reader(
        async (text, params) => (await send({ kind: "read", text, params })) as unknown[][],
        context.database().relations,
      ));
  const pending = async () => (await send({ kind: "pending" })) as readonly PendingWrite[];
  /** The latest unsaved row of each id the invocation wrote in `collection`, by lowercased id. */
  const ownRows = (writes: readonly PendingWrite[], collection: CollectionDefinition) => {
    const rows = new Map<string, Readonly<Record<string, unknown>> | null>();
    for (const write of writes)
      if (write.collection === collection.key) rows.set(write.id.toLowerCase(), write.row);
    return rows;
  };
  const refuseRead = (entity: string) =>
    new StandaloneDatabaseError("KST_READ_AFTER_UNSAVED_WRITE", { entity });
  /** Saved ids of `collection` whose `field` holds `value`. */
  const savedIds = async (
    collection: CollectionDefinition,
    field: string,
    value: unknown,
  ): Promise<string[]> => {
    const columns = columnsFor(collection);
    const rows = (await reader()
      .select({ id: columns[idOf(collection)]! })
      .from(tableFor(collection))
      .where(eq(columns[field]!, value))) as { id: string }[];
    return rows.map((row) => row.id);
  };
  /** Another row, saved or unsaved, already holds `value` in `field`. */
  const taken = async (
    collection: CollectionDefinition,
    field: string,
    value: unknown,
    id: unknown,
    writes: readonly PendingWrite[],
  ): Promise<boolean> => {
    const own = ownRows(writes, collection);
    for (const [rowId, row] of own)
      if (row !== null && !sameId(rowId, id) && sameValue(collection, field, row[field], value))
        return true;
    return (await savedIds(collection, field, value)).some(
      (rowId) => !sameId(rowId, id) && !own.has(rowId.toLowerCase()),
    );
  };
  const exists = async (
    collection: CollectionDefinition,
    id: unknown,
    writes: readonly PendingWrite[],
  ): Promise<boolean> => {
    const own = ownRows(writes, collection).get(String(id).toLowerCase());
    if (own !== undefined) return own !== null;
    return (await savedIds(collection, idOf(collection), id)).length > 0;
  };
  /** Unique and reference checks of `fields` of a row, against saved rows and the list. */
  const check = async (
    collection: CollectionDefinition,
    row: Readonly<Record<string, unknown>>,
    fields: readonly string[],
    writes: readonly PendingWrite[],
  ): Promise<void> => {
    const entity = entityFor(collection);
    for (const field of fields) {
      const spec = entity.fields[field];
      const value = row[field];
      if (spec === undefined || value === null || value === undefined) continue;
      if (
        spec.unique === true &&
        (await taken(collection, field, value, row[idOf(collection)], writes))
      )
        throw new StandaloneDatabaseError("KST_UNIQUE_FIELD_CONFLICT", {
          entity: entity.name,
          field,
        });
      if (spec.type.kind !== "reference") continue;
      const targetEntity = spec.type.entity;
      const target = collections.find((candidate) => candidate.entity === targetEntity);
      if (target !== undefined && !(await exists(target, value, writes)))
        throw new StandaloneDatabaseError("KST_REFERENCE_CONSTRAINT_VIOLATED", {
          reason: "missing-target",
          sourceEntity: entity.name,
          field,
          targetEntity,
          // A validated reference is a uuid string.
          targetId: value as string,
        });
    }
  };
  /** A saved or unsaved row that references `id` of `collection`, which a delete would orphan. */
  const referencing = async (
    collection: CollectionDefinition,
    id: string,
    writes: readonly PendingWrite[],
  ): Promise<{ sourceEntity: string; field: string } | undefined> => {
    for (const source of collections) {
      const entity: EntityStatement = entityFor(source);
      for (const [field, spec] of Object.entries(entity.fields)) {
        if (spec.type.kind !== "reference" || spec.type.entity !== collection.entity) continue;
        const own = ownRows(writes, source);
        const found =
          [...own.values()].some((row) => row !== null && sameId(row[field], id)) ||
          (await savedIds(source, field, id)).some((rowId) => !own.has(rowId.toLowerCase()));
        if (found) return { sourceEntity: entity.name, field };
      }
    }
    return undefined;
  };
  /** `id` under `where` (its guard), as one condition on the collection's table. */
  const matching = (
    collection: CollectionDefinition,
    id: string,
    where: Readonly<Record<string, unknown>> | undefined,
  ): SQL =>
    where === undefined
      ? byId(collection, id)
      : and(
          renderCollectionGuard(context.database(), collection.key, where).condition,
          byId(collection, id),
        )!;
  /** A statement that inserts into the guard table's `column` when `failing` holds, failing the commit. */
  const guardStatement = (
    column: string,
    failing: SQL,
    guard: Guard,
  ): SaveAtEndConfig & { kind: "write" } => {
    const query = db.dialect.sqlToQuery(
      sql`insert into ${sql.identifier(WRITE_GUARD.table)} (${sql.identifier(column)}) select 1 where ${failing}`,
    ) as { sql: string; params: unknown[] };
    return { kind: "write", text: query.sql, params: query.params, guard };
  };
  /**
   * The row an update or remove changes, decided now under its `where`: the unsaved row by its
   * values, else the saved row read now. Its guard statement, recorded just before the write, fails
   * the commit if by then the row is gone or no longer matches `where`; an unsaved row without a
   * `where` needs none. Undefined when there is no such row.
   */
  const target = async (
    collection: CollectionDefinition,
    id: string,
    where: Readonly<Record<string, unknown>> | undefined,
    writes: readonly PendingWrite[],
    op: "update" | "remove",
  ): Promise<
    | { row: Readonly<Record<string, unknown>>; guard?: SaveAtEndConfig & { kind: "write" } }
    | undefined
  > => {
    const guard = (): SaveAtEndConfig & { kind: "write" } =>
      guardStatement(
        WRITE_GUARD.stale.column,
        sql`not exists (select 1 from ${tableFor(collection)} where ${matching(collection, id, where)})`,
        { check: "stale", op, entity: collection.entity, id },
      );
    const own = ownRows(writes, collection).get(id.toLowerCase());
    if (own !== undefined) {
      if (own === null) return undefined;
      if (where === undefined) return { row: own };
      const verdict = rowVerdict(collection, where as LogicalWhere, own);
      if (verdict === undefined) throw refuseRead(collection.entity);
      return verdict ? { row: own, guard: guard() } : undefined;
    }
    if (where !== undefined && whereReadsRelation(collection, where)) {
      const written = new Set(writes.map((write) => write.entity));
      const hit = collectionGuardRelationReads(input.collectionSchema, collection.key, where).find(
        (entity) => written.has(entity),
      );
      if (hit !== undefined) throw refuseRead(hit);
    }
    const rows = (await reader()
      .select()
      .from(tableFor(collection))
      .where(matching(collection, id, where))
      .limit(1)) as Record<string, unknown>[];
    return rows.length === 0 ? undefined : { row: fullRow(collection, rows[0]!), guard: guard() };
  };
  const write = (
    collection: CollectionDefinition,
    query: { sql: string; params: unknown[] },
    id: string,
    row: Readonly<Record<string, unknown>> | null,
  ) =>
    send({
      kind: "write",
      text: query.sql,
      params: query.params,
      pending: { entity: collection.entity, collection: collection.key, id, row },
    });
  const insert: StandaloneWrites["insert"] = async (collection, raw, _operation, returning) => {
    const prepared = context.prepare(collection, raw);
    const row = fullRow(collection, prepared);
    await check(collection, row, Object.keys(row), await pending());
    await write(
      collection,
      db.insert(tableFor(collection)).values(prepared).toSQL(),
      row[idOf(collection)] as string,
      row,
    );
    return picked(collection, row, returning);
  };
  return {
    async query(statement) {
      const written = new Set((await pending()).map((write) => write.entity));
      const hit = statement.reach.reads.find((entity) => written.has(entity));
      if (hit !== undefined) throw refuseRead(hit);
      return (await send({
        kind: "read",
        text: statement.sql,
        params: statement.params,
      })) as unknown[];
    },
    insert,
    async insertMany(collection, rows, operation, returning) {
      const written: CollectionWrittenRow[] = [];
      for (const row of rows) written.push(await insert(collection, row, operation, returning));
      return written;
    },
    async update(collection, id, raw, _operation, returning, guard, increments) {
      const values = context.prepareUpdate(collection, raw);
      const writes = await pending();
      const current = await target(collection, id, guard, writes, "update");
      if (current === undefined) return undefined;
      const row = fullRow(collection, { ...current.row, ...values });
      for (const [field, n] of Object.entries(increments ?? {}))
        row[field] = ((current.row[field] as number | null) ?? 0) + n;
      await check(
        collection,
        row,
        [...Object.keys(values), ...Object.keys(increments ?? {})],
        writes,
      );
      if (current.guard !== undefined) await send(current.guard);
      const set =
        increments === undefined
          ? values
          : { ...values, ...collectionIncrementSet(columnsFor(collection), increments) };
      await write(
        collection,
        db.update(tableFor(collection)).set(set).where(byId(collection, id)).toSQL(),
        id,
        row,
      );
      return picked(collection, row, returning);
    },
    async remove(collection, id, _operation, returning, guard) {
      const writes = await pending();
      const current = await target(collection, id, guard, writes, "remove");
      if (current === undefined) return undefined;
      const source = await referencing(collection, id, writes);
      if (source !== undefined)
        throw new StandaloneDatabaseError("KST_REFERENCE_CONSTRAINT_VIOLATED", {
          reason: "restrict-delete",
          ...source,
          targetEntity: collection.entity,
          targetId: id,
        });
      if (current.guard !== undefined) await send(current.guard);
      await write(
        collection,
        db.delete(tableFor(collection)).where(byId(collection, id)).toSQL(),
        id,
        null,
      );
      return picked(collection, current.row, returning);
    },
    async checkAtSave(collection, condition, count, refusal) {
      await send(
        guardStatement(
          WRITE_GUARD.denied.column,
          sql`(select count(*) from ${tableFor(collection)} where ${condition}) <> ${count}`,
          { check: "denied", refusal },
        ),
      );
    },
    async holdAtSave(collection, id, condition) {
      await send(
        guardStatement(
          WRITE_GUARD.stale.column,
          sql`not exists (select 1 from ${tableFor(collection)} where ${and(condition, byId(collection, id))})`,
          { check: "stale", op: "update", entity: collection.entity, id },
        ),
      );
    },
    async pendingRow(collection, id) {
      const own = ownRows(await pending(), collection).get(id.toLowerCase());
      return own === undefined ? undefined : own;
    },
  };
}

/**
 * Binds the export's collection operations to a save-at-end store. Every request scope and every
 * operation's own transaction records its writes and saves them through `store.commit` when it
 * ends; `commit` (the project's `data.database.commit`) chooses between one list per handler and
 * one per operation. Schema migrations are the store's.
 */
export function connectSaveAtEnd(
  input: StandaloneCollectionSchema,
  options: {
    readonly store: SaveAtEndStore;
    readonly commit?: CommitMode;
    readonly currentUser?: StandaloneCurrentUser;
  },
): void {
  const engine = saveAtEndEngine(options.store, input);
  installStandaloneEngine(engine, options.commit ?? "transaction");
  const send = (config: SaveAtEndConfig) => scopedStatement(engine, config);
  // Builds the statements the port records; it runs none. A SQLite project admits no raw Drizzle.
  const refuse = () => Promise.reject(new Error("a save-at-end export runs no raw Drizzle"));
  const database = proxyDrizzle(
    { all: refuse, get: refuse, run: refuse },
    { codecs: nodeSQLiteCodecs },
  );
  installCollectionPort(
    database,
    input,
    {
      dialect: collectionDialect,
      rows: async (_db, statement) =>
        (await send({ kind: "read", text: statement.sql, params: statement.params })) as unknown[],
      // A transaction of its own is a request scope of its own: one list, saved when it ends.
      own: (db, run) =>
        runInRequestScope({ kind: "server-function" }, () => run(db), undefined, "transaction"),
      writes: (context) => saveAtEndWrites(context, send),
    },
    options,
  );
}
