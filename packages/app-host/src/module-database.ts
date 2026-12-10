import { isProxy } from "node:util/types";

import type { EntityStatement } from "@karst/nf-core";
import type { Signature } from "@karst/nf-effects";
import {
  prepareCollectionDatabase,
  collectionGuardReads,
  type CollectionDatabase,
  type CollectionField,
  type CollectionSchema,
} from "@karst/db/collection-runtime";
import type { CollectionDialect } from "@karst/db/collection-dialect";
import {
  prepareInsertRow,
  validate,
  type CollectionProjectionFacts,
  type InsertPreparationContext,
  type ShapeDiagnostic,
  type ShapeProjection,
  writeValueRepair,
} from "@karst/db/shape";

import type { RouteEntry } from "./artifact.js";
import type { DatabaseOperationSavepoint } from "./database-port.js";
import type { ModuleCapabilityCall } from "./module-executor.js";
import { ModuleUnavailableError } from "./module-executor-contract.js";
import { CapabilityDeniedError } from "./narrow.js";

export const MODULE_DATABASE_QUERY_PATH = Object.freeze(["db", "query"] as const);

/**
 * One invocation's worker collection operations. The
 * worker numbers each operation, opens it with its first statement packet and
 * sends a separate rollback only when the operation throws after opening.
 */
export interface ModuleCollectionOperations {
  /** Run one statement of `operation`; `open` first opens the operation's savepoint. */
  readonly statement: <T>(operation: number, open: boolean, run: () => Promise<T>) => Promise<T>;
  /** Roll `operation` back to its savepoint; inert when it never opened one. */
  readonly rollback: (operation: number) => Promise<void>;
  /** End `operation` after it succeeded; a commit that fails rejects. Immediate entries only. */
  readonly end: (operation: number) => Promise<void>;
  /** Open one authored `transaction`, settling any operation left open first. */
  readonly transactionOpen: (transaction: number) => Promise<void>;
  /** Save the innermost open `transaction`, which must be this one; a refused save rolls it back. */
  readonly transactionCommit: (transaction: number) => Promise<void>;
  /** Discard the innermost open `transaction`, which must be this one. */
  readonly transactionRollback: (transaction: number) => Promise<void>;
}

const MODULE_DATABASE_BOUNDARY_ACTIONS: ReadonlyMap<
  unknown,
  Exclude<keyof ModuleCollectionOperations, "statement">
> = new Map([
  ["rollback", "rollback"],
  ["end", "end"],
  ["transaction-open", "transactionOpen"],
  ["transaction-commit", "transactionCommit"],
  ["transaction-rollback", "transactionRollback"],
]);

export interface ModuleDatabaseReach {
  /** Qualified physical table names, or `db.*` when the worker cannot prove a bound. */
  readonly reads: readonly string[];
  /** Qualified physical table names, or `db.*` when the worker cannot prove a bound. */
  readonly writes: readonly string[];
}

/** One prepared native insert row; `rawValues` is its authored record. */
interface ModuleInsertRow {
  readonly values: Readonly<Record<string, unknown>>;
  readonly rawValues: Readonly<Record<string, unknown>>;
  readonly allocationOrdinal?: number;
}

type ModuleDatabaseOperation =
  | {
      readonly kind: "select";
      readonly metadataKind: "select";
    }
  | {
      readonly kind: "insert";
      readonly metadataKind: "insert";
      readonly physical: string;
      readonly values: Readonly<Record<string, unknown>>;
      readonly rawValues?: Readonly<Record<string, unknown>>;
      readonly allocationOrdinal?: number;
      readonly returning?: Readonly<Record<string, string>>;
    }
  | {
      /** Two or more rows from one `values([...])` call, in authored order. */
      readonly kind: "insert-rows";
      readonly metadataKind: "insert";
      readonly physical: string;
      readonly rows: readonly ModuleInsertRow[];
      readonly returning?: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: "update";
      readonly metadataKind: "update";
      readonly physical: string;
      readonly values: Readonly<Record<string, unknown>>;
      readonly targetId?: unknown;
      /**
       * The logical `where` of a structured update: its packet carries no SQL, and the host
       * renders this into the one statement that writes the row.
       */
      readonly guard?: Readonly<Record<string, unknown>>;
      /** `$inc` per number field, apart from `values`; also makes the packet structured. */
      readonly increments?: Readonly<Record<string, number>>;
      readonly returning?: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: "delete";
      readonly metadataKind: "delete";
      readonly physical: string;
      readonly targetId: unknown;
      /** As on `update`: rendered by the host into the one statement that deletes the row. */
      readonly guard?: Readonly<Record<string, unknown>>;
      readonly returning?: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: "raw";
      readonly metadataKind?: "select" | "insert" | "update" | "delete";
    }
  | {
      readonly kind: "unavailable";
      readonly metadataKind?: "select" | "insert" | "update" | "delete";
    };

/** The complete cloneable worker → host database packet. */
export interface ModuleDatabaseQuery {
  /** Empty for a structured write: a collection write, whose statement the host builds. */
  readonly sql: string;
  readonly params: readonly unknown[];
  readonly method: "all" | "execute";
  readonly reach: ModuleDatabaseReach;
  readonly operation: ModuleDatabaseOperation;
  /** Present only on the executor-owned ordinary collection translator. */
  readonly collectionGeneration?: string;
  /** The engine whose dialect wrote `sql`, from the same translator. */
  readonly collectionEngine?: string;
}

export interface ModuleInsertPreparation {
  readonly mutationId: string;
  /** Exact physical table to the image's writer entity declaration. */
  readonly contexts: Readonly<Record<string, InsertPreparationContext>>;
}

