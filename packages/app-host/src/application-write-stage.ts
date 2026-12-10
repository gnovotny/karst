import { isProxy } from "node:util/types";

import type { EntityStatement } from "@karst/nf-core";
import {
  isCanonicalShapeProjection,
  validate,
  writeValueRepair,
  type SubstrateTxn,
} from "@karst/db/shape";

import {
  readApplicationDatabaseImageBinding,
  type ApplicationDatabaseImageBinding,
} from "./application-database-binding.js";
import {
  createApplicationTransactionRunner,
  isApplicationTransactionForBinder,
  type ApplicationTransaction,
  type ApplicationSuccessRequestRecord,
} from "./application-transaction.js";
import type { DatabasePort } from "./database-port.js";
import {
  readTrustedApplicationDatabaseError,
  type ExactApplicationWrite,
  type PhysicalMutationResult,
  type ProjectChangeWakeHint,
} from "./physical-database.js";
import { prepareRequestRecordWrite, type RequestRecord } from "./record.js";
import type { WriteOpSpec } from "./write-set.js";

class ApplicationWriteReject extends Error {
  declare readonly repair?: {
    readonly id: string;
    readonly params?: Readonly<Record<string, string | number | boolean>>;
  };

  constructor(
    readonly code: string,
    readonly fault: "user" | "system",
    message: string,
    repair?: {
      readonly id: string;
      readonly params?: Readonly<Record<string, string | number | boolean>>;
    },
  ) {
    super(message);
    this.name = "ApplicationWriteReject";
    if (repair !== undefined) this.repair = repair;
  }
}

/** @internal Exact details carried only by a branded application-writer rejection. */
export interface TrustedApplicationWriteReject {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: ApplicationWriteReject["repair"];
}
const WRITER_ERRORS = new WeakMap<object, TrustedApplicationWriteReject>();

function writeReject(
  code: string,
  fault: "user" | "system",
  message: string,
  repair?: {
    readonly id: string;
    readonly params?: Readonly<Record<string, string | number | boolean>>;
  },
): ApplicationWriteReject {
  const capturedRepair =
    repair === undefined
      ? undefined
      : Object.freeze({
          id: repair.id,
          ...(repair.params === undefined ? {} : { params: Object.freeze({ ...repair.params }) }),
        });
  const error = new ApplicationWriteReject(code, fault, message, capturedRepair);
  WRITER_ERRORS.set(
    error,
    Object.freeze({
      code,
      fault,
      message,
      ...(capturedRepair === undefined ? {} : { repair: capturedRepair }),
    }),
  );
  return error;
}

/** @internal Read writer provenance without trusting structurally similar thrown values. */
export function readTrustedApplicationWriteReject(
  value: unknown,
): TrustedApplicationWriteReject | undefined {
  return typeof value === "object" && value !== null ? WRITER_ERRORS.get(value) : undefined;
}

function translatedTrustedError(value: unknown): ApplicationWriteReject | undefined {
  const details =
    readTrustedApplicationWriteReject(value) ?? readTrustedApplicationDatabaseError(value);
  if (details === undefined) return undefined;
  const translated = writeReject(details.code, details.fault, details.message, details.repair);
  if (
    typeof value === "object" &&
    value !== null &&
    (value as { reason?: unknown }).reason === "blob-inventory-mismatch"
  ) {
    Object.assign(translated, { reason: "blob-inventory-mismatch" });
  }
  return translated;
}

declare const PREPARED_APPLICATION_WRITE: unique symbol;

/** Opaque, immutable write packet prepared by one image-bound stage. */
interface PreparedApplicationWrite {
  readonly [PREPARED_APPLICATION_WRITE]: true;
}

export interface ApplicationWriteStage {
  readonly prepare: (
    ops: readonly WriteOpSpec[],
    record: RequestRecord,
  ) => PreparedApplicationWrite;
  readonly writeIn: (
    transaction: ApplicationTransaction,
    prepared: PreparedApplicationWrite,
  ) => Promise<SubstrateTxn>;
  /** Execute validated rows in the caller's transaction; the caller settles its one request record. */
  readonly writeRowsIn: (
    transaction: ApplicationTransaction,
    ops: readonly WriteOpSpec[],
  ) => Promise<readonly PhysicalMutationResult[]>;
  readonly write: (ops: readonly WriteOpSpec[], record: RequestRecord) => Promise<SubstrateTxn>;
}

