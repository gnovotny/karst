/**
 * What a database port and its sources share, with no Node import so a plain browser Worker can
 * load it: the port's refusals, the vehicle failure and its normalizer, and the queued source's shape.
 *
 * Nothing here can tell a proxy from an object. `database-port.ts` guards what authored code may
 * have thrown before it reaches this normalizer; a source's own driver errors need no guard.
 */

export type DatabaseProviderKind = "pg" | "pglite" | "sqlite";
export type DatabaseVehicleOperation =
  | "connect"
  | "begin"
  | "statement"
  | "rollback-boundary-open"
  | "rollback-boundary-rollback"
  | "rollback-boundary-release"
  | "operation-savepoint-open"
  | "operation-savepoint-rollback"
  | "operation-savepoint-release"
  | "commit"
  | "rollback"
  | "release";

export type DatabaseVehicleFailure =
  | SqlstateVehicleFailure<"unique-constraint", "23505">
  | SqlstateVehicleFailure<"foreign-key-constraint", "23001">
  | SqlstateVehicleFailure<"foreign-key-constraint", "23503">
  | SqlstateVehicleFailure<"not-null-constraint", "23502">
  | SqlstateVehicleFailure<"check-constraint", "23514">
  | SqlstateVehicleFailure<"serialization-conflict", "40001">
  | SqlstateVehicleFailure<"deadlock", "40P01">
  | SqlstateVehicleFailure<"raised-exception", "P0001">
  | SqlstateVehicleFailure<"undefined-object", "42P01">
  | SqlstateVehicleFailure<"undefined-object", "42703">
  | SqlstateVehicleFailure<"read-only-transaction", "25006">
  | (SqlstateVehicleFailure<"storage-quota", "53100"> & {
      readonly provider: "pglite" | "sqlite";
    })
  | SqlstateVehicleFailure<"busy", never>
  | GenericVehicleFailure;

interface SqlstateVehicleFailure<Kind extends string, Sqlstate extends string> {
  readonly kind: Kind;
  readonly provider: DatabaseProviderKind;
  readonly operation: DatabaseVehicleOperation;
  /** Postgres only. SQLite reports `errcode` and names no constraint. */
  readonly sqlstate?: Sqlstate;
  readonly errcode?: number;
  readonly constraint?: string;
}

interface GenericVehicleFailure {
  readonly kind: "vehicle-fault";
  readonly provider: DatabaseProviderKind;
  readonly operation: DatabaseVehicleOperation;
  readonly sqlstate?: string;
  readonly errcode?: number;
  readonly constraint?: string;
}

const databaseVehicleErrors = new WeakSet<object>();

export type { DatabaseVehicleError };

class DatabaseVehicleError extends Error {
  constructor(readonly failure: DatabaseVehicleFailure) {
    super(`database ${failure.provider} ${failure.operation} ${failure.kind}`);
    this.name = "DatabaseVehicleError";
    Object.defineProperty(this, "failure", {
      value: failure,
      enumerable: true,
      writable: false,
      configurable: false,
    });
    databaseVehicleErrors.add(this);
  }
}

/** Closed, because a refusal crosses the browser's transport by name and is rebuilt on the far side. */
export const DATABASE_PORT_REFUSAL_KINDS = [
  "nested-transaction",
  "settled-session",
  "forged-session",
  "claimed-session",
  "touched-session",
  "unawaited-operation",
  "nested-rollback-boundary",
  "settled-rollback-boundary",
  "settled-operation-savepoint",
  "rollback-boundary-scope",
  "rollback-boundary-read-snapshot",
  "statement-malformed",
  "result-malformed",
  "affected-count-malformed",
  "statement-limit",
  "snapshot-idle-timeout",
  "snapshot-cancelled",
  "transaction-control",
] as const;
export type DatabasePortRefusalKind = (typeof DATABASE_PORT_REFUSAL_KINDS)[number];

export class DatabasePortRefusal extends Error {
  constructor(readonly kind: DatabasePortRefusalKind) {
    super(`database port refused ${kind}`);
    this.name = "DatabasePortRefusal";
  }
}

export type DatabaseRowMode = "object" | "array";
export type DatabaseResultExpectation = "rows" | "affected-rows";
export type NormalizedDatabaseParameter = null | boolean | number | bigint | string | Uint8Array;