/** Project the image's written entity declarations onto the physical table names the worker sees. */
export function createModuleInsertPreparation(input: {
  readonly mutationId: string;
  readonly entities: Iterable<EntityStatement>;
  readonly serverTableEntities: Readonly<Record<string, string>> | undefined;
}): ModuleInsertPreparation {
  if (input.mutationId.length === 0 || input.serverTableEntities === undefined) {
    throw transportFault("unknown", "insert preparation context is unavailable");
  }
  const byEntity = new Map([...input.entities].map((entity) => [entity.name, entity]));
  const entries: Array<readonly [string, InsertPreparationContext]> = [];
  for (const [physicalName, entity] of Object.entries(input.serverTableEntities)) {
    const declaration = byEntity.get(entity);
    if (declaration === undefined) continue;
    entries.push([canonicalPhysical(physicalName), Object.freeze({ entity: declaration })]);
  }
  return Object.freeze({
    mutationId: input.mutationId,
    contexts: Object.freeze(Object.fromEntries(entries)),
  });
}

declare const AUTHORIZED_MODULE_PACKET: unique symbol;
declare const MODULE_DATABASE_AUTHORITY: unique symbol;

/**
 * An authorized query packet. Its fields are diagnostic/transport data; only
 * private provenance, not this structural shape, authorizes execution.
 */
export interface AuthorizedModulePacket extends ModuleDatabaseQuery {
  readonly [AUTHORIZED_MODULE_PACKET]: true;
}

/** Opaque composition identity shared by one projection binder and its packet gate. */
export interface ModuleDatabaseAuthority {
  readonly [MODULE_DATABASE_AUTHORITY]: true;
}

type AuthorizedModuleOperation =
  | { readonly kind: "select" }
  | {
      readonly kind: "raw";
      readonly metadataKind?: "select" | "insert" | "update" | "delete";
    }
  | {
      readonly kind: "insert" | "update";
      readonly entity: string;
      readonly values: Readonly<Record<string, unknown>>;
      readonly rawValues?: Readonly<Record<string, unknown>>;
      readonly targetId?: string;
      readonly guard?: Readonly<Record<string, unknown>>;
      readonly increments?: Readonly<Record<string, number>>;
      readonly returning?: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: "insert-rows";
      readonly entity: string;
      readonly rows: readonly Pick<ModuleInsertRow, "values" | "rawValues">[];
      readonly returning?: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: "delete";
      readonly entity: string;
      readonly targetId: string;
      readonly guard?: Readonly<Record<string, unknown>>;
      readonly returning?: Readonly<Record<string, string>>;
    };

interface AuthorizedPacketState {
  readonly authority: ModuleDatabaseAuthority;
  readonly sql: string;
  readonly params: readonly unknown[];
  readonly method: "all" | "execute";
  readonly operation: AuthorizedModuleOperation;
  readonly collectionEngine?: string;
}

const authorizedPackets = new WeakMap<object, AuthorizedPacketState>();
const trustedWorkerPackets = new WeakSet<object>();
const moduleAuthorities = new WeakMap<
  object,
  {
    readonly sourceServerTableEntities: Readonly<Record<string, string>>;
    readonly admittedServerTableEntities: Readonly<Record<string, string>>;
    readonly projection: ShapeProjection | undefined;
  }
>();

/** @internal The worker's collection schema from the selected image's collection facts. */
export function runtimeCollectionSchema(facts: CollectionProjectionFacts): CollectionSchema {
  const scalarKind = (
    kind: CollectionProjectionFacts["collections"][string]["fields"][string]["kind"],
  ): CollectionField["kind"] =>
    kind === "id" ? "uuid" : kind === "relationship-id" ? "reference" : kind;
  const collections = Object.fromEntries(
    Object.entries(facts.collections).map(([key, collection]) => [
      key,
      {
        key: collection.key,
        entity: collection.entity,
        physicalTable: collection.physicalTable,
        idField: collection.idField,
        fields: Object.fromEntries(
          Object.entries(collection.fields).map(([name, field]) => [
            name,
            {
              physicalName: field.physicalName,
              kind: scalarKind(field.kind),
              required: field.required,
              ...(field.default === undefined ? {} : { default: field.default }),
              ...(field.enumValues === undefined ? {} : { enumValues: field.enumValues }),
              ...(field.stampWhen === undefined ? {} : { stampWhen: field.stampWhen }),
            },
          ]),
        ),
        relations: Object.fromEntries(
          Object.entries(collection.relations).map(([name, relation]) => [
            name,
            {
              target: relation.target,
              sourceField: relation.sourceField,
              targetField: relation.targetField,
              cardinality: relation.cardinality,
            },
          ]),
        ),
        ...(collection.title === undefined ? {} : { title: collection.title }),
        ...(collection.access === undefined ? {} : { access: collection.access }),
      },
    ]),
  );
  return Object.freeze({ generation: facts.generation, collections });
}

const COLLECTION_GUARD_SCHEMAS = new WeakMap<ShapeProjection, CollectionSchema>();

/** The image's collection schema, built once per projection: what capture validates against. */
export function collectionGuardSchema(projection: ShapeProjection): CollectionSchema {
  let schema = COLLECTION_GUARD_SCHEMAS.get(projection);
  if (schema === undefined) {
    schema = runtimeCollectionSchema(projection.collectionFacts);
    COLLECTION_GUARD_SCHEMAS.set(projection, schema);
  }
  return schema;
}

const COLLECTION_GUARD_DATABASES = new WeakMap<object, CollectionDatabase>();

/** One image's collection database over one engine's tables, built on its first guarded write. */
export function collectionGuardDatabase(
  projection: ShapeProjection,
  tables: Readonly<Record<string, unknown>>,
  dialect: CollectionDialect,
): CollectionDatabase {
  let database = COLLECTION_GUARD_DATABASES.get(tables);
  if (database === undefined) {
    database = prepareCollectionDatabase(collectionGuardSchema(projection), tables, dialect);
    COLLECTION_GUARD_DATABASES.set(tables, database);
  }
  return database;
}