interface EntityWriteBinding {
  readonly entity: EntityStatement;
  readonly physicalBlobFields: readonly string[];
}

interface PreparedApplicationWriteData {
  readonly writes: readonly ExactApplicationWrite[];
  readonly record: ApplicationSuccessRequestRecord;
}

const malformedBatch = (): ApplicationWriteReject =>
  writeReject(
    "KST_DATABASE_EXECUTION_FAILED",
    "system",
    "application write batch result was malformed",
  );

const applicationInvariant = (): ApplicationWriteReject =>
  writeReject("KST_REQUEST_RECORD_WRITE_FAILED", "system", "application write failed");

function isPlainDataRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value) || isProxy(value)) {
    return false;
  }
  try {
    if (Object.getPrototypeOf(value) !== Object.prototype) return false;
    return Reflect.ownKeys(value).every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return typeof key === "string" && descriptor?.enumerable === true && "value" in descriptor;
    });
  } catch {
    return false;
  }
}

function exactKeys(value: Readonly<Record<string, unknown>>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function snapshotValue(value: unknown, seen = new WeakSet<object>(), depth = 0): unknown {
  if (depth > 64) throw applicationInvariant();
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    value === undefined
  )
    return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw applicationInvariant();
    return value;
  }
  if (typeof value !== "object" || isProxy(value)) throw applicationInvariant();
  if (seen.has(value)) throw applicationInvariant();
  seen.add(value);
  try {
    if (Object.getPrototypeOf(value) === Date.prototype) {
      const dateValue = Date.prototype.getTime.call(value);
      if (Reflect.ownKeys(value).length !== 0 || !Number.isFinite(dateValue)) {
        throw applicationInvariant();
      }
      return Object.freeze(new Date(dateValue));
    }
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) throw applicationInvariant();
      const keys = Reflect.ownKeys(value);
      if (
        keys.length !== value.length + 1 ||
        keys.some((key) => {
          if (key === "length") return false;
          if (typeof key !== "string" || !/^(0|[1-9][0-9]*)$/.test(key)) return true;
          const index = Number(key);
          const descriptor = Object.getOwnPropertyDescriptor(value, key);
          return (
            !Number.isSafeInteger(index) ||
            index >= value.length ||
            descriptor?.enumerable !== true ||
            !("value" in descriptor)
          );
        })
      )
        throw applicationInvariant();
      return Object.freeze(value.map((entry) => snapshotValue(entry, seen, depth + 1)));
    }
    if (!isPlainDataRecord(value)) throw applicationInvariant();
    return Object.freeze(
      Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [key, snapshotValue(entry, seen, depth + 1)]),
      ),
    );
  } finally {
    seen.delete(value);
  }
}

function snapshotRecord(value: unknown): Readonly<Record<string, unknown>> {
  const snapshot = snapshotValue(value);
  if (!isPlainDataRecord(snapshot)) throw applicationInvariant();
  return snapshot;
}

function targetIdFor(op: WriteOpSpec): string {
  if (op.targetId === undefined) {
    throw writeReject(
      "KST_REQUEST_RECORD_WRITE_FAILED",
      "system",
      `${op.op} requires a target row id (targetId)`,
    );
  }
  if (op.targetId.trim() === "") {
    throw writeReject("KST_EMPTY_ROW_ID", "user", `${op.op} refuses an empty target row id`, {
      id: "supply-row-id",
      params: { op: op.op },
    });
  }
  return op.targetId;
}

function bindValidatedRow(
  entity: EntityStatement,
  row: Record<string, unknown>,
): Readonly<Record<string, unknown>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(row).map(([field, value]) => [
        field,
        entity.fields[field]?.type.kind === "date" && typeof value === "number"
          ? Object.freeze(new Date(value))
          : snapshotValue(value),
      ]),
    ),
  );
}