export interface DatabaseTransactionOptions {
  /**
   * For shape code only, and read only on SQLite, where a table rebuild has to drop a table other
   * rows reference and `PRAGMA foreign_keys` is ignored inside a transaction. The connection's
   * foreign keys go off before `BEGIN IMMEDIATE`. The transaction commits only if
   * `foreign_key_check` finds nothing, and they come back on whatever happens. Nothing else can
   * write unchecked: the queue keeps this connection's other work out of the slot, and another
   * connection keeps its own setting and waits for the write lock.
   */
  readonly foreignKeys?: "checked-at-commit";
}

export interface DriverResult {
  readonly rows?: readonly unknown[];
  readonly rowCount?: number | null;
  readonly affectedRows?: number | null;
}

/** One transaction's or the connection's statements on a database that runs one at a time. */
export interface SerializedDatabaseSession {
  run(
    sql: string,
    params: readonly NormalizedDatabaseParameter[],
    rowMode: DatabaseRowMode,
    expectation: DatabaseResultExpectation,
  ): Promise<DriverResult>;
  control(sql: string): Promise<void>;
}

/** A preview transaction's statements, and the switch that makes the rest of it read-only. */
export interface SerializedPreviewSession extends SerializedDatabaseSession {
  /** Every later write in this transaction refuses; temporary DDL included, so it comes first. */
  readOnly(): Promise<void>;
  /**
   * One temporary DDL statement. A source whose server cleans up after temporary objects marks
   * its lease with it (the PGlite frame server vacuums the catalogs after such a lease); without
   * it the port runs the statement as any other.
   */
  temporary?(sql: string): Promise<void>;
}

/** What a queued port needs from its database: PGlite, or one SQLite connection. */
export interface SerializedDatabaseSource {
  readonly provider: DatabaseProviderKind;
  /** One statement on the connection, outside any transaction. */
  readonly run: SerializedDatabaseSession["run"];
  /** Runs `work` alone. Ports over one connection share this, or statements would land in another's transaction. */
  serialized<T>(work: () => Promise<T>): Promise<T>;
  /** Commits when `callback` returns and rolls back when it throws. */
  transaction<T>(
    callback: (session: SerializedDatabaseSession) => Promise<T>,
    options?: DatabaseTransactionOptions,
  ): Promise<T>;
  /** Holds one read-only snapshot open until `body` settles, and always ends it. */
  snapshot(body: (session: SerializedDatabaseSession) => Promise<void>): Promise<void>;
  /**
   * One preview transaction (`DatabasePort.previewSnapshot`): it takes no write lock, `body` may
   * read and then create temporary objects before it calls `readOnly`, and it always rolls back,
   * whatever `body` does. A rollback that fails, or a temporary object still there after it, rejects; on SQLite the
   * connection then closes, since a temporary view left behind shadows the table it names.
   */
  preview(body: (session: SerializedPreviewSession) => Promise<void>): Promise<void>;
}

export function createWorkQueue(): SerializedDatabaseSource["serialized"] {
  let tail: Promise<void> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const predecessor = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    return predecessor.then(work).finally(release);
  };
}