/** Host-owned database adapter. Drizzle builders and table objects never cross this seam. */
export type ModuleDatabaseQueryCall = ((
  query: AuthorizedModulePacket,
) => readonly unknown[] | Promise<readonly unknown[]>) & {
  /** The owning transaction's per-operation savepoint, when it can isolate one operation. */
  readonly operationSavepoint?: () => Promise<DatabaseOperationSavepoint>;
  /**
   * What an authored `transaction` opens, when it is not an operation savepoint: on an immediate
   * entry, one owner transaction held for the callback.
   */
  readonly transactionScope?: () => Promise<DatabaseOperationSavepoint>;
  /** Whether a failed statement left the owning transaction aborted. */
  readonly transactionAborted?: () => boolean;
  /** One invocation's collection-operation boundaries. */
  readonly collectionOperations?: ModuleCollectionOperations;
};

function transportFault(version: string, detail: string): ModuleUnavailableError {
  return new ModuleUnavailableError(version, "route-not-loaded", `database transport ${detail}`);
}

function exactStringArray(value: unknown): readonly string[] | undefined {
  if (
    !Array.isArray(value) ||
    value.some((entry) => typeof entry !== "string" || entry.length === 0)
  ) {
    return undefined;
  }
  const stable = [...new Set(value)].sort();
  if (stable.length !== value.length || stable.some((entry, index) => entry !== value[index])) {
    return undefined;
  }
  return Object.freeze(stable);
}

function snapshotAuthorityMap(
  version: string,
  value: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  if (isProxy(value) || !Object.isFrozen(value)) {
    throw transportFault(version, "physical authority is unavailable");
  }
  try {
    if (Object.getPrototypeOf(value) !== Object.prototype) {
      throw transportFault(version, "physical authority is unavailable");
    }
    const entries: Array<readonly [string, string]> = [];
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        typeof key !== "string" ||
        key.length === 0 ||
        descriptor === undefined ||
        descriptor.enumerable !== true ||
        !("value" in descriptor) ||
        typeof descriptor.value !== "string" ||
        descriptor.value.length === 0
      ) {
        throw transportFault(version, "physical authority is unavailable");
      }
      entries.push([key, descriptor.value]);
    }
    return Object.freeze(Object.fromEntries(entries));
  } catch (error) {
    if (error instanceof ModuleUnavailableError) throw error;
    throw transportFault(version, "physical authority is unavailable");
  }
}

function snapshotTransportValue(
  value: unknown,
  ancestors: WeakSet<object>,
  malformed: () => never,
  depth = 0,
): unknown {
  if (depth > 64) return malformed();
  if (
    value === undefined ||
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  )
    return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : malformed();
  if (typeof value !== "object" || isProxy(value) || ancestors.has(value)) return malformed();
  let prototype: object | null;
  try {
    prototype = Object.getPrototypeOf(value);
  } catch {
    return malformed();
  }
  if (prototype === Date.prototype) {
    try {
      const milliseconds = Date.prototype.getTime.call(value);
      return Number.isFinite(milliseconds) ? new Date(milliseconds) : malformed();
    } catch {
      return malformed();
    }
  }
  if (prototype === Uint8Array.prototype) {
    try {
      return new Uint8Array(value as Uint8Array);
    } catch {
      return malformed();
    }
  }
  if (prototype === ArrayBuffer.prototype) {
    try {
      return ArrayBuffer.prototype.slice.call(value, 0) as ArrayBuffer;
    } catch {
      return malformed();
    }
  }
  ancestors.add(value);
  try {
    const descriptors = Reflect.ownKeys(value).map(
      (key) => [key, Object.getOwnPropertyDescriptor(value, key)] as const,
    );
    if (
      descriptors.some(([, descriptor]) => descriptor === undefined || !("value" in descriptor))
    ) {
      return malformed();
    }
    if (Array.isArray(value)) {
      if (prototype !== Array.prototype) return malformed();
      const length = value.length;
      const allowed = new Set<PropertyKey>(["length"]);
      const descriptorOf = new Map(descriptors);
      const result: unknown[] = [];
      for (let index = 0; index < length; index += 1) {
        const key = String(index);
        const descriptor = descriptorOf.get(key);
        if (descriptor === undefined || !("value" in descriptor)) return malformed();
        allowed.add(key);
        result.push(snapshotTransportValue(descriptor.value, ancestors, malformed, depth + 1));
      }
      if (descriptors.some(([key]) => !allowed.has(key))) return malformed();
      return Object.freeze(result);
    }
    if (prototype !== Object.prototype) return malformed();
    const entries: Array<readonly [string, unknown]> = [];
    for (const [key, descriptor] of descriptors) {
      if (
        typeof key !== "string" ||
        descriptor === undefined ||
        descriptor.enumerable !== true ||
        !("value" in descriptor)
      )
        return malformed();
      entries.push([
        key,
        snapshotTransportValue(descriptor.value, ancestors, malformed, depth + 1),
      ]);
    }
    return Object.freeze(Object.fromEntries(entries));
  } catch {
    return malformed();
  } finally {
    ancestors.delete(value);
  }
}

function snapshotPacketValue(version: string, value: unknown): unknown {
  return snapshotTransportValue(value, new WeakSet<object>(), () => {
    throw transportFault(version, "packet is malformed");
  });
}

function shapePreparationFault(entity: string, diagnostic: ShapeDiagnostic): Error {
  const repair = writeValueRepair(entity, diagnostic);
  return Object.assign(new Error(diagnostic.message), {
    code: diagnostic.code,
    fault: diagnostic.fault,
    ...(repair === undefined ? {} : { repair }),
  });
}

function samePreparedValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() === right.getTime();
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((entry, index) => samePreparedValue(entry, right[index]))
    );
  }
  if (
    typeof left === "object" &&
    left !== null &&
    typeof right === "object" &&
    right !== null &&
    Object.getPrototypeOf(left) === Object.prototype &&
    Object.getPrototypeOf(right) === Object.prototype
  ) {
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key, index) =>
          key === rightKeys[index] &&
          samePreparedValue(
            (left as Record<string, unknown>)[key],
            (right as Record<string, unknown>)[key],
          ),
      )
    );
  }
  return false;
}

function isPacketRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeInsertRow(version: string, value: unknown): ModuleInsertRow {
  if (!isPacketRecord(value)) throw transportFault(version, "packet is malformed");
  const { values, rawValues, allocationOrdinal } = value;
  if (
    Object.keys(value).some(
      (key) => key !== "values" && key !== "rawValues" && key !== "allocationOrdinal",
    ) ||
    !isPacketRecord(values) ||
    !isPacketRecord(rawValues) ||
    (allocationOrdinal !== undefined &&
      (!Number.isSafeInteger(allocationOrdinal) || (allocationOrdinal as number) < 0))
  ) {
    throw transportFault(version, "packet is malformed");
  }
  return Object.freeze({
    values,
    rawValues,
    ...(allocationOrdinal === undefined ? {} : { allocationOrdinal: allocationOrdinal as number }),
  });
}

function decodeOperation(version: string, value: unknown): ModuleDatabaseOperation {
  const operation = snapshotPacketValue(version, value);
  if (typeof operation !== "object" || operation === null || Array.isArray(operation)) {
    throw transportFault(version, "packet is malformed");
  }
  const candidate = operation as Partial<ModuleDatabaseOperation> & {
    readonly physical?: unknown;
    readonly values?: unknown;
    readonly targetId?: unknown;
    readonly metadataKind?: unknown;
    readonly rawValues?: unknown;
    readonly allocationOrdinal?: unknown;
    readonly rows?: unknown;
    readonly returning?: unknown;
    readonly guard?: unknown;
    readonly increments?: unknown;
  };
  const returning =
    candidate.returning === undefined
      ? undefined
      : (() => {
          if (
            typeof candidate.returning !== "object" ||
            candidate.returning === null ||
            Array.isArray(candidate.returning) ||
            Object.entries(candidate.returning).some(
              ([key, value]) => key.length === 0 || typeof value !== "string" || value.length === 0,
            )
          ) {
            throw transportFault(version, "packet is malformed");
          }
          return candidate.returning as Readonly<Record<string, string>>;
        })();
  if (candidate.kind === "select" && candidate.metadataKind === "select") {
    return Object.freeze({ kind: "select", metadataKind: "select" });
  }
  if (
    candidate.kind === "insert" &&
    candidate.metadataKind === "insert" &&
    typeof candidate.physical === "string" &&
    candidate.physical.length > 0 &&
    typeof candidate.values === "object" &&
    candidate.values !== null &&
    !Array.isArray(candidate.values) &&
    (candidate.rawValues === undefined ||
      (typeof candidate.rawValues === "object" &&
        candidate.rawValues !== null &&
        !Array.isArray(candidate.rawValues))) &&
    (candidate.allocationOrdinal === undefined ||
      (Number.isSafeInteger(candidate.allocationOrdinal) &&
        (candidate.allocationOrdinal as number) >= 0))
  ) {
    return Object.freeze({
      kind: "insert",
      metadataKind: "insert",
      physical: candidate.physical,
      values: candidate.values as Readonly<Record<string, unknown>>,
      ...(candidate.rawValues === undefined
        ? {}
        : { rawValues: candidate.rawValues as Readonly<Record<string, unknown>> }),
      ...(candidate.allocationOrdinal === undefined
        ? {}
        : { allocationOrdinal: candidate.allocationOrdinal as number }),
      ...(returning === undefined ? {} : { returning }),
    });
  }
  if (
    candidate.kind === "insert-rows" &&
    candidate.metadataKind === "insert" &&
    typeof candidate.physical === "string" &&
    candidate.physical.length > 0 &&
    Array.isArray(candidate.rows) &&
    candidate.rows.length > 1
  ) {
    return Object.freeze({
      kind: "insert-rows",
      metadataKind: "insert",
      physical: candidate.physical,
      rows: Object.freeze(candidate.rows.map((row: unknown) => decodeInsertRow(version, row))),
      ...(returning === undefined ? {} : { returning }),
    });
  }
  if (
    candidate.kind === "update" &&
    candidate.metadataKind === "update" &&
    typeof candidate.physical === "string" &&
    candidate.physical.length > 0 &&
    typeof candidate.values === "object" &&
    candidate.values !== null &&
    !Array.isArray(candidate.values) &&
    (candidate.guard === undefined || isPacketRecord(candidate.guard)) &&
    (candidate.increments === undefined || isPacketRecord(candidate.increments))
  ) {
    return Object.freeze({
      kind: "update",
      metadataKind: "update",
      physical: candidate.physical,
      values: candidate.values as Readonly<Record<string, unknown>>,
      ...(candidate.targetId === undefined ? {} : { targetId: candidate.targetId }),
      ...(candidate.guard === undefined
        ? {}
        : { guard: candidate.guard as Readonly<Record<string, unknown>> }),
      ...(candidate.increments === undefined
        ? {}
        : { increments: candidate.increments as Readonly<Record<string, number>> }),
      ...(returning === undefined ? {} : { returning }),
    });
  }
  if (
    candidate.kind === "delete" &&
    candidate.metadataKind === "delete" &&
    typeof candidate.physical === "string" &&
    candidate.physical.length > 0 &&
    Object.prototype.hasOwnProperty.call(candidate, "targetId") &&
    (candidate.guard === undefined || isPacketRecord(candidate.guard))
  ) {
    return Object.freeze({
      kind: "delete",
      metadataKind: "delete",
      physical: candidate.physical,
      targetId: candidate.targetId,
      ...(candidate.guard === undefined
        ? {}
        : { guard: candidate.guard as Readonly<Record<string, unknown>> }),
      ...(returning === undefined ? {} : { returning }),
    });
  }
  if (
    (candidate.kind === "raw" || candidate.kind === "unavailable") &&
    (candidate.metadataKind === undefined ||
      candidate.metadataKind === "select" ||
      candidate.metadataKind === "insert" ||
      candidate.metadataKind === "update" ||
      candidate.metadataKind === "delete")
  ) {
    return Object.freeze({
      kind: candidate.kind,
      ...(candidate.metadataKind === undefined ? {} : { metadataKind: candidate.metadataKind }),
    });
  }
  throw transportFault(version, "packet is malformed");
}