function snapshotOps(value: unknown): readonly WriteOpSpec[] {
  const snapshot = snapshotValue(value);
  if (!Array.isArray(snapshot)) throw applicationInvariant();
  return Object.freeze(
    snapshot.map((entry) => {
      if (
        !isPlainDataRecord(entry) ||
        !exactKeys(entry, [
          "entity",
          "op",
          "values",
          "targetId",
          "guard",
          "increments",
          "returning",
        ]) ||
        typeof entry.entity !== "string" ||
        (entry.op !== "insert" && entry.op !== "update" && entry.op !== "delete") ||
        !isPlainDataRecord(entry.values) ||
        (entry.targetId !== undefined && typeof entry.targetId !== "string") ||
        (entry.guard !== undefined && (entry.op === "insert" || !isPlainDataRecord(entry.guard))) ||
        (entry.increments !== undefined &&
          (entry.op !== "update" || !isPlainDataRecord(entry.increments))) ||
        (entry.returning !== undefined &&
          (!Array.isArray(entry.returning) ||
            entry.returning.some((column) => typeof column !== "string")))
      ) {
        throw applicationInvariant();
      }
      return entry as unknown as WriteOpSpec;
    }),
  );
}

function planWrites(
  ops: readonly WriteOpSpec[],
  bindings: ReadonlyMap<string, EntityWriteBinding>,
): readonly ExactApplicationWrite[] {
  return Object.freeze(
    ops.map((op) => {
      const binding = bindings.get(op.entity.toLowerCase());
      if (binding === undefined) {
        throw writeReject(
          "KST_REQUEST_RECORD_WRITE_FAILED",
          "system",
          `application write has no entity declaration for ${JSON.stringify(op.entity)}`,
        );
      }
      const rowId = targetIdFor(op);

      const checked = validate(binding.entity, op.op, op.values);
      if (!checked.ok) {
        const first = checked.diagnostics[0]!;
        throw writeReject(
          first.code,
          first.fault,
          checked.diagnostics.map((diagnostic) => diagnostic.message).join("; "),
          writeValueRepair(binding.entity.name, first),
        );
      }
      return Object.freeze({
        kind: op.op,
        entity: binding.entity.name,
        rowId,
        values: bindValidatedRow(binding.entity, checked.row),
        physicalBlobFields: binding.physicalBlobFields,
        ...(op.guard === undefined ? {} : { guard: op.guard }),
        ...(op.increments === undefined ? {} : { increments: op.increments }),
        ...(op.returning === undefined ? {} : { returning: op.returning }),
      });
    }),
  );
}

function snapshotSuccessRecord(record: unknown): ApplicationSuccessRequestRecord {
  const source = snapshotRecord(record);
  if (
    !exactKeys(source, [
      "requestId",
      "tenantId",
      "route",
      "v",
      "pins",
      "meters",
      "substrateTxn",
      "outcome",
      "argsHash",
      "pin",
      "capture",
      "tape",
      "args",
    ])
  )
    throw applicationInvariant();
  const durable = Object.freeze({
    requestId: source.requestId,
    tenantId: source.tenantId,
    route: source.route,
    v: source.v,
    meters: source.meters,
    outcome: "ok" as const,
    argsHash: source.argsHash,
    ...(source.pins === undefined ? {} : { pins: source.pins }),
    ...(source.pin === undefined ? {} : { pin: source.pin }),
    ...(source.capture === undefined ? {} : { capture: source.capture }),
    ...(source.tape === undefined ? {} : { tape: source.tape }),
    ...(source.args === undefined ? {} : { args: source.args }),
  }) as ApplicationSuccessRequestRecord;
  prepareRequestRecordWrite({
    ...durable,
    substrateTxn: Object.freeze({ kind: "pg-lsn", value: "0000000000000000" }),
  });
  return durable;
}

function prepareApplicationWrite(
  rawOps: unknown,
  rawRecord: unknown,
  bindings: ReadonlyMap<string, EntityWriteBinding>,
): PreparedApplicationWriteData {
  return Object.freeze({
    writes: planWrites(snapshotOps(rawOps), bindings),
    record: snapshotSuccessRecord(rawRecord),
  });
}

