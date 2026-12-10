import { AsyncLocalStorage } from "node:async_hooks";
import { isProxy } from "node:util/types";

import {
  createWorkQueue,
  DatabasePortRefusal,
  normalizeDatabaseVehicleFailure as normalizeUnguardedFailure,
  sqlstateOf,
  structuredField,
  vehicleError as unguardedVehicleError,
  type DatabaseProviderKind,
  type DatabaseResultExpectation,
  type DatabaseRowMode,
  type DatabaseTransactionOptions,
  type DatabaseVehicleError,
  type DatabaseVehicleFailure,
  type DatabaseVehicleOperation,
  type DriverResult,
  type NormalizedDatabaseParameter,
  type SerializedDatabaseSession,
  type SerializedDatabaseSource,
  type SerializedPreviewSession,
} from "@karst/os/database-source";
import { SqliteDatabaseFileRefusal } from "@karst/os/sqlite-connection";
import { workCount, workTimedAsync } from "@karst/crypto/work";

export { createWorkQueue, DatabasePortRefusal };
export {
  readDatabaseVehicleFailure,
  type DatabasePortRefusalKind,
  type DatabaseProviderKind,
  type DatabaseResultExpectation,
  type DatabaseRowMode,
  type DatabaseTransactionOptions,
  type DatabaseVehicleFailure,
  type DatabaseVehicleOperation,
  type NormalizedDatabaseParameter,
  type SerializedDatabaseSession,
  type SerializedDatabaseSource,
  type SerializedPreviewSession,
} from "@karst/os/database-source";

export const DATABASE_STATEMENT_MAX_SQL_BYTES = 256 * 1024;
export const DATABASE_STATEMENT_MAX_PARAMS = 65_535;
export const DATABASE_STATEMENT_MAX_PARAM_BYTES = 8 * 1024 * 1024;

export type DatabaseJsonValue =
  | null
  | boolean
  | number
  | string
  | readonly DatabaseJsonValue[]
  | { readonly [key: string]: DatabaseJsonValue };

export type DatabaseParameter = DatabaseJsonValue | bigint | Uint8Array | ArrayBuffer;

export interface DatabaseStatement {
  readonly sql: string;
  readonly params: readonly DatabaseParameter[];
  readonly result: DatabaseResultExpectation;
  readonly rowMode?: DatabaseRowMode;
}

/** The statement {@link DatabasePort.readStatement} takes: it expects rows, not an affected count. */
export interface DatabaseReadStatement extends DatabaseStatement {
  readonly result: "rows";
}

export interface DatabaseRowsResult {
  readonly kind: "rows";
  readonly rows: readonly unknown[];
}

interface DatabaseAffectedRowsResult {
  readonly kind: "affected-rows";
  readonly rows: readonly unknown[];
  readonly affectedRows: number;
}

export type DatabaseStatementResult = DatabaseRowsResult | DatabaseAffectedRowsResult;

const SESSION_BRAND: unique symbol = Symbol("DatabaseSession");

/**
 * One callback-scoped database capability. It deliberately has no transaction
 * identity, lifecycle method, driver handle or unscoped fallback.
 */
export interface DatabaseSession {
  readonly [SESSION_BRAND]: true;
  execute(statement: DatabaseStatement): Promise<DatabaseStatementResult>;
}

/** The transaction-scoped executor handed from the vehicle to one physical-module binder. */
export interface ClaimedDatabaseSessionExecutor {
  /** The port's provider, which selects the SQL the claimant writes. */
  readonly provider: DatabaseProviderKind;
  execute(statement: DatabaseStatement): Promise<DatabaseStatementResult>;
  /**
   * Run `start` and, when it returns a promise, count that work as the session's and the open
   * rollback boundary's until it settles, for an operation that may yield before its first
   * statement. The boundary is read before `start` runs, so work that opens a boundary is never
   * in that boundary's pending set.
   */
  track<T>(start: () => T): T;
}

/**
 * Package-private application assembly authority. It is deliberately absent
 * from the package barrel and from the general physical-module claim.
 */
export interface ApplicationAssemblyDatabaseExecutor extends ClaimedDatabaseSessionExecutor {
  /**
   * Run work behind the adapter's one fixed rollback boundary. A return releases
   * the boundary. A throw rolls work back to it, releases it, then rethrows.
   * The outer DatabasePort callback remains the sole transaction owner.
   */
  rollbackBoundary<T>(callback: () => T | Promise<T>): Promise<T>;
  /**
   * Open one adapter-internal savepoint around a single collection operation.
   * Each savepoint has a session-unique name. `rollback` undoes the operation's
   * statements and leaves the transaction usable; `release` keeps them. Either
   * settles the savepoint once; a failed control statement poisons the session.
   */
  operationSavepoint(): Promise<DatabaseOperationSavepoint>;
  /**
   * True after PostgreSQL failed a statement and no savepoint rollback has restored the
   * transaction since: every later statement fails and COMMIT ends as ROLLBACK. Always false on
   * SQLite, which fails only the statement.
   */
  transactionAborted(): boolean;
}

export interface DatabaseOperationSavepoint {
  release(): Promise<void>;
  rollback(): Promise<void>;
}