export function decodeModuleDatabaseQuery(
  version: string,
  args: readonly unknown[],
): ModuleDatabaseQuery {
  const value = args.length === 1 ? args[0] : undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw transportFault(version, "packet is malformed");
  }
  const packet = value as Partial<ModuleDatabaseQuery>;
  const reads = exactStringArray(packet.reach?.reads);
  const writes = exactStringArray(packet.reach?.writes);
  if (
    (packet.method !== "all" && packet.method !== "execute") ||
    reads === undefined ||
    writes === undefined ||
    (packet.collectionGeneration !== undefined &&
      (typeof packet.collectionGeneration !== "string" ||
        packet.collectionGeneration.length === 0)) ||
    (packet.collectionEngine !== undefined &&
      (typeof packet.collectionEngine !== "string" || packet.collectionGeneration === undefined))
  ) {
    throw transportFault(version, "packet is malformed");
  }
  const operation = decodeOperation(version, packet.operation);
  // A guard or an increment exists only on the collection write, which sends no SQL.
  const structured =
    packet.sql === undefined ||
    (operation.kind === "update" &&
      (operation.guard !== undefined || operation.increments !== undefined)) ||
    (operation.kind === "delete" && operation.guard !== undefined);
  if (
    structured
      ? packet.sql !== undefined ||
        packet.params !== undefined ||
        packet.collectionGeneration === undefined ||
        (operation.kind !== "insert" &&
          operation.kind !== "insert-rows" &&
          operation.kind !== "update" &&
          operation.kind !== "delete")
      : typeof packet.sql !== "string" || packet.sql.length === 0 || !Array.isArray(packet.params)
  ) {
    throw transportFault(version, "packet is malformed");
  }
  return Object.freeze({
    sql: packet.sql ?? "",
    params:
      packet.params === undefined
        ? Object.freeze([])
        : (snapshotPacketValue(version, packet.params) as readonly unknown[]),
    method: packet.method,
    reach: Object.freeze({ reads, writes }),
    operation,
    ...(packet.collectionGeneration === undefined
      ? {}
      : { collectionGeneration: packet.collectionGeneration }),
    ...(packet.collectionEngine === undefined ? {} : { collectionEngine: packet.collectionEngine }),
  });
}

function permits(envelope: Signature, kind: "reads" | "writes", entity: string): boolean {
  return envelope.effects.some(
    (effect) =>
      effect.kind === kind &&
      (effect.subject === "db.*" || effect.subject.split(".", 1)[0] === entity),
  );
}

/**
 * Map the worker's physical reach through the artifact and enforce the route's
 * exact read/write envelope before any host database adapter is entered.
 */
export function authorizeModuleDatabaseQuery(
  query: ModuleDatabaseQuery,
  envelope: Signature,
  serverTableEntities: Readonly<Record<string, string>> | undefined,
): void {
  for (const kind of ["reads", "writes"] as const) {
    for (const physical of query.reach[kind]) {
      if (physical === "db.*") {
        if (!envelope.effects.some((effect) => effect.kind === kind && effect.subject === "db.*")) {
          throw new CapabilityDeniedError("db.query", `${kind} db.*`);
        }
        continue;
      }
      const canonicalPhysical = physical.includes(".") ? physical : `public.${physical}`;
      const entity =
        serverTableEntities !== undefined && Object.hasOwn(serverTableEntities, canonicalPhysical)
          ? serverTableEntities[canonicalPhysical]
          : undefined;
      if (entity === undefined) {
        if (!envelope.effects.some((effect) => effect.kind === kind && effect.subject === "db.*")) {
          throw new CapabilityDeniedError("db.query", `${kind} db.*`);
        }
        continue;
      }
      if (!permits(envelope, kind, entity)) {
        throw new CapabilityDeniedError("db.query", `${kind} ${entity}`);
      }
    }
  }
}

/** A packet's physical table name as `serverTableEntities` keys it; `db.*` stays itself. */
export function canonicalPhysical(value: string): string {
  return value.includes(".") ? value : `public.${value}`;
}

/**
 * The Worker validated the guard against the same collection facts, so a refusal here is a packet
 * that does not correspond. Its reads come from the guard, not the packet, so a guard cannot read
 * a table the envelope check above never saw.
 */
function admitWriteGuard(
  version: string,
  query: ModuleDatabaseQuery,
  entity: string,
  guard: unknown,
  authority: Readonly<Record<string, string>>,
  projection: ShapeProjection | undefined,
): void {
  const unavailable = () =>
    transportFault(version, "builder operation correspondence is unavailable");
  if (projection === undefined) throw unavailable();
  let reads: readonly string[];
  try {
    reads = collectionGuardReads(collectionGuardSchema(projection), entity, guard);
  } catch {
    throw unavailable();
  }
  const stated = new Set(
    query.reach.reads.flatMap((physical) => {
      const name = canonicalPhysical(physical);
      return Object.hasOwn(authority, name) ? [authority[name]!] : [];
    }),
  );
  if (reads.some((read) => !stated.has(read))) throw unavailable();
}