function assertWriteResults(
  writes: readonly ExactApplicationWrite[],
  results: readonly { readonly affectedRows: number }[],
): void {
  if (!Array.isArray(results) || results.length !== writes.length) throw malformedBatch();
  for (const [index, result] of results.entries()) {
    if (result === null || typeof result !== "object" || result.affectedRows !== 1) {
      const write = writes[index]!;
      if (
        result !== null &&
        typeof result === "object" &&
        result.affectedRows === 0 &&
        (write.kind === "update" || write.kind === "delete")
      ) {
        throw writeReject(
          "KST_WRITE_TARGET_STALE",
          "user",
          `${write.kind}: no ${write.entity} row ${JSON.stringify(write.rowId)}`,
          {
            id: "refresh-row-and-retry",
            params: { op: write.kind, entity: write.entity, id: write.rowId },
          },
        );
      }
      throw malformedBatch();
    }
  }
}

/**
 * Build the writer from the same cached image binding as the transaction runner.
 * Each request is fully snapshotted and validated before the port can open a transaction.
 */
export function createApplicationWriteStage(
  port: DatabasePort,
  imageBinding: ApplicationDatabaseImageBinding,
  wake?: ProjectChangeWakeHint,
): ApplicationWriteStage {
  const binding = readApplicationDatabaseImageBinding(imageBinding);
  if (binding === undefined || !isCanonicalShapeProjection(binding.projection)) {
    throw applicationInvariant();
  }
  const projection = binding.projection;
  const generatedByEntity = new Map(
    projection.generatedTables.map((table) => [table.entity, table] as const),
  );
  const bindings = new Map<string, EntityWriteBinding>();
  for (const entity of Object.values(projection.validators)) {
    const generated = generatedByEntity.get(entity.name);
    if (generated === undefined) throw malformedBatch();
    bindings.set(
      entity.name.toLowerCase(),
      Object.freeze({
        entity,
        physicalBlobFields: Object.freeze(
          generated.columns
            .filter((column) => column.blob)
            .map((column) => column.name)
            .sort(),
        ),
      }),
    );
  }
  const runner = createApplicationTransactionRunner(port, binding.binder, wake);
  const preparedWrites = new WeakMap<PreparedApplicationWrite, PreparedApplicationWriteData>();

  const prepare = (
    ops: readonly WriteOpSpec[],
    record: RequestRecord,
  ): PreparedApplicationWrite => {
    try {
      const data = prepareApplicationWrite(ops, record, bindings);
      const prepared = Object.freeze({}) as PreparedApplicationWrite;
      preparedWrites.set(prepared, data);
      return prepared;
    } catch (error) {
      const translated = translatedTrustedError(error);
      if (translated !== undefined) throw translated;
      throw applicationInvariant();
    }
  };

  const writeIn = async (
    transaction: ApplicationTransaction,
    prepared: PreparedApplicationWrite,
  ): Promise<SubstrateTxn> => {
    if (!isApplicationTransactionForBinder(transaction, binding.binder)) {
      throw applicationInvariant();
    }
    const data =
      typeof prepared === "object" && prepared !== null ? preparedWrites.get(prepared) : undefined;
    if (data === undefined) throw applicationInvariant();

    try {
      assertWriteResults(data.writes, await transaction.storage.executeWriteBatch(data.writes));
      return transaction.request.appendSuccess(data.record);
    } catch (error) {
      const translated = translatedTrustedError(error);
      if (translated !== undefined) throw translated;
      throw applicationInvariant();
    }
  };

  return Object.freeze({
    prepare,
    writeIn,
    async writeRowsIn(transaction: ApplicationTransaction, ops: readonly WriteOpSpec[]) {
      if (!isApplicationTransactionForBinder(transaction, binding.binder)) {
        throw applicationInvariant();
      }
      try {
        const writes = planWrites(snapshotOps(ops), bindings);
        const results = await transaction.storage.executeWriteBatch(writes);
        if (
          results.length !== writes.length ||
          results.some((result) => result.affectedRows !== 0 && result.affectedRows !== 1)
        )
          throw malformedBatch();
        return results;
      } catch (error) {
        const translated = translatedTrustedError(error);
        if (translated !== undefined) throw translated;
        throw applicationInvariant();
      }
    },
    async write(ops: readonly WriteOpSpec[], record: RequestRecord): Promise<SubstrateTxn> {
      const prepared = prepare(ops, record);

      try {
        return await runner.transaction((application) => writeIn(application, prepared));
      } catch (error) {
        const translated = translatedTrustedError(error);
        if (translated !== undefined) throw translated;
        throw applicationInvariant();
      }
    },
  });
}