export function structuredField(error: unknown, field: string): unknown {
  if ((typeof error !== "object" || error === null) && typeof error !== "function") {
    return undefined;
  }
  try {
    const descriptor = Object.getOwnPropertyDescriptor(error, field);
    return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

function isDatabaseVehicleError(value: unknown): value is DatabaseVehicleError {
  return typeof value === "object" && value !== null && databaseVehicleErrors.has(value);
}

/** Read only failures minted by this module; structural lookalikes remain opaque. */
export function readDatabaseVehicleFailure(value: unknown): DatabaseVehicleFailure | undefined {
  return isDatabaseVehicleError(value) ? value.failure : undefined;
}

export function sqlstateOf(error: unknown): string | undefined {
  const code = structuredField(error, "code");
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
}

function constraintOf(error: unknown): string | undefined {
  const constraint = structuredField(error, "constraint");
  return typeof constraint === "string" && constraint.length > 0 ? constraint : undefined;
}

function withConstraint<
  Failure extends {
    readonly kind: string;
    readonly provider: DatabaseProviderKind;
    readonly operation: DatabaseVehicleOperation;
    readonly sqlstate: string;
  },
>(failure: Failure, constraint: string | undefined): Failure & { readonly constraint?: string } {
  return Object.freeze(constraint === undefined ? failure : { ...failure, constraint });
}

/** `node:sqlite`'s extended result codes. Its `errstr` is prose and is never read. */
const SQLITE_ERRCODE_KINDS: ReadonlyMap<number, DatabaseVehicleFailure["kind"]> = new Map([
  [2067, "unique-constraint"],
  [1555, "unique-constraint"],
  [2579, "unique-constraint"],
  [787, "foreign-key-constraint"],
  [1299, "not-null-constraint"],
  [275, "check-constraint"],
  [1811, "raised-exception"],
  [5, "busy"],
  [517, "busy"],
  [261, "busy"],
  [8, "read-only-transaction"],
]);

function sqliteVehicleFailure(
  error: unknown,
  operation: DatabaseVehicleOperation,
): DatabaseVehicleFailure {
  const errcode = structuredField(error, "errcode");
  if (typeof errcode !== "number") {
    // A browser quota refusal crosses the Worker transport as SQLSTATE 53100 in `code`, with no
    // errcode. Node's SQLite errors carry `ERR_SQLITE_ERROR`, which is no SQLSTATE.
    const sqlstate = sqlstateOf(error);
    return Object.freeze(
      sqlstate === "53100"
        ? ({ kind: "storage-quota", provider: "sqlite", operation, sqlstate } as const)
        : ({ kind: "vehicle-fault", provider: "sqlite", operation } as const),
    );
  }
  return Object.freeze({
    kind: SQLITE_ERRCODE_KINDS.get(errcode) ?? "vehicle-fault",
    provider: "sqlite",
    operation,
    errcode,
  } as DatabaseVehicleFailure);
}

/** Decode only finite provider fields. Driver name, constructor and prose are irrelevant. */
export function normalizeDatabaseVehicleFailure(
  provider: DatabaseProviderKind,
  error: unknown,
  operation: DatabaseVehicleOperation = "statement",
): DatabaseVehicleFailure {
  if (isDatabaseVehicleError(error)) return error.failure;
  if (provider === "sqlite") return sqliteVehicleFailure(error, operation);
  const sqlstate = sqlstateOf(error);
  const constraint = constraintOf(error);
  // PGlite's wire reports a browser quota refusal as 53100. On `pg` it is a plain disk_full fault.
  if (sqlstate === "53100" && provider === "pglite") {
    return withConstraint(
      { kind: "storage-quota", provider, operation, sqlstate } as const,
      constraint,
    );
  }
  switch (sqlstate) {
    case "23505":
      return withConstraint(
        { kind: "unique-constraint", provider, operation, sqlstate } as const,
        constraint,
      );
    case "23001":
    case "23503":
      return withConstraint(
        { kind: "foreign-key-constraint", provider, operation, sqlstate } as const,
        constraint,
      );
    case "23502":
      return withConstraint(
        { kind: "not-null-constraint", provider, operation, sqlstate } as const,
        constraint,
      );
    case "23514":
      return withConstraint(
        { kind: "check-constraint", provider, operation, sqlstate } as const,
        constraint,
      );
    case "40001":
      return withConstraint(
        { kind: "serialization-conflict", provider, operation, sqlstate } as const,
        constraint,
      );
    case "40P01":
      return withConstraint(
        { kind: "deadlock", provider, operation, sqlstate } as const,
        constraint,
      );
    case "P0001":
      return withConstraint(
        { kind: "raised-exception", provider, operation, sqlstate } as const,
        constraint,
      );
    case "42P01":
    case "42703":
      return withConstraint(
        { kind: "undefined-object", provider, operation, sqlstate } as const,
        constraint,
      );
    case "25006":
      return withConstraint(
        { kind: "read-only-transaction", provider, operation, sqlstate } as const,
        constraint,
      );
    default:
      return Object.freeze({
        kind: "vehicle-fault",
        provider,
        operation,
        ...(sqlstate === undefined ? {} : { sqlstate }),
        ...(constraint === undefined ? {} : { constraint }),
      });
  }
}

export function vehicleError(
  provider: DatabaseProviderKind,
  error: unknown,
  operation: DatabaseVehicleOperation,
): DatabaseVehicleError {
  return isDatabaseVehicleError(error)
    ? error
    : new DatabaseVehicleError(normalizeDatabaseVehicleFailure(provider, error, operation));
}