/** `values` went through `validate`; each increment needs its own check, since none sees it. */
function admitUpdateIncrements(
  version: string,
  declaration: EntityStatement,
  values: Readonly<Record<string, unknown>>,
  increments: Readonly<Record<string, unknown>>,
): void {
  const entries = Object.entries(increments);
  if (
    entries.length === 0 ||
    entries.some(
      ([name, n]) =>
        !Object.hasOwn(declaration.fields, name) ||
        declaration.fields[name]!.type.kind !== "number" ||
        Object.hasOwn(values, name) ||
        !Number.isFinite(n),
    )
  )
    throw transportFault(version, "builder operation correspondence is unavailable");
}

/** Re-prepare one captured row on the host; returns its allocation ordinal. */
function admitPreparedInsertRow(
  version: string,
  insertPreparation: ModuleInsertPreparation,
  context: InsertPreparationContext,
  row: ModuleInsertRow,
  admittedAllocationOrdinals: Set<number>,
): number | undefined {
  const prepared = prepareInsertRow({
    context,
    mutationId: insertPreparation.mutationId,
    raw: row.rawValues,
    ...(row.allocationOrdinal === undefined ? {} : { allocationOrdinal: row.allocationOrdinal }),
  });
  if (!prepared.ok) throw shapePreparationFault(context.entity.name, prepared.diagnostics[0]!);
  if (!samePreparedValue(prepared.row, row.values)) {
    throw transportFault(version, "insert preparation correspondence failed");
  }
  if (prepared.allocationOrdinal !== undefined) {
    if (admittedAllocationOrdinals.has(prepared.allocationOrdinal)) {
      throw transportFault(version, "insert allocation ordinal was reused");
    }
    admittedAllocationOrdinals.add(prepared.allocationOrdinal);
  }
  return prepared.allocationOrdinal;
}

function authorizeOperation(
  version: string,
  query: ModuleDatabaseQuery,
  authority: Readonly<Record<string, string>> | undefined,
  insertPreparation: ModuleInsertPreparation | undefined,
  admittedAllocationOrdinals: Set<number>,
  projection: ShapeProjection | undefined,
): AuthorizedModuleOperation {
  if (query.operation.kind === "raw") {
    if (
      query.method !== "execute" ||
      query.reach.reads.length !== 1 ||
      query.reach.reads[0] !== "db.*" ||
      query.reach.writes.length !== 1 ||
      query.reach.writes[0] !== "db.*"
    ) {
      throw transportFault(version, "builder operation correspondence is unavailable");
    }
    return Object.freeze({
      kind: "raw",
      ...(query.operation.metadataKind === undefined
        ? {}
        : { metadataKind: query.operation.metadataKind }),
    });
  }
  if (query.operation.kind === "unavailable") {
    throw transportFault(version, "builder operation correspondence is unavailable");
  }
  if (authority === undefined || !Object.isFrozen(authority)) {
    throw transportFault(version, "physical authority is unavailable");
  }
  if (query.operation.kind === "select") {
    if (query.reach.writes.length !== 0) {
      throw transportFault(version, "builder operation correspondence is unavailable");
    }
    return Object.freeze({ kind: "select" });
  }
  const physical = canonicalPhysical(query.operation.physical);
  if (query.reach.writes.length !== 1 || canonicalPhysical(query.reach.writes[0]!) !== physical) {
    throw transportFault(version, "builder operation correspondence is unavailable");
  }
  const entity = Object.hasOwn(authority, physical) ? authority[physical] : undefined;
  if (entity === undefined) {
    throw transportFault(version, "builder operation correspondence is unavailable");
  }
  if (query.operation.kind === "delete") {
    if (
      typeof query.operation.targetId !== "string" ||
      (query.sql !== "" &&
        (query.params.length !== 1 || query.params[0] !== query.operation.targetId))
    ) {
      throw transportFault(version, "builder operation correspondence is unavailable");
    }
    const { guard } = query.operation;
    if (guard !== undefined) admitWriteGuard(version, query, entity, guard, authority, projection);
    return Object.freeze({
      kind: "delete",
      entity,
      targetId: query.operation.targetId.toLowerCase(),
      ...(guard === undefined
        ? {}
        : {
            guard: snapshotPacketValue(version, guard) as Readonly<Record<string, unknown>>,
          }),
      ...(query.operation.returning === undefined ? {} : { returning: query.operation.returning }),
    });
  }
  if (query.operation.kind === "insert-rows") {
    const context = insertPreparation?.contexts[physical];
    if (insertPreparation === undefined || context === undefined) {
      throw transportFault(version, "insert preparation context is unavailable");
    }
    // The worker allocates one values([...]) call's missing ids consecutively
    // in row order; a reordered or gapped packet is not that capture.
    let previousOrdinal: number | undefined;
    for (const row of query.operation.rows) {
      const ordinal = admitPreparedInsertRow(
        version,
        insertPreparation,
        context,
        row,
        admittedAllocationOrdinals,
      );
      if (ordinal === undefined) continue;
      if (previousOrdinal !== undefined && ordinal !== previousOrdinal + 1) {
        throw transportFault(version, "insert allocation ordinals are not consecutive");
      }
      previousOrdinal = ordinal;
    }
    return Object.freeze({
      kind: "insert-rows",
      entity,
      rows: Object.freeze(
        query.operation.rows.map((row) =>
          Object.freeze({
            values: snapshotPacketValue(version, row.values) as Readonly<Record<string, unknown>>,
            rawValues: row.rawValues,
          }),
        ),
      ),
      ...(query.operation.returning === undefined ? {} : { returning: query.operation.returning }),
    });
  }
  if (query.operation.kind === "insert") {
    const context = insertPreparation?.contexts[physical];
    const rawValues = query.operation.rawValues;
    if (insertPreparation === undefined || context === undefined || rawValues === undefined) {
      throw transportFault(version, "insert preparation context is unavailable");
    }
    admitPreparedInsertRow(
      version,
      insertPreparation,
      context,
      { ...query.operation, rawValues },
      admittedAllocationOrdinals,
    );
  } else if (query.operation.kind === "update") {
    const { guard, increments } = query.operation;
    if (
      typeof query.operation.targetId !== "string" ||
      // A guard alone has no empty write: its runtime reads the row instead of sending a packet.
      (query.sql === ""
        ? increments === undefined && Object.keys(query.operation.values).length === 0
        : query.params.at(-1) !== query.operation.targetId)
    )
      throw transportFault(version, "builder operation correspondence is unavailable");
    const context = insertPreparation?.contexts[physical];
    if (context === undefined) {
      throw transportFault(version, "write validation context is unavailable");
    }
    const checked = validate(
      context.entity,
      "update",
      query.operation.values as Record<string, unknown>,
    );
    if (!checked.ok) throw shapePreparationFault(context.entity.name, checked.diagnostics[0]!);
    if (!samePreparedValue(checked.row, query.operation.values)) {
      throw transportFault(version, "update validation correspondence failed");
    }
    if (increments !== undefined) {
      admitUpdateIncrements(version, context.entity, query.operation.values, increments);
    }
    if (guard !== undefined) {
      admitWriteGuard(version, query, entity, guard, authority, projection);
    }
  }
  return Object.freeze({
    kind: query.operation.kind,
    entity,
    values: snapshotPacketValue(version, query.operation.values) as Readonly<
      Record<string, unknown>
    >,
    ...(query.operation.kind === "insert"
      ? { rawValues: query.operation.rawValues }
      : { targetId: (query.operation.targetId as string).toLowerCase() }),
    ...(query.operation.kind === "update" && query.operation.guard !== undefined
      ? {
          guard: snapshotPacketValue(version, query.operation.guard) as Readonly<
            Record<string, unknown>
          >,
        }
      : {}),
    ...(query.operation.kind === "update" && query.operation.increments !== undefined
      ? {
          increments: snapshotPacketValue(version, query.operation.increments) as Readonly<
            Record<string, number>
          >,
        }
      : {}),
    ...(query.operation.returning === undefined ? {} : { returning: query.operation.returning }),
  });
}