export interface DatabasePort {
  /** Selects the host-written SQL for this port's database. Absent reads as Postgres. */
  readonly provider?: DatabaseProviderKind;
  /** Adapter-owned read-write transaction. Return commits; throw rolls back. */
  transaction<T>(
    callback: (session: DatabaseSession) => T | Promise<T>,
    options?: DatabaseTransactionOptions,
  ): Promise<T>;
  /**
   * One read-only repeatable-read snapshot for a head observation plus query; PGlite and SQLite
   * open it on first use. Aborting `signal` refuses the session's later statements with `snapshot-cancelled`,
   * drops a queued snapshot before it opens, and rolls back and releases an open one as soon as
   * its in-flight statement (if any) ends. The result is `snapshot-cancelled`; the callback may
   * still be running and is not awaited.
   */
  readSnapshot<T>(
    callback: (session: DatabaseSession) => T | Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>;
  /**
   * One preview transaction: a snapshot that `preview.temporary` may add temporary objects to
   * before it turns read-only, and that always rolls back. On PGlite and SQLite `preview.opening`
   * runs at its turn on the connection; a throw refuses the preview with that throw and sends
   * nothing. Then, in order:
   *
   * 1. `pg` takes `preview.shapeLocks` as session-level shared advisory locks before its `BEGIN`,
   *    so the snapshot cannot predate a save that held them; PGlite and SQLite take none.
   * 2. `BEGIN`: REPEATABLE READ on `pg` and PGlite, a deferred `BEGIN` on SQLite (no write lock).
   * 3. `preview.check` on a session of its own; a throw refuses the preview with that throw.
   * 4. `callback(session, metadata)`. Before the first statement on `session` the port runs
   *    `preview.temporary`, each one host-written statement, and then turns the transaction
   *    read-only (`SET TRANSACTION READ ONLY`, or SQLite's `query_only`): Postgres refuses DDL in
   *    a read-only transaction, so the two come together. `session` then reads as
   *    `readSnapshot`'s, its writes refused, and a callback that runs nothing on it creates
   *    nothing. `metadata` shares the transaction and snapshot and runs neither: it is for
   *    host-written reads of tables no temporary object presents (Karst's own), and its
   *    statements before the switch run read-write. A failed temporary statement fails the
   *    statement that waited for it, every later one on `session`, and the preview, though the
   *    callback returns.
   * 5. `ROLLBACK` on every path, `query_only` off, then `pg` drops its advisory locks. On `pg` and
   *    SQLite a rollback that fails, or a temporary object still there after it, closes the
   *    connection. A PGlite preview never commits, and its worker stops on a failed rollback.
   *
   * `signal` cancels as `readSnapshot`'s does, and on PGlite and SQLite the 1 s idle limit applies.
   * Those hold one connection, so the preview queues every other use of the database while it is
   * open: `check` and `callback` must not await work the preview does not own.
   */
  previewSnapshot<T>(
    preview: DatabasePreview,
    callback: (session: DatabaseSession, metadata: DatabaseSession) => T | Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>;
  /**
   * One read statement, for a read that is exactly one statement: it sees one snapshot by itself, so
   * it needs no `readSnapshot`. It holds nothing afterwards.
   *
   * - `pg`: one extended query on a pool connection, with no `begin` or `commit`.
   * - PGlite: the source's `query`, behind this port's queue. On a borrowed source that is one
   *   `query` frame with no lease (`pglite-transport.ts`), which the worker runs between transactions.
   * - SQLite: one statement on the connection's queue, between transactions.
   *
   * It takes a statement and no callback, and a text of several statements fails: both Postgres
   * drivers' extended protocol refuses it, and the SQLite source refuses it itself. Nothing enforces read-only: neither driver has a read-only mode that costs
   * no round trip, so this is for selects the host wrote, and authored SQL stays on the session.
   *
   * It fails as `session.execute` does: a `DatabaseVehicleFailure` with no driver error, and the
   * same refusals. `nested-transaction` is one of them, because inside a transaction this would miss
   * that transaction's writes on `pg` and queue behind it forever on PGlite and SQLite.
   */
  readStatement(statement: DatabaseReadStatement): Promise<DatabaseRowsResult>;
}

/** What `DatabasePort.previewSnapshot` sets up before its callback reads. */
export interface DatabasePreview {
  /** Entity names; each lock is the one shape code takes, keyed `hashtextextended(name, 0)`. */
  readonly shapeLocks: readonly string[];
  /**
   * On PGlite and SQLite, at the preview's turn on their one connection, before `BEGIN`: a throw
   * refuses the preview with that throw, and nothing reaches the database. `pg` does not call it:
   * its shape locks keep a save's shape commit and a preview apart.
   */
  readonly opening?: () => void;
  /** In the preview's snapshot, before the temporary DDL. A throw refuses the preview. */
  readonly check?: (session: DatabaseSession) => unknown;
  /**
   * Host-written DDL for temporary objects, one statement each, run before the first statement on
   * the callback's `session`.
   */
  readonly temporary: readonly string[];
}

export interface DatabasePortOptions {
  /** Browser host callbacks own a fresh session; they cannot rely on Node continuation scope. */
  readonly contextMode?: "node-async-local" | "explicit-browser";
  /** Total parameter bytes one statement may bind. Defaults to {@link DATABASE_STATEMENT_MAX_PARAM_BYTES}. */
  readonly maxParameterBytes?: number;
  /**
   * The port runs only SQL the host wrote, whose byte targets are `bytea`. No bytes are counted, a
   * byte parameter is not copied, because the host holds it unchanged until the statement settles,
   * and `pg` binds it in binary (see `pgParameter`), so authored SQL must never reach this port.
   * SQLite binds bytes as a BLOB either way.
   */
  readonly hostWritten?: boolean;
}

interface PgPreparedQuery {
  readonly text: string;
  readonly values: unknown[];
  readonly rowMode?: "array";
  readonly queryMode: "extended";
}

interface PgSessionSource {
  query(statement: string | PgPreparedQuery, params?: unknown[]): Promise<DriverResult>;
  release(error?: Error | boolean): void;
  on?(event: "error", listener: (error: Error) => void): unknown;
  removeListener?(event: "error", listener: (error: Error) => void): unknown;
}

export interface PgPoolSource {
  connect(): Promise<PgSessionSource>;
}

interface PGliteSessionSource {
  query(
    sql: string,
    params?: unknown[],
    options?: { readonly rowMode: DatabaseRowMode },
  ): Promise<DriverResult>;
  /**
   * A preview transaction's temporary DDL statement (`SerializedPreviewSession.temporary`): a
   * borrowed source marks its lease, so the frame server vacuums the catalogs after it. Without
   * it the port runs the statement through `query`.
   */
  temporary?(sql: string): Promise<unknown>;
}

export interface PGliteDatabaseSource extends PGliteSessionSource {
  /**
   * `preview` marks a preview transaction, which the port always rolls back. A borrowed source
   * begins it as a preview lease, whose commit the frame server refuses; PGlite itself ignores it.
   */
  transaction<T>(
    callback: (session: PGliteSessionSource) => Promise<T>,
    options?: { readonly preview: true },
  ): Promise<T>;
}

interface RollbackBoundaryScope {
  readonly owner: ScopedDatabaseSession;
  readonly pending: Set<Promise<unknown>>;
  open: boolean;
}

const transactionScope = new AsyncLocalStorage<true>();
const rollbackBoundaryScope = new AsyncLocalStorage<RollbackBoundaryScope>();
const sqlEncoder = new TextEncoder();
const ROLLBACK_BOUNDARY_NAME = "karst_database_rollback_boundary";
const OPEN_ROLLBACK_BOUNDARY_SQL = `savepoint ${ROLLBACK_BOUNDARY_NAME}`;
const ROLLBACK_TO_BOUNDARY_SQL = `rollback to savepoint ${ROLLBACK_BOUNDARY_NAME}`;
const RELEASE_ROLLBACK_BOUNDARY_SQL = `release savepoint ${ROLLBACK_BOUNDARY_NAME}`;
const OPERATION_SAVEPOINT_PREFIX = "karst_collection_operation_";

function safeInstanceOf<T>(value: unknown, constructor: new (...args: never[]) => T): value is T {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return false;
  if (isProxy(value)) return false;
  try {
    return value instanceof constructor;
  } catch {
    return false;
  }
}

/** KST_SQLITE_FILE_REFUSED from a lazy SQLite source opening its file: it keeps its code and repair. */
const isFileRefusal = (error: unknown): boolean => safeInstanceOf(error, SqliteDatabaseFileRefusal);

/**
 * PostgreSQL failed the statement at ERROR severity: the session lives on and its transaction is
 * aborted. `severity` is PostgreSQL's own field (pg and PGlite), so a Node errno that also looks
 * like a SQLSTATE (EPIPE) is a connection failure, not an abort; FATAL and PANIC end the session.
 */
function abortsTransaction(error: unknown): boolean {
  if (isProxy(error)) return false;
  const severity = structuredField(error, "severity");
  return (
    sqlstateOf(error) !== undefined &&
    typeof severity === "string" &&
    severity !== "FATAL" &&
    severity !== "PANIC"
  );
}

/**
 * Decode only finite provider fields. Driver name, constructor and prose are irrelevant. Authored
 * code may have thrown `error`, and a proxy's fields are never read: it decodes as having none.
 */
export function normalizeDatabaseVehicleFailure(
  provider: DatabaseProviderKind,
  error: unknown,
  operation: DatabaseVehicleOperation = "statement",
): DatabaseVehicleFailure {
  return normalizeUnguardedFailure(provider, isProxy(error) ? undefined : error, operation);
}

export function vehicleError(
  provider: DatabaseProviderKind,
  error: unknown,
  operation: DatabaseVehicleOperation,
): DatabaseVehicleError {
  return unguardedVehicleError(provider, isProxy(error) ? undefined : error, operation);
}

type SessionControlOperation = Extract<
  DatabaseVehicleOperation,
  | "rollback-boundary-open"
  | "rollback-boundary-rollback"
  | "rollback-boundary-release"
  | "operation-savepoint-open"
  | "operation-savepoint-rollback"
  | "operation-savepoint-release"
>;

function boundaryVehicleError(
  provider: DatabaseProviderKind,
  error: unknown,
  operation: SessionControlOperation,
): DatabaseVehicleError {
  return vehicleError(provider, error, operation);
}

function plainPrototype(value: object, expected: object): boolean {
  if (isProxy(value)) return false;
  try {
    return Object.getPrototypeOf(value) === expected;
  } catch {
    return false;
  }
}

function ownDataDescriptors(value: object): ReadonlyMap<PropertyKey, PropertyDescriptor> {
  if (isProxy(value)) throw new DatabasePortRefusal("statement-malformed");
  try {
    const entries = Reflect.ownKeys(value).map(
      (key) => [key, Object.getOwnPropertyDescriptor(value, key)!] as const,
    );
    if (entries.some(([, descriptor]) => !("value" in descriptor))) {
      throw new DatabasePortRefusal("statement-malformed");
    }
    return new Map(entries);
  } catch (error) {
    if (safeInstanceOf(error, DatabasePortRefusal)) throw error;
    throw new DatabasePortRefusal("statement-malformed");
  }
}

function denseArrayValues(value: readonly unknown[]): readonly unknown[] {
  if (!plainPrototype(value, Array.prototype)) {
    throw new DatabasePortRefusal("statement-malformed");
  }
  const descriptors = ownDataDescriptors(value);
  const length = descriptors.get("length")?.value;
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new DatabasePortRefusal("statement-malformed");
  }
  const allowedKeys = new Set<PropertyKey>(["length"]);
  const values: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const key = String(index);
    const descriptor = descriptors.get(key);
    if (descriptor === undefined || !("value" in descriptor)) {
      throw new DatabasePortRefusal("statement-malformed");
    }
    allowedKeys.add(key);
    values.push(descriptor.value);
  }
  if ([...descriptors.keys()].some((key) => !allowedKeys.has(key))) {
    throw new DatabasePortRefusal("statement-malformed");
  }
  return values;
}

function jsonText(value: unknown, ancestors: WeakSet<object>, depth = 0): string {
  if (depth > 64) throw new DatabasePortRefusal("statement-malformed");
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new DatabasePortRefusal("statement-malformed");
    return JSON.stringify(value);
  }
  if (typeof value !== "object" || isProxy(value) || ancestors.has(value)) {
    throw new DatabasePortRefusal("statement-malformed");
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const values = denseArrayValues(value);
      return `[${values.map((entry) => jsonText(entry, ancestors, depth + 1)).join(",")}]`;
    }
    if (!plainPrototype(value, Object.prototype)) {
      throw new DatabasePortRefusal("statement-malformed");
    }
    const descriptors = ownDataDescriptors(value);
    const entries: string[] = [];
    for (const [key, descriptor] of descriptors) {
      if (typeof key !== "string" || descriptor.enumerable !== true || !("value" in descriptor)) {
        throw new DatabasePortRefusal("statement-malformed");
      }
      entries.push(`${JSON.stringify(key)}:${jsonText(descriptor.value, ancestors, depth + 1)}`);
    }
    return `{${entries.join(",")}}`;
  } finally {
    ancestors.delete(value);
  }
}