function mintAuthorizedModulePacket(
  version: string,
  query: ModuleDatabaseQuery,
  authority: ModuleDatabaseAuthority,
  operation: AuthorizedModuleOperation,
): AuthorizedModulePacket {
  const packet = Object.freeze({ ...query }) as AuthorizedModulePacket;
  authorizedPackets.set(
    packet,
    Object.freeze({
      authority,
      sql: query.sql,
      params: snapshotPacketValue(version, query.params) as readonly unknown[],
      method: query.method,
      operation,
      ...(query.collectionEngine === undefined ? {} : { collectionEngine: query.collectionEngine }),
    }),
  );
  return packet;
}

/** Deep-module bridge used only by the physical database implementation. */
export function readAuthorizedModulePacket(
  packet: unknown,
  authority: ModuleDatabaseAuthority,
): AuthorizedPacketState | undefined {
  if (typeof packet !== "object" || packet === null) return undefined;
  const state = authorizedPackets.get(packet);
  return state?.authority === authority ? state : undefined;
}

/** Deep-module constructor used only by the application physical binder. */
export function mintModuleDatabaseAuthority(
  sourceServerTableEntities: Readonly<Record<string, string>>,
  admittedServerTableEntities: Readonly<Record<string, string>>,
  projection: ShapeProjection,
): ModuleDatabaseAuthority {
  const authority = Object.freeze({}) as ModuleDatabaseAuthority;
  moduleAuthorities.set(
    authority,
    Object.freeze({
      sourceServerTableEntities,
      admittedServerTableEntities,
      projection,
    }),
  );
  return authority;
}

function authorityForCapabilityCall(
  version: string,
  serverTableEntities: Readonly<Record<string, string>> | undefined,
  supplied: ModuleDatabaseAuthority | undefined,
): {
  readonly authority: ModuleDatabaseAuthority;
  readonly serverTableEntities: Readonly<Record<string, string>>;
  readonly projection?: ShapeProjection;
} {
  if (serverTableEntities === undefined) {
    throw transportFault(version, "physical authority is unavailable");
  }
  if (supplied !== undefined) {
    const state = moduleAuthorities.get(supplied);
    if (
      state?.sourceServerTableEntities !== serverTableEntities ||
      state.projection === undefined
    ) {
      throw transportFault(version, "physical authority is unavailable");
    }
    return Object.freeze({
      authority: supplied,
      serverTableEntities: state.admittedServerTableEntities,
      projection: state.projection,
    });
  }
  const admittedServerTableEntities = snapshotAuthorityMap(version, serverTableEntities);
  const legacy = Object.freeze({}) as ModuleDatabaseAuthority;
  moduleAuthorities.set(
    legacy,
    Object.freeze({
      sourceServerTableEntities: serverTableEntities,
      admittedServerTableEntities,
      projection: undefined,
    }),
  );
  return Object.freeze({ authority: legacy, serverTableEntities: admittedServerTableEntities });
}