/** An infinite limit is what marks a host-written statement inside this module, so no option can ask for one. */
function statementParameterLimit(options: DatabasePortOptions): number {
  if (options.hostWritten === true) return Number.POSITIVE_INFINITY;
  const limit = options.maxParameterBytes ?? DATABASE_STATEMENT_MAX_PARAM_BYTES;
  if (!Number.isFinite(limit)) throw new TypeError("maxParameterBytes must be finite");
  return limit;
}

function normalizedParameter(
  value: DatabaseParameter,
  hostWritten: boolean,
): NormalizedDatabaseParameter {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new DatabasePortRefusal("statement-malformed");
    return value;
  }
  if (typeof value === "bigint") return value;
  if (typeof value !== "object" || isProxy(value)) {
    throw new DatabasePortRefusal("statement-malformed");
  }
  if (plainPrototype(value, Uint8Array.prototype)) {
    try {
      return hostWritten ? (value as Uint8Array) : (value as Uint8Array).slice();
    } catch {
      throw new DatabasePortRefusal("statement-malformed");
    }
  }
  if (plainPrototype(value, ArrayBuffer.prototype)) {
    try {
      return new Uint8Array(hostWritten ? (value as ArrayBuffer) : (value as ArrayBuffer).slice(0));
    } catch {
      throw new DatabasePortRefusal("statement-malformed");
    }
  }
  return jsonText(value, new WeakSet<object>());
}

function normalizedParameterBytes(value: NormalizedDatabaseParameter): number {
  if (value === null) return 4;
  if (value instanceof Uint8Array) return 2 + value.byteLength * 2;
  return sqlEncoder.encode(String(value)).byteLength;
}

/**
 * Hex text is the safe form for authored SQL: Postgres parses it by the parameter's type, so bytes
 * bound to `$1::int4` or `$1::uuid` refuse. In binary those bytes would be read as that type's wire
 * format and succeed. Hex costs a large value an encode here, a larger write in `pg`, twice the bytes
 * on the socket and a decode in Postgres, so host-written SQL, whose byte targets are `bytea`, binds
 * binary.
 */
function pgParameter(
  value: NormalizedDatabaseParameter,
  hostWritten: boolean,
): null | boolean | number | string | Buffer {
  if (typeof value === "bigint") return String(value);
  if (!(value instanceof Uint8Array)) return value;
  const view = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return hostWritten ? view : `\\x${view.toString("hex")}`;
}

interface NormalizedDatabaseStatement {
  readonly sql: string;
  readonly params: readonly NormalizedDatabaseParameter[];
  readonly result: DatabaseResultExpectation;
  readonly rowMode: DatabaseRowMode;
}

/**
 * Split enumerated SQL on statement boundaries without treating function-body
 * or dollar-quoted semicolons as separators. This is the one vehicle lexer.
 */
export function splitDatabaseSqlStatements(source: string): readonly string[] {
  const statements: string[] = [];
  let start = 0;
  let index = 0;
  let quote: "'" | '"' | null = null;
  while (index < source.length) {
    const character = source[index]!;
    if (quote !== null) {
      if (character === quote && source[index + 1] === quote) {
        index += 2;
        continue;
      }
      if (character === quote) quote = null;
      index += 1;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      index += 1;
      continue;
    }
    if (character === "-" && source[index + 1] === "-") {
      index += 2;
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (character === "/" && source[index + 1] === "*") {
      index += 2;
      let depth = 1;
      while (index < source.length && depth > 0) {
        if (source[index] === "/" && source[index + 1] === "*") {
          depth += 1;
          index += 2;
        } else if (source[index] === "*" && source[index + 1] === "/") {
          depth -= 1;
          index += 2;
        } else index += 1;
      }
      continue;
    }
    if (character === "$") {
      let end = index + 1;
      while (end < source.length && /[a-z0-9_]/i.test(source[end]!)) end += 1;
      if (source[end] === "$") {
        const delimiter = source.slice(index, end + 1);
        const close = source.indexOf(delimiter, end + 1);
        if (close === -1) {
          const tail = source.slice(start).trim();
          return Object.freeze(tail.length === 0 ? statements : [...statements, tail]);
        }
        index = close + delimiter.length;
        continue;
      }
    }
    if (character === ";") {
      const statement = source.slice(start, index).trim();
      if (statement.length > 0) statements.push(statement);
      start = index + 1;
    }
    index += 1;
  }
  const tail = source.slice(start).trim();
  if (tail.length > 0) statements.push(tail);
  return Object.freeze(statements);
}

function containsTransactionControlSql(sql: string): boolean {
  const statements: string[][] = [[]];
  let index = 0;
  let quote: "'" | '"' | null = null;
  while (index < sql.length) {
    const character = sql[index]!;
    if (quote !== null) {
      if (character === quote && sql[index + 1] === quote) {
        index += 2;
        continue;
      }
      if (character === quote) quote = null;
      index += 1;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      index += 1;
      continue;
    }
    if (character === "-" && sql[index + 1] === "-") {
      index += 2;
      while (index < sql.length && sql[index] !== "\n") index += 1;
      continue;
    }
    if (character === "/" && sql[index + 1] === "*") {
      index += 2;
      let depth = 1;
      while (index < sql.length && depth > 0) {
        if (sql[index] === "/" && sql[index + 1] === "*") {
          depth += 1;
          index += 2;
        } else if (sql[index] === "*" && sql[index + 1] === "/") {
          depth -= 1;
          index += 2;
        } else index += 1;
      }
      continue;
    }
    if (character === ";") {
      statements.push([]);
      index += 1;
      continue;
    }
    if (character === "$") {
      let end = index + 1;
      while (end < sql.length && /[a-z0-9_]/i.test(sql[end]!)) end += 1;
      if (sql[end] === "$") {
        const delimiter = sql.slice(index, end + 1);
        const close = sql.indexOf(delimiter, end + 1);
        if (close === -1) return true;
        index = close + delimiter.length;
        continue;
      }
      index += 1;
      continue;
    }
    if (/[a-z_]/i.test(character)) {
      const start = index;
      index += 1;
      while (index < sql.length && /[a-z0-9_$]/i.test(sql[index]!)) index += 1;
      statements[statements.length - 1]!.push(sql.slice(start, index).toLowerCase());
      continue;
    }
    index += 1;
  }
  if (quote !== null) return true;
  return statements.some((words) => {
    const first = words[0];
    if (
      first === "begin" ||
      first === "commit" ||
      first === "rollback" ||
      first === "savepoint" ||
      first === "release" ||
      first === "abort" ||
      first === "end"
    )
      return true;
    const isSessionCharacteristics = (offset: number): boolean =>
      words[offset] === "session" &&
      words[offset + 1] === "characteristics" &&
      words[offset + 2] === "as" &&
      words[offset + 3] === "transaction";
    return (
      (first === "set" && words[1] === "transaction") ||
      (first === "set" && isSessionCharacteristics(1)) ||
      (first === "set" &&
        (words[1] === "local" || words[1] === "session") &&
        isSessionCharacteristics(2)) ||
      (first === "start" && words[1] === "transaction") ||
      (first === "prepare" && words[1] === "transaction")
    );
  });
}

function validatedStatement(
  statement: DatabaseStatement,
  maxParameterBytes: number,
): NormalizedDatabaseStatement {
  if (typeof statement !== "object" || statement === null || isProxy(statement)) {
    throw new DatabasePortRefusal("statement-malformed");
  }
  const descriptors = ownDataDescriptors(statement);
  const sql = descriptors.get("sql")?.value;
  const rawParams = descriptors.get("params")?.value;
  const result = descriptors.get("result")?.value;
  const rowModeDescriptor = descriptors.get("rowMode");
  const rowMode = rowModeDescriptor === undefined ? "object" : rowModeDescriptor.value;
  const allowedKeys = new Set<PropertyKey>(["sql", "params", "result", "rowMode"]);
  if (
    !plainPrototype(statement, Object.prototype) ||
    (descriptors.size !== 3 && descriptors.size !== 4) ||
    [...descriptors.keys()].some((key) => !allowedKeys.has(key)) ||
    typeof sql !== "string" ||
    sql.length === 0 ||
    !Array.isArray(rawParams) ||
    isProxy(rawParams) ||
    (result !== "rows" && result !== "affected-rows") ||
    (rowMode !== "object" && rowMode !== "array")
  ) {
    throw new DatabasePortRefusal("statement-malformed");
  }
  if (containsTransactionControlSql(sql)) {
    throw new DatabasePortRefusal("transaction-control");
  }
  const parameters = denseArrayValues(rawParams);
  if (
    sqlEncoder.encode(sql).byteLength > DATABASE_STATEMENT_MAX_SQL_BYTES ||
    parameters.length > DATABASE_STATEMENT_MAX_PARAMS
  ) {
    throw new DatabasePortRefusal("statement-limit");
  }
  const hostWritten = maxParameterBytes === Number.POSITIVE_INFINITY;
  let totalParameterBytes = 0;
  const normalized = parameters.map((parameter) => {
    const value = normalizedParameter(parameter as DatabaseParameter, hostWritten);
    if (!hostWritten) {
      totalParameterBytes += normalizedParameterBytes(value);
      if (totalParameterBytes > maxParameterBytes) {
        throw new DatabasePortRefusal("statement-limit");
      }
    }
    return value;
  });
  return Object.freeze({ sql, params: Object.freeze(normalized), result, rowMode });
}

function validatedReadStatement(
  statement: DatabaseReadStatement,
  maxParameterBytes: number,
): NormalizedDatabaseStatement {
  const admitted = validatedStatement(statement, maxParameterBytes);
  if (admitted.result !== "rows") throw new DatabasePortRefusal("statement-malformed");
  return admitted;
}

function resultDataField(result: unknown, field: "rows" | "rowCount" | "affectedRows"): unknown {
  if ((typeof result !== "object" || result === null) && typeof result !== "function") {
    throw new DatabasePortRefusal("result-malformed");
  }
  if (isProxy(result)) throw new DatabasePortRefusal("result-malformed");
  try {
    const descriptor = Object.getOwnPropertyDescriptor(result, field);
    if (descriptor === undefined || !("value" in descriptor)) {
      throw new DatabasePortRefusal(
        field === "rows" ? "result-malformed" : "affected-count-malformed",
      );
    }
    return descriptor.value;
  } catch (error) {
    if (safeInstanceOf(error, DatabasePortRefusal)) throw error;
    throw new DatabasePortRefusal(
      field === "rows" ? "result-malformed" : "affected-count-malformed",
    );
  }
}

function resultArrayValues(value: unknown): readonly unknown[] {
  if (!Array.isArray(value) || !plainPrototype(value, Array.prototype)) {
    throw new DatabasePortRefusal("result-malformed");
  }
  let descriptors: ReadonlyMap<PropertyKey, PropertyDescriptor>;
  try {
    if (isProxy(value)) throw new DatabasePortRefusal("result-malformed");
    const entries = Reflect.ownKeys(value).map(
      (key) => [key, Object.getOwnPropertyDescriptor(value, key)!] as const,
    );
    if (entries.some(([, descriptor]) => !("value" in descriptor))) {
      throw new DatabasePortRefusal("result-malformed");
    }
    descriptors = new Map(entries);
  } catch (error) {
    if (safeInstanceOf(error, DatabasePortRefusal)) throw error;
    throw new DatabasePortRefusal("result-malformed");
  }
  const length = descriptors.get("length")?.value;
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new DatabasePortRefusal("result-malformed");
  }
  const allowedKeys = new Set<PropertyKey>(["length"]);
  const values: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const key = String(index);
    const descriptor = descriptors.get(key);
    if (descriptor === undefined || !("value" in descriptor)) {
      throw new DatabasePortRefusal("result-malformed");
    }
    allowedKeys.add(key);
    values.push(descriptor.value);
  }
  if ([...descriptors.keys()].some((key) => !allowedKeys.has(key))) {
    throw new DatabasePortRefusal("result-malformed");
  }
  return values;
}

function normalizedResultRow(row: unknown, rowMode: DatabaseRowMode): unknown {
  if (rowMode === "array") {
    return Object.freeze([...resultArrayValues(row)]);
  }
  if (
    typeof row !== "object" ||
    row === null ||
    Array.isArray(row) ||
    isProxy(row) ||
    // `node:sqlite` rows have a null prototype. This copy gives them the plain one.
    !(plainPrototype(row, Object.prototype) || Object.getPrototypeOf(row) === null)
  ) {
    throw new DatabasePortRefusal("result-malformed");
  }
  let descriptors: ReadonlyMap<PropertyKey, PropertyDescriptor>;
  try {
    const entries = Reflect.ownKeys(row).map(
      (key) => [key, Object.getOwnPropertyDescriptor(row, key)!] as const,
    );
    if (entries.some(([, descriptor]) => !("value" in descriptor))) {
      throw new DatabasePortRefusal("result-malformed");
    }
    descriptors = new Map(entries);
  } catch (error) {
    if (safeInstanceOf(error, DatabasePortRefusal)) throw error;
    throw new DatabasePortRefusal("result-malformed");
  }
  const entries: Array<readonly [string, unknown]> = [];
  for (const [key, descriptor] of descriptors) {
    if (typeof key !== "string" || descriptor.enumerable !== true || !("value" in descriptor)) {
      throw new DatabasePortRefusal("result-malformed");
    }
    entries.push([key, descriptor.value]);
  }
  return Object.freeze(Object.fromEntries(entries));
}

function normalizedRows(result: unknown, rowMode: DatabaseRowMode): readonly unknown[] {
  return Object.freeze(
    resultArrayValues(resultDataField(result, "rows")).map((row) =>
      normalizedResultRow(row, rowMode),
    ),
  );
}

function normalizedResult(
  result: unknown,
  rowMode: DatabaseRowMode,
  expectation: DatabaseResultExpectation,
  countField: "rowCount" | "affectedRows",
): DatabaseStatementResult {
  const rows = normalizedRows(result, rowMode);
  if (expectation === "rows") {
    return Object.freeze({ kind: "rows", rows });
  }
  const affectedRows = resultDataField(result, countField);
  if (typeof affectedRows !== "number" || !Number.isSafeInteger(affectedRows) || affectedRows < 0) {
    throw new DatabasePortRefusal("affected-count-malformed");
  }
  return Object.freeze({ kind: "affected-rows", rows, affectedRows });
}

const sessionStates = new WeakMap<object, ScopedDatabaseSession>();

class ExposedDatabaseSession implements DatabaseSession {
  readonly [SESSION_BRAND] = true as const;

  constructor(state: ScopedDatabaseSession) {
    sessionStates.set(this, state);
    this.execute = this.execute.bind(this);
    Object.freeze(this);
  }

  execute(statement: DatabaseStatement): Promise<DatabaseStatementResult> {
    const state = sessionStates.get(this);
    if (state === undefined) {
      return Promise.reject(new DatabasePortRefusal("forged-session"));
    }
    return state.execute(statement);
  }
}

class ScopedDatabaseSession {
  readonly exposed: DatabaseSession;
  readonly #pending = new Set<Promise<unknown>>();
  #active = true;
  #ownership: "untouched" | "direct" | "claimed" = "untouched";
  #rollbackBoundary: RollbackBoundaryScope | undefined;
  #terminalBoundaryFailure: DatabaseVehicleError | undefined;
  #destroyBoundaryFailure: DatabaseVehicleError | undefined;
  #operationSavepoints = 0;
  #aborted = false;

  constructor(
    private readonly provider: DatabaseProviderKind,
    private readonly mode: "read-write" | "read-snapshot",
    private readonly query: (
      sql: string,
      params: readonly unknown[],
      rowMode: DatabaseRowMode,
      expectation: DatabaseResultExpectation,
    ) => Promise<DatabaseStatementResult>,
    private readonly control: (sql: string) => Promise<void>,
    private readonly contextMode: "node-async-local" | "explicit-browser",
    private readonly maxParameterBytes: number,
  ) {
    this.exposed = new ExposedDatabaseSession(this);
  }

  execute(statement: DatabaseStatement): Promise<DatabaseStatementResult> {
    if (!this.#active) return Promise.reject(new DatabasePortRefusal("settled-session"));
    if (this.#ownership === "claimed") {
      return Promise.reject(new DatabasePortRefusal("claimed-session"));
    }
    this.#ownership = "direct";
    return this.#execute(statement);
  }

  #assertClaimable(): void {
    if (!this.#active) throw new DatabasePortRefusal("settled-session");
    if (this.#ownership === "claimed") throw new DatabasePortRefusal("claimed-session");
    if (this.#ownership === "direct") throw new DatabasePortRefusal("touched-session");
  }

  #claimOwnership(): void {
    this.#assertClaimable();
    this.#ownership = "claimed";
  }

  claim(): ClaimedDatabaseSessionExecutor {
    this.#claimOwnership();
    return Object.freeze({
      provider: this.provider,
      execute: (statement: DatabaseStatement) => this.#execute(statement),
      track: <T>(start: () => T) => this.#track(start),
    });
  }

  claimApplicationAssembly(): ApplicationAssemblyDatabaseExecutor {
    this.#assertClaimable();
    if (this.mode === "read-snapshot") {
      throw new DatabasePortRefusal("rollback-boundary-read-snapshot");
    }
    this.#ownership = "claimed";
    return Object.freeze({
      provider: this.provider,
      execute: (statement: DatabaseStatement) => this.#execute(statement),
      track: <T>(start: () => T) => this.#track(start),
      rollbackBoundary: <T>(callback: () => T | Promise<T>) =>
        this.#trackedRollbackBoundary(callback),
      operationSavepoint: () => this.#openOperationSavepoint(),
      transactionAborted: () => this.#aborted,
    });
  }

  async #openOperationSavepoint(): Promise<DatabaseOperationSavepoint> {
    this.#operationSavepoints += 1;
    const name = `${OPERATION_SAVEPOINT_PREFIX}${this.#operationSavepoints}`;
    await this.#scopedControl(`savepoint ${name}`, "operation-savepoint-open", false);
    let settled = false;
    const settle = (): void => {
      if (settled) throw new DatabasePortRefusal("settled-operation-savepoint");
      settled = true;
    };
    return Object.freeze({
      release: async () => {
        settle();
        await this.#scopedControl(`release savepoint ${name}`, "operation-savepoint-release", true);
      },
      rollback: async () => {
        settle();
        await this.#scopedControl(
          `rollback to savepoint ${name}`,
          "operation-savepoint-rollback",
          true,
        );
        await this.#scopedControl(`release savepoint ${name}`, "operation-savepoint-release", true);
      },
    });
  }