function snapshotAdapterRows(
  version: string,
  method: "all" | "execute",
  value: unknown,
): readonly unknown[] {
  const rows = snapshotTransportValue(value, new WeakSet<object>(), () => {
    throw transportFault(version, "adapter result is malformed");
  });
  if (!Array.isArray(rows)) throw transportFault(version, "adapter result is malformed");
  const containsUndefined = (candidate: unknown): boolean => {
    if (candidate === undefined) return true;
    if (Array.isArray(candidate)) return candidate.some(containsUndefined);
    return (
      typeof candidate === "object" &&
      candidate !== null &&
      Object.getPrototypeOf(candidate) === Object.prototype &&
      Object.values(candidate).some(containsUndefined)
    );
  };
  for (const row of rows) {
    if (
      method === "all"
        ? !Array.isArray(row)
        : typeof row !== "object" || row === null || Array.isArray(row)
    ) {
      throw transportFault(version, "adapter result is malformed");
    }
    if (containsUndefined(row)) throw transportFault(version, "adapter result is malformed");
  }
  return rows;
}

function isModuleDatabaseQueryPath(path: readonly string[]): boolean {
  return path.length === 2 && path[0] === "db" && path[1] === "query";
}

/** Worker-internal collection-operation boundary; never an authored capability. */
function isModuleDatabaseOperationPath(path: readonly string[]): boolean {
  return path.length === 2 && path[0] === "db" && path[1] === "operation";
}

/** Paths the trusted worker database port sends: statement packets and operation boundaries. */
export function isModuleDatabasePath(path: readonly string[]): boolean {
  return isModuleDatabaseQueryPath(path) || isModuleDatabaseOperationPath(path);
}

/** Parent-side admission of a packet carried only by the private Worker port. */
export function admitWorkerDatabasePacketArgs(
  path: readonly string[],
  args: readonly unknown[],
  trustedDatabasePacket: boolean,
): readonly unknown[] {
  if (
    trustedDatabasePacket &&
    isModuleDatabasePath(path) &&
    (args.length === 1 || (args.length === 2 && isModuleDatabaseQueryPath(path))) &&
    args.every((arg) => typeof arg === "object" && arg !== null)
  ) {
    for (const arg of args) trustedWorkerPackets.add(arg as object);
  }
  return args;
}

/** Exact own data fields of one worker boundary object, or undefined. */
function boundaryFields(
  value: unknown,
  keys: readonly string[],
): Readonly<Record<string, unknown>> | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !trustedWorkerPackets.has(value) ||
    isProxy(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return undefined;
  const own = Reflect.ownKeys(value);
  if (
    own.length !== keys.length ||
    own.some((key) => typeof key !== "string" || !keys.includes(key))
  ) {
    return undefined;
  }
  const fields: Record<string, unknown> = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) return undefined;
    fields[key] = descriptor.value;
  }
  return fields;
}

function operationOrdinal(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Build the database arm of the request-local capability port. */
export function moduleDatabaseCapabilityCall(input: {
  readonly version: string;
  readonly route: Pick<RouteEntry, "envelope">;
  readonly serverTableEntities: Readonly<Record<string, string>> | undefined;
  readonly moduleAuthority?: ModuleDatabaseAuthority;
  readonly insertPreparation?: ModuleInsertPreparation;
  readonly collectionGeneration?: string;
  readonly query?: ModuleDatabaseQueryCall;
}): ModuleCapabilityCall {
  const admittedAllocationOrdinals = new Set<number>();
  return async (path, args): Promise<unknown> => {
    if (!isModuleDatabasePath(path)) {
      throw new CapabilityDeniedError(path.join("."), null);
    }
    if (typeof args[0] !== "object" || args[0] === null || !trustedWorkerPackets.has(args[0])) {
      throw transportFault(input.version, "packet provenance is absent");
    }
    // Without a savepoint-capable owner (read snapshots, no adapter) every
    // boundary is inert and statements keep today's transaction semantics.
    const operations = input.query?.collectionOperations;
    if (isModuleDatabaseOperationPath(path)) {
      const fields =
        args.length === 1 ? boundaryFields(args[0], ["action", "operation"]) : undefined;
      const operation = operationOrdinal(fields?.operation);
      const action = MODULE_DATABASE_BOUNDARY_ACTIONS.get(fields?.action);
      if (action === undefined || operation === undefined) {
        throw transportFault(input.version, "operation boundary is malformed");
      }
      await operations?.[action](operation);
      return null;
    }
    let boundary: { readonly operation: number; readonly open: boolean } | undefined;
    if (args.length === 2) {
      const fields = boundaryFields(args[1], ["operation", "open"]);
      const operation = operationOrdinal(fields?.operation);
      if (operation === undefined || typeof fields?.open !== "boolean") {
        throw transportFault(input.version, "operation boundary is malformed");
      }
      boundary = { operation, open: fields.open };
    }
    const query = decodeModuleDatabaseQuery(input.version, args.slice(0, 1));
    if (
      query.collectionGeneration !== undefined &&
      query.collectionGeneration !== input.collectionGeneration
    ) {
      throw transportFault(input.version, "collection generation is stale");
    }
    const admittedAuthority = authorityForCapabilityCall(
      input.version,
      input.serverTableEntities,
      input.moduleAuthority,
    );
    authorizeModuleDatabaseQuery(
      query,
      input.route.envelope,
      admittedAuthority.serverTableEntities,
    );
    const operation = authorizeOperation(
      input.version,
      query,
      admittedAuthority.serverTableEntities,
      input.insertPreparation,
      admittedAllocationOrdinals,
      admittedAuthority.projection,
    );
    if (input.query === undefined) {
      throw Object.assign(
        new Error("KST_DATABASE_ADAPTER_MISSING: module database query adapter is unavailable"),
        {
          code: "KST_DATABASE_ADAPTER_MISSING" as const,
          fault: "system" as const,
        },
      );
    }
    const packet = mintAuthorizedModulePacket(
      input.version,
      query,
      admittedAuthority.authority,
      operation,
    );
    const execute = input.query;
    const rows = snapshotAdapterRows(
      input.version,
      query.method,
      await (boundary === undefined || operations === undefined
        ? execute(packet)
        : operations.statement(boundary.operation, boundary.open, async () => execute(packet))),
    );
    return { rows };
  };
}