  /** A savepoint control statement under the same scope and tracking rules as a statement. */
  #scopedControl(
    sql: string,
    operation: SessionControlOperation,
    uncertain: boolean,
  ): Promise<void> {
    let localBoundary: RollbackBoundaryScope | undefined;
    try {
      localBoundary = this.#admittedStatementBoundary();
    } catch (error) {
      return Promise.reject(error);
    }
    return this.#pendingUntilSettled(
      this.#runBoundaryControl(sql, operation, uncertain),
      localBoundary,
    );
  }

  #trackedRollbackBoundary<T>(callback: () => T | Promise<T>): Promise<T> {
    // Track the boundary itself, but never add it to RollbackBoundaryScope.pending:
    // the boundary waits on that inner-statement set and would otherwise await itself.
    return this.#pendingUntilSettled(this.#runRollbackBoundary(callback), undefined);
  }

  #pendingUntilSettled<T>(
    operation: Promise<T>,
    boundary: RollbackBoundaryScope | undefined,
  ): Promise<T> {
    const tracked = operation.finally(() => {
      this.#pending.delete(tracked);
      boundary?.pending.delete(tracked);
    });
    this.#pending.add(tracked);
    boundary?.pending.add(tracked);
    return tracked;
  }

  /** Refuses nothing: statements inside the work meet the session's refusals themselves. */
  #track<T>(start: () => T): T {
    const inherited =
      this.contextMode === "explicit-browser"
        ? this.#rollbackBoundary
        : rollbackBoundaryScope.getStore();
    const boundary = inherited?.owner === this && inherited.open ? inherited : undefined;
    const result = start();
    if (!this.#active || !(result instanceof Promise)) return result;
    return this.#pendingUntilSettled(result, boundary) as T;
  }

  /** The open rollback boundary a statement joins; refuses outside its scope or after settlement. */
  #admittedStatementBoundary(): RollbackBoundaryScope | undefined {
    if (!this.#active) throw new DatabasePortRefusal("settled-session");
    if (this.#terminalBoundaryFailure !== undefined) throw this.#terminalBoundaryFailure;
    // The browser application invocation owns a fresh session and all its
    // statements until the Worker request closes before boundary release.
    // Detached trusted callbacks and nested generic port transactions are
    // outside that selected path; Node keeps continuation-scoped isolation.
    const inheritedBoundary =
      this.contextMode === "explicit-browser"
        ? this.#rollbackBoundary
        : rollbackBoundaryScope.getStore();
    const localBoundary = inheritedBoundary?.owner === this ? inheritedBoundary : undefined;
    if (localBoundary !== undefined && !localBoundary.open) {
      throw new DatabasePortRefusal("settled-rollback-boundary");
    }
    if (this.#rollbackBoundary !== undefined && localBoundary !== this.#rollbackBoundary) {
      throw new DatabasePortRefusal("rollback-boundary-scope");
    }
    return localBoundary;
  }

  #execute(statement: DatabaseStatement): Promise<DatabaseStatementResult> {
    let localBoundary: RollbackBoundaryScope | undefined;
    let admitted: NormalizedDatabaseStatement;
    try {
      localBoundary = this.#admittedStatementBoundary();
      admitted = validatedStatement(statement, this.maxParameterBytes);
    } catch (error) {
      return Promise.reject(error);
    }
    const operation = Promise.resolve()
      .then(() => this.query(admitted.sql, admitted.params, admitted.rowMode, admitted.result))
      .catch((error: unknown) => {
        if (safeInstanceOf(error, DatabasePortRefusal)) throw error;
        if (abortsTransaction(error)) this.#aborted = true;
        throw vehicleError(this.provider, error, "statement");
      });
    return this.#pendingUntilSettled(operation, localBoundary);
  }

  async #runBoundaryControl(
    sql: string,
    operation: SessionControlOperation,
    uncertain: boolean,
  ): Promise<void> {
    try {
      await this.control(sql);
      if (
        operation === "operation-savepoint-rollback" ||
        operation === "rollback-boundary-rollback"
      )
        this.#aborted = false;
    } catch (error) {
      const failure = boundaryVehicleError(this.provider, error, operation);
      this.#terminalBoundaryFailure = failure;
      if (uncertain) this.#destroyBoundaryFailure = failure;
      throw failure;
    }
  }

  async #runRollbackBoundary<T>(callback: () => T | Promise<T>): Promise<T> {
    if (!this.#active) throw new DatabasePortRefusal("settled-session");
    if (this.#terminalBoundaryFailure !== undefined) throw this.#terminalBoundaryFailure;
    const inheritedBoundary =
      this.contextMode === "explicit-browser"
        ? this.#rollbackBoundary
        : rollbackBoundaryScope.getStore();
    if (inheritedBoundary?.owner === this) {
      throw new DatabasePortRefusal(
        inheritedBoundary.open ? "nested-rollback-boundary" : "settled-rollback-boundary",
      );
    }
    if (this.#rollbackBoundary !== undefined) {
      throw new DatabasePortRefusal("nested-rollback-boundary");
    }

    const boundary: RollbackBoundaryScope = {
      owner: this,
      pending: new Set<Promise<unknown>>(),
      open: true,
    };
    this.#rollbackBoundary = boundary;
    try {
      await this.#runBoundaryControl(OPEN_ROLLBACK_BOUNDARY_SQL, "rollback-boundary-open", false);
      let result: T;
      let callbackThrew = false;
      let callbackError: unknown;
      try {
        result = await (this.contextMode === "explicit-browser"
          ? callback()
          : rollbackBoundaryScope.run(boundary, callback));
      } catch (error) {
        callbackThrew = true;
        callbackError = error;
      }
      // Leftover work finishes inside the boundary, then the boundary undoes it.
      const escaped = boundary.pending.size > 0;
      while (boundary.pending.size > 0) await Promise.allSettled([...boundary.pending]);
      boundary.open = false;

      if (callbackThrew || escaped) {
        await this.#runBoundaryControl(
          ROLLBACK_TO_BOUNDARY_SQL,
          "rollback-boundary-rollback",
          true,
        );
        await this.#runBoundaryControl(
          RELEASE_ROLLBACK_BOUNDARY_SQL,
          "rollback-boundary-release",
          true,
        );
        if (callbackThrew) throw callbackError;
        throw new DatabasePortRefusal("unawaited-operation");
      }

      await this.#runBoundaryControl(
        RELEASE_ROLLBACK_BOUNDARY_SQL,
        "rollback-boundary-release",
        true,
      );
      return result!;
    } finally {
      boundary.open = false;
      if (this.#rollbackBoundary === boundary) this.#rollbackBoundary = undefined;
    }
  }

  /**
   * Close after the callback: leftover work finishes first, so its result is real, and reports true
   * so the transaction rolls it back. With nothing pending the session closes without yielding.
   */
  async settle(): Promise<boolean> {
    const escaped = this.#pending.size > 0;
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending]);
    this.#active = false;
    return escaped;
  }

  /** An aborted snapshot's owner stops waiting for its callback, so later statements refuse now. */
  abandon(): void {
    this.#active = false;
  }

  terminalBoundaryFailure(): DatabaseVehicleError | undefined {
    return this.#terminalBoundaryFailure;
  }

  mustDestroyFor(error: unknown): boolean {
    return error === this.#destroyBoundaryFailure;
  }
}

/**
 * Transfer one untouched live callback session to the physical database module.
 * The original session can no longer execute, and a second transfer refuses.
 */
export function claimDatabaseSession(session: DatabaseSession): ClaimedDatabaseSessionExecutor {
  if ((typeof session !== "object" || session === null) && typeof session !== "function") {
    throw new DatabasePortRefusal("forged-session");
  }
  const state = sessionStates.get(session);
  if (state === undefined) throw new DatabasePortRefusal("forged-session");
  return state.claim();
}

/** Claim one untouched session for the package-private application assembly. */
export function claimApplicationAssemblyDatabaseSession(
  session: DatabaseSession,
): ApplicationAssemblyDatabaseExecutor {
  if ((typeof session !== "object" || session === null) && typeof session !== "function") {
    throw new DatabasePortRefusal("forged-session");
  }
  const state = sessionStates.get(session);
  if (state === undefined) throw new DatabasePortRefusal("forged-session");
  return state.claimApplicationAssembly();
}

function refuseNestedTransaction(contextMode: "node-async-local" | "explicit-browser"): void {
  if (contextMode === "node-async-local" && transactionScope.getStore() === true) {
    throw new DatabasePortRefusal("nested-transaction");
  }
}

/** `metadata`, a preview's second session, settles with `session`; `callback` passes it on. */
async function runCallback<T>(
  session: ScopedDatabaseSession,
  callback: (session: DatabaseSession) => T | Promise<T>,
  contextMode: "node-async-local" | "explicit-browser",
  metadata?: ScopedDatabaseSession,
): Promise<T> {
  let result: T;
  let callbackThrew = false;
  let callbackError: unknown;
  try {
    result = await (contextMode === "explicit-browser"
      ? callback(session.exposed)
      : transactionScope.run(true, () => callback(session.exposed)));
  } catch (error) {
    callbackThrew = true;
    callbackError = error;
  }
  // Both read what is still pending now, before either waits.
  const settled = await Promise.all(
    metadata === undefined ? [session.settle()] : [session.settle(), metadata.settle()],
  );
  const escaped = settled.includes(true);
  const terminalBoundaryFailure =
    session.terminalBoundaryFailure() ?? metadata?.terminalBoundaryFailure();
  if (terminalBoundaryFailure !== undefined) throw terminalBoundaryFailure;
  if (callbackThrew) throw callbackError;
  if (escaped) throw new DatabasePortRefusal("unawaited-operation");
  return result!;
}

/**
 * Race a snapshot callback against its owner's abort. The abandoned callback keeps running
 * detached; its session refuses every later statement.
 */
async function raceSnapshotAbort<T>(
  running: Promise<T>,
  signal: AbortSignal | undefined,
  onAbort: () => void,
): Promise<T> {
  if (signal === undefined) return running;
  running.catch(() => undefined);
  let listener!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    listener = () => {
      onAbort();
      reject(new DatabasePortRefusal("snapshot-cancelled"));
    };
  });
  if (signal.aborted) listener();
  else signal.addEventListener("abort", listener, { once: true });
  try {
    return await Promise.race([running, aborted]);
  } finally {
    signal.removeEventListener("abort", listener);
  }
}

/**
 * A preview's shape locks, at session level and before `BEGIN`: at REPEATABLE READ the first
 * statement fixes the snapshot, so a lock taken inside the transaction could be granted after a save
 * committed while the snapshot predates it, and a view would bind to the new catalog over rows the
 * old snapshot sees. Sorted, as an application write takes them.
 */
const PG_PREVIEW_LOCK_SQL = `select pg_advisory_lock_shared(hashtextextended(name, 0))
  from jsonb_array_elements_text($1::jsonb) as entity(name)`;
/**
 * After the rollback: drop the session's advisory locks, and report any temporary object left. The
 * PGlite frame server runs it after a preview lease, where no lock is held.
 */
export const PG_PREVIEW_END_SQL = `select pg_advisory_unlock_all(), exists (
  select 1 from pg_catalog.pg_class where relnamespace = pg_catalog.pg_my_temp_schema()) as "leftover"`;

/** The shape locks as `PG_PREVIEW_LOCK_SQL`'s parameter, absent when there are none, and the admitted DDL. */
function admittedPreview(preview: DatabasePreview): {
  readonly shapeLocks: string | undefined;
  readonly temporary: readonly string[];
  readonly opening: DatabasePreview["opening"];
} {
  const names = [...new Set(preview.shapeLocks)].sort();
  return {
    opening: preview.opening,
    shapeLocks: names.length === 0 ? undefined : JSON.stringify(names),
    temporary: preview.temporary.map(
      (sql) =>
        validatedStatement({ sql, params: [], result: "rows" }, Number.POSITIVE_INFINITY).sql,
    ),
  };
}

/** How long a snapshot or a preview may hold its transaction with no statement running. */
const SNAPSHOT_IDLE_MS = 1_000;

/** Work counters: each preview transaction, and the span of each one's temporary DDL and read-only switch. */
const PREVIEW_WORK = "database.preview";
const PREVIEW_TEMPORARY_WORK = "database.preview.temporary";

/**
 * Ends a `pg` preview that began: `ROLLBACK`, then the locks and the leftover check. A failure of
 * either, or a temporary object still there, destroys the client, which also drops its locks.
 */
async function endPgPreview(
  client: PgSessionSource,
  destroyOnRelease: (error: unknown) => void,
): Promise<void> {
  try {
    await client.query("rollback", []);
    const { rows } = await client.query(PG_PREVIEW_END_SQL, []);
    const leftover = (rows?.[0] as { readonly leftover?: unknown } | undefined)?.leftover;
    if (leftover !== false) throw new Error("a temporary object outlived its preview transaction");
  } catch (error) {
    destroyOnRelease(error);
    throw vehicleError("pg", error, "rollback");
  }
}

export function createPgDatabasePort(
  pool: PgPoolSource,
  options: DatabasePortOptions = {},
): DatabasePort {
  const contextMode = options.contextMode ?? "node-async-local";
  const maxParameterBytes = statementParameterLimit(options);
  const hostWritten = options.hostWritten === true;
  /** One checked-out client. Anything that lost its connection marks it to be destroyed on release. */
  const withClient = async <T>(
    work: (client: PgSessionSource, destroyOnRelease: (error: unknown) => void) => Promise<T>,
  ): Promise<T> => {
    let client: PgSessionSource;
    try {
      client = await pool.connect();
    } catch (error) {
      throw vehicleError("pg", error, "connect");
    }
    let destroy: Error | boolean | undefined;
    const destroyOnRelease = (error: unknown): void => {
      destroy = safeInstanceOf(error, Error) ? error : true;
    };
    // A connection that reported an error is not returned to the pool. With no listener, an error
    // event on a checked-out `pg` client would also throw as an uncaught exception.
    const watchesClientErrors =
      typeof client.on === "function" && typeof client.removeListener === "function";
    try {
      if (watchesClientErrors) client.on!("error", destroyOnRelease);
      return await work(client, destroyOnRelease);
    } finally {
      try {
        client.release(destroy);
        if (watchesClientErrors) client.removeListener!("error", destroyOnRelease);
      } catch (error) {
        // oxlint-disable-next-line eslint/no-unsafe-finally -- a failed release is the reported error
        throw vehicleError("pg", error, "release");
      }
    }
  };

  const statementQuery = (
    client: PgSessionSource,
    sql: string,
    params: readonly unknown[],
    rowMode: DatabaseRowMode,
  ): Promise<DriverResult> =>
    client.query({
      text: sql,
      values: params.map((parameter) =>
        pgParameter(parameter as NormalizedDatabaseParameter, hostWritten),
      ),
      ...(rowMode === "array" ? { rowMode: "array" as const } : {}),
      queryMode: "extended",
    });

  const run = async <T>(
    mode: "read-write" | "read-snapshot",
    callback: (session: DatabaseSession) => T | Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    refuseNestedTransaction(contextMode);
    if (signal?.aborted === true) throw new DatabasePortRefusal("snapshot-cancelled");
    return await withClient(async (client, destroyOnRelease) => {
      let began = false;
      let committed = false;
      let session: ScopedDatabaseSession | undefined;
      try {
        try {
          await client.query(
            mode === "read-snapshot" ? "begin isolation level repeatable read read only" : "begin",
            [],
          );
        } catch (error) {
          throw vehicleError("pg", error, "begin");
        }
        began = true;
        session = new ScopedDatabaseSession(
          "pg",
          mode,
          async (sql, params, rowMode, expectation) =>
            normalizedResult(
              await statementQuery(client, sql, params, rowMode),
              rowMode,
              expectation,
              "rowCount",
            ),
          async (sql) => {
            await client.query(sql, []);
          },
          contextMode,
          maxParameterBytes,
        );
        // The pg driver queues statements on this client, so an in-flight statement cannot be
        // interrupted here; the abort refuses later statements and the rollback below follows it.
        const scoped = session;
        const result = await raceSnapshotAbort(
          runCallback(scoped, callback, contextMode),
          signal,
          () => scoped.abandon(),
        );
        try {
          await client.query("commit", []);
          committed = true;
        } catch (error) {
          destroyOnRelease(error);
          throw vehicleError("pg", error, "commit");
        }
        return result;
      } catch (error) {
        if (session?.mustDestroyFor(error) === true) destroyOnRelease(true);
        // An aborted snapshot abandons its callback: roll back only after its in-flight statement.
        await session?.settle();
        let rollbackFailure: DatabaseVehicleError | undefined;
        if (began && !committed) {
          try {
            await client.query("rollback", []);
          } catch (rollbackError) {
            destroyOnRelease(rollbackError);
            rollbackFailure = vehicleError("pg", rollbackError, "rollback");
          }
        }
        if (rollbackFailure !== undefined) throw rollbackFailure;
        throw error;
      }
    });
  };

  const previewSnapshot = async <T>(
    preview: DatabasePreview,
    callback: (session: DatabaseSession, metadata: DatabaseSession) => T | Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    refuseNestedTransaction(contextMode);
    if (signal?.aborted === true) throw new DatabasePortRefusal("snapshot-cancelled");
    workCount(PREVIEW_WORK);
    const { shapeLocks, temporary } = admittedPreview(preview);
    return await withClient(async (client, destroyOnRelease) => {
      // Set before the rollback. The driver runs a client's queries in call order, so what was
      // called before it ends first, and nothing called after it reaches the transaction.
      let ended = false;
      let began = false;
      // A cancel, or the idle limit once the locks are held. Later statements refuse with it.
      let halted: DatabasePortRefusal | undefined;
      let stop!: (reason: DatabasePortRefusal) => void;
      const stopped = new Promise<never>((_, reject) => {
        stop = reject;
      });
      stopped.catch(() => undefined);
      const sessions: ScopedDatabaseSession[] = [];
      let running = 0;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      const clearIdleTimer = (): void => {
        if (idleTimer !== undefined) clearTimeout(idleTimer);
        idleTimer = undefined;
      };
      const halt = (reason: DatabasePortRefusal): void => {
        if (halted !== undefined || ended) return;
        halted = reason;
        clearIdleTimer();
        stop(reason);
      };
      /** From `BEGIN` on, whenever no statement runs: the gap before the first one included. */
      const armIdleTimer = (): void => {
        if (!began || running !== 0 || ended || halted !== undefined) return;
        clearIdleTimer();
        idleTimer = setTimeout(
          () => halt(new DatabasePortRefusal("snapshot-idle-timeout")),
          SNAPSHOT_IDLE_MS,
        );
      };
      /** Every statement of the preview: none starts once it halted or ended, and none idles. */
      const tracked = async <R>(statement: () => Promise<R>): Promise<R> => {
        if (halted !== undefined) throw halted;
        if (ended) throw new DatabasePortRefusal("settled-session");
        running += 1;
        clearIdleTimer();
        try {
          return await statement();
        } finally {
          running -= 1;
          armIdleTimer();
        }
      };
      const query = (sql: string, params: readonly unknown[], rowMode: DatabaseRowMode) =>
        tracked(() => statementQuery(client, sql, params, rowMode));
      /** With `gate`, every statement waits for it first. */
      const session = (gate?: () => Promise<void>): ScopedDatabaseSession => {
        const opened = new ScopedDatabaseSession(
          "pg",
          "read-snapshot",
          async (sql, params, rowMode, expectation) => {
            await gate?.();
            return normalizedResult(
              await query(sql, params, rowMode),
              rowMode,
              expectation,
              "rowCount",
            );
          },
          async (sql) => {
            await gate?.();
            await query(sql, [], "object");
          },
          contextMode,
          maxParameterBytes,
        );
        sessions.push(opened);
        return opened;
      };
      const portStatement = async (sql: string): Promise<void> => {
        try {
          await query(sql, [], "object");
        } catch (error) {
          if (safeInstanceOf(error, DatabasePortRefusal)) throw error;
          throw vehicleError("pg", error, "statement");
        }
      };
      let prepared: Promise<void> | undefined;
      /** The temporary DDL and the read-only switch, once, before the callback session's first statement. */
      const prepare = (): Promise<void> => {
        if (prepared === undefined) {
          prepared = workTimedAsync(PREVIEW_TEMPORARY_WORK, async () => {
            for (const sql of temporary) await portStatement(sql);
            await portStatement("set transaction read only");
          });
          prepared.catch(() => undefined);
        }
        return prepared;
      };
      const abort = (): void => halt(new DatabasePortRefusal("snapshot-cancelled"));
      signal?.addEventListener("abort", abort, { once: true });
      try {
        // A signal that fired while the pool connection was awaited does not call `abort`. Nothing
        // was sent on the client yet, so it goes back to the pool as it came.
        if (signal?.aborted === true) throw new DatabasePortRefusal("snapshot-cancelled");
        const opening = (async () => {
          try {
            if (shapeLocks !== undefined) await query(PG_PREVIEW_LOCK_SQL, [shapeLocks], "object");
            await tracked(() => client.query("begin isolation level repeatable read", []));
          } catch (error) {
            if (safeInstanceOf(error, DatabasePortRefusal)) throw error;
            throw vehicleError("pg", error, "begin");
          }
          began = true;
          armIdleTimer();
        })();
        opening.catch(() => undefined);
        try {
          await Promise.race([opening, stopped]);
        } catch (error) {
          // A lock wait cannot be withdrawn on this connection, and a session lock granted later
          // would outlive the preview: closing the connection ends both.
          if (!began) destroyOnRelease(true);
          throw error;
        }
        const opened = async (): Promise<T> => {
          if (preview.check !== undefined) await runCallback(session(), preview.check, contextMode);
          if (halted !== undefined) throw halted;
          const metadata = session();
          const result = await runCallback(
            session(prepare),
            (exposed) => callback(exposed, metadata.exposed),
            contextMode,
            metadata,
          );
          // A failed temporary statement fails the preview, though the callback caught it.
          await prepared;
          return result;
        };
        const reading = opened();
        reading.catch(() => undefined);
        return await Promise.race([reading, stopped]);
      } catch (error) {
        if (sessions.some((each) => each.mustDestroyFor(error))) destroyOnRelease(true);
        throw error;
      } finally {
        signal?.removeEventListener("abort", abort);
        clearIdleTimer();
        const idle = halted?.kind === "snapshot-idle-timeout";
        ended = true;
        // A preview that did not end cleanly is the reported failure.
        if (began) await endPgPreview(client, destroyOnRelease);
        if (idle) destroyOnRelease(true);
      }
    });
  };

  const readStatement = async (statement: DatabaseReadStatement): Promise<DatabaseRowsResult> => {
    refuseNestedTransaction(contextMode);
    const admitted = validatedReadStatement(statement, maxParameterBytes);
    return await withClient(async (client, destroyOnRelease) => {
      let result: DriverResult;
      try {
        result = await statementQuery(client, admitted.sql, admitted.params, admitted.rowMode);
      } catch (error) {
        // No rollback follows to prove the connection: only an ERROR response leaves it usable.
        if (!abortsTransaction(error)) destroyOnRelease(error);
        throw vehicleError("pg", error, "statement");
      }
      return Object.freeze({ kind: "rows", rows: normalizedRows(result, admitted.rowMode) });
    });
  };

  return Object.freeze({
    provider: "pg",
    transaction: <T>(callback: (session: DatabaseSession) => T | Promise<T>) =>
      run("read-write", callback),
    readSnapshot: <T>(
      callback: (session: DatabaseSession) => T | Promise<T>,
      signal?: AbortSignal,
    ) => run("read-snapshot", callback, signal),
    previewSnapshot,
    readStatement,
  });
}

/** Thrown out of a preview's transaction callback so that its source rolls back. */
const PREVIEW_ROLLBACK = new Error("preview transaction rolled back");

function pgliteSession(source: PGliteSessionSource): SerializedDatabaseSession {
  return {
    run: (sql, params, rowMode) =>
      source.query(
        sql,
        params.map((parameter) => (typeof parameter === "bigint" ? String(parameter) : parameter)),
        { rowMode },
      ),
    control: async (sql) => {
      await source.query(sql, []);
    },
  };
}

export function createPGliteDatabasePort(
  database: PGliteDatabaseSource,
  options: DatabasePortOptions = {},
): DatabasePort {
  return createSerializedDatabasePort(
    {
      provider: "pglite",
      serialized: createWorkQueue(),
      run: pgliteSession(database).run,
      transaction: (callback) =>
        database.transaction((transaction) => callback(pgliteSession(transaction))),
      snapshot: (body) =>
        database.transaction(async (transaction) => {
          await transaction.query("set transaction isolation level repeatable read read only", []);
          await body(pgliteSession(transaction));
        }),
      // No shape locks: PGlite has one connection, so no save can commit while this is open.
      preview: async (body) => {
        try {
          await database.transaction(
            async (transaction) => {
              await transaction.query("set transaction isolation level repeatable read", []);
              const session = pgliteSession(transaction);
              await body({
                ...session,
                readOnly: () => session.control("set transaction read only"),
                temporary: async (sql) => {
                  await (transaction.temporary?.(sql) ?? transaction.query(sql, []));
                },
              });
              throw PREVIEW_ROLLBACK;
            },
            { preview: true },
          );
        } catch (error) {
          if (error !== PREVIEW_ROLLBACK) throw error;
        }
      },
    },
    options,
  );
}

/** A port over a database with one connection: its source's queue orders every use. */
export function createSerializedDatabasePort(
  database: SerializedDatabaseSource,
  options: DatabasePortOptions = {},
): DatabasePort {
  const { provider, serialized } = database;
  const contextMode = options.contextMode ?? "node-async-local";
  const maxParameterBytes = statementParameterLimit(options);

  const run = async <T>(
    callback: (session: DatabaseSession) => T | Promise<T>,
    transactionOptions?: DatabaseTransactionOptions,
  ): Promise<T> => {
    refuseNestedTransaction(contextMode);
    return await serialized(async () => {
      let entered = false;
      let callbackThrew = false;
      let callbackReturned = false;
      let callbackError: unknown;
      try {
        return await database.transaction(async (transaction) => {
          entered = true;
          const session = new ScopedDatabaseSession(
            provider,
            "read-write",
            async (sql, params, rowMode, expectation) =>
              normalizedResult(
                await transaction.run(
                  sql,
                  params as readonly NormalizedDatabaseParameter[],
                  rowMode,
                  expectation,
                ),
                rowMode,
                expectation,
                "affectedRows",
              ),
            (sql) => transaction.control(sql),
            contextMode,
            maxParameterBytes,
          );
          try {
            const result = await runCallback(session, callback, contextMode);
            callbackReturned = true;
            return result;
          } catch (error) {
            callbackThrew = true;
            callbackError = error;
            throw error;
          }
        }, transactionOptions);
      } catch (error) {
        if (callbackThrew && error === callbackError) throw error;
        if (!entered && isFileRefusal(error)) throw error;
        throw vehicleError(
          provider,
          error,
          !entered ? "begin" : callbackReturned ? "commit" : "rollback",
        );
      }
    });
  };

  /** A read snapshot, or with `preview` a preview transaction (`DatabasePort.previewSnapshot`). */
  const heldSnapshot = async <T>(
    preview: ReturnType<typeof admittedPreview> | undefined,
    check: DatabasePreview["check"],
    /** Gets `metadata` exactly when `preview` is set. */
    callback: (session: DatabaseSession, metadata?: DatabaseSession) => T | Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    // The first statement starts the queued transaction. If authored work
    // idles after a read, roll back and refuse its result before it can hold
    // unrelated work on this database for the full handler deadline.
    let readyResolve!: (transaction: SerializedDatabaseSession) => void;
    let readyReject!: (error: unknown) => void;
    const ready = new Promise<SerializedDatabaseSession>((resolve, reject) => {
      readyResolve = resolve;
      readyReject = reject;
    });
    void ready.catch(() => undefined);
    let finishResolve!: () => void;
    let finishReject!: (error: unknown) => void;
    const finish = new Promise<void>((resolve, reject) => {
      finishResolve = resolve;
      finishReject = reject;
    });
    let work: Promise<void> | undefined;
    let opened = false;
    let callbackThrew = false;
    let callbackError: unknown;
    let finished = false;
    // Idle expiry or owner abort. Later statements refuse with it; an open
    // transaction rolls back once the database finishes any in-flight statement,
    // and a queued one never opens.
    let halted: DatabasePortRefusal | undefined;
    let pendingReads = 0;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const clearIdleTimer = (): void => {
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      idleTimer = undefined;
    };
    const halt = (error: DatabasePortRefusal): void => {
      if (finished || halted !== undefined) return;
      halted = error;
      clearIdleTimer();
      if (opened) finishReject(error);
      else readyReject(error);
    };
    const armIdleTimer = (): void => {
      if (!opened || finished || halted !== undefined || pendingReads !== 0) return;
      idleTimer = setTimeout(() => {
        idleTimer = undefined;
        halt(new DatabasePortRefusal("snapshot-idle-timeout"));
      }, SNAPSHOT_IDLE_MS);
    };
    const statement = async <R>(
      query: (transaction: SerializedDatabaseSession) => Promise<R>,
    ): Promise<R> => {
      if (halted !== undefined) throw halted;
      pendingReads += 1;
      clearIdleTimer();
      try {
        const transaction = await start();
        if (halted !== undefined) throw halted;
        return await query(transaction);
      } finally {
        pendingReads -= 1;
        armIdleTimer();
      }
    };

    const start = (): Promise<SerializedDatabaseSession> => {
      if (work === undefined) {
        work = serialized(async () => {
          let callbackReturned = false;
          const body = async (transaction: SerializedDatabaseSession): Promise<void> => {
            opened = true;
            if (halted !== undefined) throw halted;
            readyResolve(transaction);
            await finish;
            callbackReturned = true;
          };
          // The preview's turn: a refusal reaches the statement waiting on `ready` as thrown.
          if (halted === undefined && preview?.opening !== undefined) {
            try {
              preview.opening();
            } catch (error) {
              readyReject(error);
              throw error;
            }
          }
          try {
            if (halted !== undefined) throw halted;
            await (preview === undefined ? database.snapshot(body) : database.preview(body));
          } catch (error) {
            if (error === halted || (callbackThrew && error === callbackError)) throw error;
            if (!opened) {
              const failure = isFileRefusal(error) ? error : vehicleError(provider, error, "begin");
              readyReject(failure);
              throw failure;
            }
            // A preview never commits: its source rolls back after the callback returns too.
            throw vehicleError(
              provider,
              error,
              callbackReturned && preview === undefined ? "commit" : "rollback",
            );
          }
        });
        // The callback consumes `ready` first and joins `work` after settlement.
        void work.catch(() => undefined);
      }
      return ready;
    };

    /** With `gate`, every statement waits for it first. */
    const session = (gate?: () => Promise<void>): ScopedDatabaseSession =>
      new ScopedDatabaseSession(
        provider,
        "read-snapshot",
        async (sql, params, rowMode, expectation) => {
          await gate?.();
          return statement(async (transaction) =>
            normalizedResult(
              await transaction.run(
                sql,
                params as readonly NormalizedDatabaseParameter[],
                rowMode,
                expectation,
              ),
              rowMode,
              expectation,
              "affectedRows",
            ),
          );
        },
        async (sql) => {
          await gate?.();
          return statement((transaction) => transaction.control(sql));
        },
        contextMode,
        maxParameterBytes,
      );
    /** A statement the port itself runs in a preview, failing as a session's statement does. */
    const portStatement = async (
      query: (transaction: SerializedPreviewSession) => Promise<unknown>,
    ): Promise<void> => {
      try {
        // Only a preview runs these, and its source opened a preview session.
        await statement((transaction) => query(transaction as SerializedPreviewSession));
      } catch (error) {
        if (safeInstanceOf(error, DatabasePortRefusal)) throw error;
        throw vehicleError(provider, error, "statement");
      }
    };
    let prepared: Promise<void> | undefined;
    /** The temporary DDL and the read-only switch, once, before the callback session's first statement. */
    const prepare = (temporary: readonly string[]): Promise<void> => {
      if (prepared === undefined) {
        prepared = workTimedAsync(PREVIEW_TEMPORARY_WORK, async () => {
          for (const sql of temporary) {
            await portStatement((transaction) =>
              transaction.temporary === undefined
                ? transaction.run(sql, [], "object", "rows")
                : transaction.temporary(sql),
            );
          }
          await portStatement((transaction) => transaction.readOnly());
        });
        prepared.catch(() => undefined);
      }
      return prepared;
    };
    const run = async (): Promise<T> => {
      if (preview === undefined) return runCallback(session(), callback, contextMode);
      if (check !== undefined) await runCallback(session(), check, contextMode);
      if (halted !== undefined) throw halted;
      const metadata = session();
      const value = await runCallback(
        session(() => prepare(preview.temporary)),
        (exposed) => callback(exposed, metadata.exposed),
        contextMode,
        metadata,
      );
      // A failed temporary statement fails the preview, though the callback caught it.
      await prepared;
      return value;
    };
    let result!: T;
    try {
      result = await raceSnapshotAbort(run(), signal, () =>
        halt(new DatabasePortRefusal("snapshot-cancelled")),
      );
    } catch (error) {
      callbackThrew = true;
      callbackError = error;
    }
    finished = true;
    clearIdleTimer();
    if (opened && halted === undefined) {
      if (callbackThrew) finishReject(callbackError);
      else finishResolve();
    }
    // A snapshot halted before it opened never holds the database; do not wait for its queue slot.
    if (work !== undefined && (opened || halted === undefined)) await work;
    if (callbackThrew) throw callbackError;
    return result;
  };

  const readSnapshot = async <T>(
    callback: (session: DatabaseSession) => T | Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    refuseNestedTransaction(contextMode);
    if (signal?.aborted === true) throw new DatabasePortRefusal("snapshot-cancelled");
    return await heldSnapshot(undefined, undefined, callback, signal);
  };

  // No shape locks: PGlite has one connection, and a SQLite snapshot fixes a table's rows and its
  // schema together at the first statement that reads it.
  const previewSnapshot = async <T>(
    preview: DatabasePreview,
    callback: (session: DatabaseSession, metadata: DatabaseSession) => T | Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    refuseNestedTransaction(contextMode);
    if (signal?.aborted === true) throw new DatabasePortRefusal("snapshot-cancelled");
    workCount(PREVIEW_WORK);
    return await heldSnapshot(
      admittedPreview(preview),
      preview.check,
      callback as (session: DatabaseSession, metadata?: DatabaseSession) => T | Promise<T>,
      signal,
    );
  };

  const readStatement = async (statement: DatabaseReadStatement): Promise<DatabaseRowsResult> => {
    refuseNestedTransaction(contextMode);
    const admitted = validatedReadStatement(statement, maxParameterBytes);
    return await serialized(async () => {
      let result: DriverResult;
      try {
        result = await database.run(admitted.sql, admitted.params, admitted.rowMode, "rows");
      } catch (error) {
        if (safeInstanceOf(error, DatabasePortRefusal) || isFileRefusal(error)) throw error;
        throw vehicleError(provider, error, "statement");
      }
      return Object.freeze({ kind: "rows", rows: normalizedRows(result, admitted.rowMode) });
    });
  };

  return Object.freeze({
    provider,
    transaction: <T>(
      callback: (session: DatabaseSession) => T | Promise<T>,
      transactionOptions?: DatabaseTransactionOptions,
    ) => run(callback, transactionOptions),
    readSnapshot,
    previewSnapshot,
    readStatement,
  });
}
