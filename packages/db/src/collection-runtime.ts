import { isProxy } from "node:util/types";
import type { CollectionAccess, EntityStatement } from "@karst/nf-core";
import { setCollectionDrizzle, type CollectionDrizzle } from "./collection-authoring";
import { enumSetCanonicalV1, snapshotJsonValue } from "@karst/nf-core";

import {
  defineRelations,
  getTableColumns,
  is,
  sql,
  type AnyRelations,
  type Column,
  type SQL,
  type Table,
} from "drizzle-orm";

import {
  allOf,
  changedPart,
  checkedAccessContext,
  contextCaller,
  compileOperationAccess,
  constrainWhere,
  deniedWriteField,
  EVERY_VISIBLE,
  operationAccessWhere,
  rowVerdict,
  ruleRowFields,
  type AccessContext,
  type AccessOperation,
  type AccessWhere,
  type LogicalWhere,
} from "./collection-access";
import type { CollectionDialect, CollectionRelationalQuery } from "./collection-dialect";
import {
  combineConditions,
  permitsOperator,
  scalarCondition,
  type ScalarKind,
  type ScalarOperator,
} from "./payload-operators";
import { storableDate, storableJson, storableText, UUID_RE } from "./shape/validate";

/** Immutable, gate-derived physical facts. No Drizzle table or shape owner lives here. */
export interface CollectionField {
  readonly physicalName: string;
  readonly kind: ScalarKind;
  readonly required?: boolean;
  readonly default?: unknown;
  readonly enumValues?: readonly string[];
  /**
   * A date field's stamp rule: `"create"` holds when the record was created; `{ field, value }`
   * holds when `field` reached `value` while it holds it, else null.
   */
  readonly stampWhen?: { readonly field: string; readonly value: string | boolean } | "create";
}

export interface CollectionRelation {
  readonly target: string;
  readonly sourceField: string;
  readonly targetField: string;
  readonly cardinality: "one" | "many";
}

export interface CollectionDefinition {
  readonly key: string;
  readonly entity: string;
  /** `schema.table` or an unqualified public table name. */
  readonly physicalTable: string;
  readonly idField?: string;
  readonly fields: Readonly<Record<string, CollectionField>>;
  readonly relations: Readonly<Record<string, CollectionRelation>>;
  /** The declared title field: an authored scalar field, display metadata only. */
  readonly title?: string;
  /** The declared access rule; `collection-access.ts` compiles it into each operation. */
  readonly access?: CollectionAccess;
}

export interface CollectionSchema {
  /** Accepted projection/roster identity; the host compares it before dispatch. */
  readonly generation: string;
  readonly collections: Readonly<Record<string, CollectionDefinition>>;
}

export type CollectionMethod =
  | "find"
  | "findById"
  | "findOne"
  | "count"
  | "aggregate"
  | "distinct"
  | "create"
  | "createMany"
  | "update"
  | "remove"
  | "updateMany"
  | "removeMany";
export interface CollectionReach {
  readonly reads: readonly string[];
  readonly writes: readonly string[];
}

/** Captured values are deeply owned; no authored object is consulted again. */
export interface CapturedCollectionOperation {
  readonly method: CollectionMethod;
  readonly generation: string;
  readonly collection: string;
  readonly options: Readonly<Record<string, unknown>>;
  readonly reach: CollectionReach;
}

/** One Drizzle-built read; the port returns positional rows in select-list order. */
export interface CollectionStatement {
  readonly sql: string;
  readonly params: readonly unknown[];
  readonly method: "all";
  readonly reach: CollectionReach;
  readonly operation: { readonly kind: "select"; readonly metadataKind: "select" };
  readonly generation: string;
}

/**
 * The row a write's own statement returned, keyed by field: the id and the fields its `returning`
 * named. A caller shapes its result by `select`, never by what came back.
 */
export type CollectionWrittenRow = Readonly<Record<string, unknown>>;

/** The host binds each statement to its authorized packet and owning transaction. */
export interface CollectionOperationPort {
  /** The complete operation and its return selection share one transaction. */
  transaction<T>(run: (port: CollectionOperationPort) => Promise<T>): Promise<T>;
  /** Authored `transaction`: operations `callback` runs save together or not at all. */
  group?<T>(callback: () => Promise<T>): Promise<T>;
  /** Logical create checks used to report every invalid row before bulk dispatch. */
  validateCreate?: ValidateCreateRow;
  query(statement: CollectionStatement): Promise<readonly unknown[]>;
  /**
   * Reuses the existing host allocation/default/validation/write stage. `returning` on every write
   * names the fields its statement returns beside the id; an empty list returns only the id.
   */
  insert(
    collection: CollectionDefinition,
    data: Readonly<Record<string, unknown>>,
    operation: CapturedCollectionOperation,
    returning: readonly string[],
  ): Promise<CollectionWrittenRow>;
  /** One written row per input row, in input order. */
  insertMany(
    collection: CollectionDefinition,
    data: readonly Readonly<Record<string, unknown>>[],
    operation: CapturedCollectionOperation,
    returning: readonly string[],
  ): Promise<readonly CollectionWrittenRow[]>;
  /**
   * `guard` is a logical `where`; the write and the guard are one statement. Undefined means no row
   * was written: absent, or the guard refused it.
   */
  update(
    collection: CollectionDefinition,
    id: string,
    data: Readonly<Record<string, unknown>>,
    operation: CapturedCollectionOperation,
    returning: readonly string[],
    guard?: Readonly<Record<string, unknown>>,
    increments?: Readonly<Record<string, number>>,
  ): Promise<CollectionWrittenRow | undefined>;
  /** As `update`: one statement under `guard`, returning the row as it was deleted. */
  remove(
    collection: CollectionDefinition,
    id: string,
    operation: CapturedCollectionOperation,
    returning: readonly string[],
    guard?: Readonly<Record<string, unknown>>,
  ): Promise<CollectionWrittenRow | undefined>;
  /**
   * On a port that saves its writes at the end: this invocation's unsaved row `id`, keyed by field;
   * null once removed, undefined when the invocation has not written it. `findById` reads it first.
   */
  pendingRow?(
    collection: CollectionDefinition,
    id: string,
  ): Promise<Readonly<Record<string, unknown>> | null | undefined>;
  /**
   * On a port that saves at the end: when the writes are saved, `count` rows of `collection` must
   * match `condition` (a rule over the written ids that their values alone cannot decide), or the
   * save fails with `refusal()`.
   */
  checkAtSave?(
    collection: CollectionDefinition,
    condition: SQL,
    count: number,
    refusal: () => Error,
  ): Promise<void>;
  /**
   * On a port that saves at the end: the saved row `id`, which this invocation updated, must still
   * match `condition` when the writes are saved, or the save refuses KST_WRITE_TARGET_STALE as for
   * that update's guard.
   */
  holdAtSave?(collection: CollectionDefinition, id: string, condition: SQL): Promise<void>;
}

const NARROW_RELATIONSHIP_OPTIONS = "narrow-relationship-options";

export class CollectionOperationError extends Error {
  readonly fault = "user" as const;
  readonly repair: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
  /** `message` defaults to `<code>: <reason>`. */
  constructor(
    readonly code: string,
    reason: string,
    params: Readonly<Record<string, unknown>>,
    repairId = "correct-collection-operation",
    message = `${code}: ${reason}`,
  ) {
    super(message);
    this.name = "CollectionOperationError";
    // Exported Solid server functions retain these secret-free codes and typed repairs.
    Object.defineProperty(this, Symbol.for("solid.SafeError"), { value: true });
    this.repair = {
      id: repairId,
      params:
        repairId === "refresh-row-and-retry" || repairId === NARROW_RELATIONSHIP_OPTIONS
          ? params
          : { reason, ...params },
    };
  }
}

const MEASURE_FIELD_KINDS: ReadonlyMap<string, readonly ScalarKind[]> = new Map([
  ["sum", ["number"]],
  ["average", ["number"]],
  ["min", ["number", "date"]],
  ["max", ["number", "date"]],
]);

export const INVALID_COLLECTION_OPERATION = "KST_COLLECTION_OPERATION_INVALID";
export const COLLECTION_RECORD_NOT_FOUND = "KST_WRITE_TARGET_STALE";
const ROW_FAILS_RULE = "KST_ACCESS_RULE_DENIED";
const FIELD_WRITE_DENIED = "KST_FIELD_ACCESS_DENIED";
const OWNER_FIELD_REFUSED = "KST_OWNER_FIELD_DENIED";

const capturedOperations = new WeakMap<object, Readonly<Record<string, unknown>>>();

function ownedOptions(operation: CapturedCollectionOperation): Readonly<Record<string, unknown>> {
  const options = capturedOperations.get(operation);
  if (!options) invalid("unowned-operation", "operation");
  return options;
}

function invalid(reason: string, path: string): never {
  const category =
    reason === "unknown-collection" || reason === "unknown-field" || reason === "stale-generation"
      ? reason
      : reason.includes("filter") || reason === "invalid-operator"
        ? "invalid-filter"
        : reason.includes("selection")
          ? "invalid-select"
          : reason.includes("sort")
            ? "invalid-sort"
            : reason.includes("limit") || reason.includes("offset")
              ? "invalid-pagination"
              : reason.includes("value") || reason.includes("date") || reason.includes("enum")
                ? "invalid-value"
                : "invalid-option";
  throw new CollectionOperationError(INVALID_COLLECTION_OPERATION, category, { path });
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return invalid("invalid-object", path);
  }
  return value as Record<string, unknown>;
}

/** A selected relation's true shorthand loads the same stored fields as {}. */
function relationSelection(value: unknown, path: string): Record<string, unknown> {
  return value === true ? {} : record(value, path);
}

/** Only generated optional create fields and known update fields omit undefined. */
function capture(
  value: unknown,
  path: string,
  ancestors = new WeakSet<object>(),
  depth = 0,
  dataOmission?: { collection: CollectionDefinition; create: boolean },
): unknown {
  if (depth > 64 || value === undefined || typeof value === "function" || typeof value === "symbol")
    return invalid("invalid-value", path);
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  )
    return value;
  if (typeof value === "number")
    return Number.isFinite(value) ? value : invalid("invalid-value", path);
  if (typeof value !== "object" || isProxy(value) || ancestors.has(value))
    return invalid("invalid-value", path);
  const prototype = Object.getPrototypeOf(value);
  if (prototype === Date.prototype) {
    const epoch = Date.prototype.getTime.call(value);
    return Number.isFinite(epoch) ? new Date(epoch) : invalid("invalid-date", path);
  }
  if (prototype === Uint8Array.prototype) return new Uint8Array(value as Uint8Array);
  if (prototype === ArrayBuffer.prototype) return ArrayBuffer.prototype.slice.call(value, 0);
  // A null-prototype object is plain data too: decoded server-function arguments are built that
  // way (`decodeTransportTuple`). The capture copies it into an ordinary object.
  if (prototype !== Object.prototype && prototype !== null && prototype !== Array.prototype) {
    return invalid("invalid-value", path);
  }
  ancestors.add(value);
  try {
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (Array.isArray(value)) {
      const result: unknown[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const key = String(index);
        const member = descriptors[key];
        if (!member || !Object.hasOwn(member, "value"))
          return invalid("invalid-value", `${path}.${key}`);
        result.push(capture(member.value, `${path}.${key}`, ancestors, depth + 1, dataOmission));
      }
      if (
        Reflect.ownKeys(descriptors).some(
          (key) =>
            key !== "length" &&
            (!/^(0|[1-9]\d*)$/u.test(String(key)) || Number(key) >= value.length),
        )
      )
        return invalid("invalid-value", path);
      return Object.freeze(result);
    }
    const result: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(descriptors)) {
      if (!member.enumerable || !Object.hasOwn(member, "value"))
        return invalid("invalid-value", `${path}.${key}`);
      if (member.value === undefined && path === "options.data" && dataOmission !== undefined) {
        const { collection, create } = dataOmission;
        if (key !== (collection.idField ?? "id") && Object.hasOwn(collection.fields, key)) {
          const field = collection.fields[key]!;
          if (!create || field.required !== true || Object.hasOwn(field, "default")) continue;
        }
      }
      Object.defineProperty(result, key, {
        value: capture(member.value, `${path}.${key}`, ancestors, depth + 1, dataOmission),
        enumerable: true,
      });
    }
    if (Object.getOwnPropertySymbols(value).length > 0) return invalid("invalid-value", path);
    return Object.freeze(result);
  } finally {
    ancestors.delete(value);
  }
}

function definition(schema: CollectionSchema, key: string): CollectionDefinition {
  const result = Object.hasOwn(schema.collections, key) ? schema.collections[key] : undefined;
  if (!result || result.key !== key) return invalid("unknown-collection", "collection");
  return result;
}

function relationOf(
  collection: CollectionDefinition,
  name: string,
): CollectionRelation | undefined {
  return Object.hasOwn(collection.relations, name) ? collection.relations[name] : undefined;
}

function assertKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
): void {
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) invalid("unknown-option", `${path}.${key}`);
}

/** A diagnostic message's byte bound, which every message built here keeps within. */
const MESSAGE_MAX_BYTES = 512;
const utf8 = new TextEncoder();

/** The first `count` code points of `text`, so no surrogate pair is split. */
function headPoints(text: string, count: number): string {
  return Array.from(text).slice(0, count).join("");
}

/**
 * `text` cut on a code point to `bytes` UTF-8 bytes, ending in `...` when cut; empty when not even
 * the `...` fits.
 */
function headBytes(text: string, bytes: number): string {
  if (utf8.encode(text).byteLength <= bytes) return text;
  if (bytes < 3) return "";
  const points = Array.from(text);
  let used = 3;
  let count = 0;
  for (const point of points) {
    const size = utf8.encode(point).byteLength;
    if (used + size > bytes) break;
    used += size;
    count++;
  }
  return `${points.slice(0, count).join("")}...`;
}

/** `names` joined with commas, the first ones only once the list passes 240 bytes. */
function listedNames(names: readonly string[]): string {
  const listed: string[] = [];
  for (const name of names) {
    if (utf8.encode([...listed, name].join(", ")).byteLength > 240) break;
    listed.push(name);
  }
  const rest = names.length - listed.length;
  return `${listed.join(", ")}${rest === 0 ? "" : `, and ${rest} more`}`;
}

/**
 * KST_COLLECTION_OPERATION_INVALID `unknown-field` for `name` at `path`: the message names it and
 * lists the collection's fields, and its relationships when `relations` says the place takes them.
 * The message's path drops the internal `options.` prefix; `repair.params.path` keeps it.
 */
function unknownField(
  collection: CollectionDefinition,
  name: string,
  path: string,
  relations = false,
): never {
  const related = relations ? Object.keys(collection.relations) : [];
  const at = path.startsWith("options.") ? path.slice("options.".length) : path;
  const message = headBytes(
    `"${headPoints(name, 64)}" is not a field of ${collection.key} (at ${headPoints(at, 96)}). ` +
      `Its fields: ${listedNames(Object.keys(collection.fields))}.` +
      (related.length === 0 ? "" : ` Its relationships: ${listedNames(related)}.`) +
      " Use one of these.",
    MESSAGE_MAX_BYTES,
  );
  throw new CollectionOperationError(
    INVALID_COLLECTION_OPERATION,
    "unknown-field",
    { path },
    undefined,
    message,
  );
}

function fieldOf(collection: CollectionDefinition, name: string, path: string): CollectionField {
  const field = Object.hasOwn(collection.fields, name) ? collection.fields[name] : undefined;
  if (!field) return unknownField(collection, name, path);
  return field;
}

/**
 * A multiple enum (`enum-set`) holds several values, so a `where` filters it only with `includes`,
 * `includes_any` and `exists`, and it cannot sort or group. `reason` is the refusal's category; the
 * message names the field and the forms it takes.
 */
function enumSetRefusal(
  collection: CollectionDefinition,
  name: string,
  path: string,
  reason: "invalid-filter" | "invalid-sort" | "invalid-option",
): never {
  const at = path.startsWith("options.") ? path.slice("options.".length) : path;
  const value = JSON.stringify(headPoints(collection.fields[name]?.enumValues?.[0] ?? "", 64));
  const field = headPoints(name, 64);
  const form = `{ ${field}: { includes: ${value} } }`;
  const message = headBytes(
    `"${field}" of ${headPoints(collection.key, 64)} is a multiple enum, holding several values (at ${headPoints(at, 96)}). ` +
      (reason === "invalid-filter"
        ? `Filter it with includes (one value), includes_any (a list of values) or exists (true or false): ${form}.`
        : `It cannot sort or group; count the records holding each value with where: ${form}.`),
    MESSAGE_MAX_BYTES,
  );
  throw new CollectionOperationError(
    INVALID_COLLECTION_OPERATION,
    reason,
    { path },
    undefined,
    message,
  );
}

function checkValue(field: CollectionField, value: unknown, path: string): void {
  if (value === null) return;
  if (field.kind === "text" || field.kind === "uuid" || field.kind === "reference") {
    if (typeof value !== "string" || !storableText(value)) invalid("invalid-field-value", path);
  } else if (field.kind === "enum" || field.kind === "enum-set") {
    if (typeof value !== "string" || !field.enumValues?.includes(value))
      invalid("invalid-enum-value", path);
  } else if (field.kind === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) invalid("invalid-field-value", path);
  } else if (field.kind === "boolean") {
    if (typeof value !== "boolean") invalid("invalid-field-value", path);
  } else if (field.kind === "date") {
    if (
      !(value instanceof Date) ||
      !Number.isFinite(value.getTime()) ||
      !storableDate(value.getTime())
    )
      invalid("invalid-field-value", path);
  } else if (field.kind === "json") {
    const snapshot = snapshotJsonValue(value);
    if (!snapshot.ok || !storableJson(snapshot.value)) invalid("invalid-field-value", path);
  } else invalid("invalid-field-value", path);
}

/**
 * `copy` with `key` set to `value`, or still undefined while `value` is `source`'s own member.
 * Captured options are frozen, so a rewrite copies `source` once, at its first changed member.
 */
function rewrite<T extends Record<string, unknown> | readonly unknown[]>(
  source: T,
  copy: T | undefined,
  key: string | number,
  value: unknown,
): T | undefined {
  const members = source as Record<string | number, unknown>;
  if (copy === undefined && value === members[key]) return undefined;
  const next = copy ?? ((Array.isArray(source) ? source.slice() : { ...members }) as T);
  (next as Record<string | number, unknown>)[key] = value;
  return next;
}

/**
 * Refuses an invalid where and returns it with each bare field value as `{ equals: value }`: the
 * same object when there is none, so an operator-form where costs no copy. `compiled` is a guard
 * the compile built: only there may `every` carry its internal member.
 */
function validateWhere(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  where: unknown,
  path: string,
  depth = 0,
  compiled = false,
): Readonly<Record<string, unknown>> {
  if (depth > 32) invalid("filter-too-deep", path);
  const clauses = record(where, path);
  let copy: Record<string, unknown> | undefined;
  for (const [key, raw] of Object.entries(clauses)) {
    if (key === "and" || key === "or") {
      if (!Array.isArray(raw)) invalid("invalid-boolean-filter", `${path}.${key}`);
      let parts: readonly unknown[] | undefined;
      raw.forEach((part, index) => {
        const at = `${path}.${key}.${index}`;
        const checked = validateWhere(schema, collection, part, at, depth + 1, compiled);
        parts = rewrite(raw, parts, index, checked);
      });
      if (parts !== undefined) copy = rewrite(clauses, copy, key, Object.freeze(parts));
      continue;
    }
    const relation = relationOf(collection, key);
    if (relation) {
      const target = definition(schema, relation.target);
      if (relation.cardinality === "one") {
        const checked = validateWhere(schema, target, raw, `${path}.${key}`, depth + 1, compiled);
        copy = rewrite(clauses, copy, key, checked);
      } else {
        const predicates = record(raw, `${path}.${key}`);
        if (Object.keys(predicates).length === 0)
          invalid("invalid-relation-filter", `${path}.${key}`);
        let quantified: Record<string, unknown> | undefined;
        for (const [op, child] of Object.entries(predicates)) {
          const internal = compiled && op === EVERY_VISIBLE && Object.hasOwn(predicates, "every");
          if (op !== "some" && op !== "none" && op !== "every" && !internal)
            invalid("invalid-relation-filter", `${path}.${key}.${op}`);
          const at = `${path}.${key}.${op}`;
          const checked = validateWhere(schema, target, child, at, depth + 1, compiled);
          quantified = rewrite(predicates, quantified, op, checked);
        }
        if (quantified !== undefined) copy = rewrite(clauses, copy, key, Object.freeze(quantified));
      }
      continue;
    }
    // A where key is a field or, handled above, a relation: an unknown one lists both.
    const field = Object.hasOwn(collection.fields, key)
      ? collection.fields[key]!
      : unknownField(collection, key, `${path}.${key}`, true);
    if (
      field.kind === "enum-set" &&
      (raw === null ||
        typeof raw !== "object" ||
        Array.isArray(raw) ||
        raw instanceof Date ||
        Object.keys(raw).some((operator) => !permitsOperator("enum-set", operator)))
    )
      enumSetRefusal(collection, key, `${path}.${key}`, "invalid-filter");
    if (field.kind === "enum-set") {
      // `includes` takes one listed value and `includes_any` a non-empty list of them.
      const listed = (value: unknown) =>
        typeof value === "string" && field.enumValues?.includes(value) === true;
      for (const [operator, value] of Object.entries(raw as Readonly<Record<string, unknown>>)) {
        const at = `${path}.${key}.${operator}`;
        if (operator === "includes" && !listed(value))
          enumSetRefusal(collection, key, at, "invalid-filter");
        if (operator !== "includes_any") continue;
        if (!Array.isArray(value) || value.length === 0)
          enumSetRefusal(collection, key, at, "invalid-filter");
        const index = value.findIndex((item) => !listed(item));
        if (index >= 0) enumSetRefusal(collection, key, `${at}.${index}`, "invalid-filter");
      }
    }
    // A bare value is `equals`. A json field's object is data, so json and blob fields take
    // operators only. A compiled guard is compile output, always in operator form, and its callers
    // render the guard they passed, so a bare value there refuses.
    if (
      !compiled &&
      (raw === null || typeof raw !== "object" || raw instanceof Date) &&
      field.kind !== "json" &&
      field.kind !== "blob"
    ) {
      checkValue(field, raw, `${path}.${key}`);
      copy = rewrite(clauses, copy, key, Object.freeze({ equals: raw }));
      continue;
    }
    let operators = record(raw, `${path}.${key}`);
    if (Object.keys(operators).length === 0) invalid("empty-field-filter", `${path}.${key}`);
    if (
      field.kind === "date" &&
      (Object.hasOwn(operators, "days") || Object.hasOwn(operators, "months")) &&
      !compiled
    ) {
      operators = dateWindow(operators, `${path}.${key}`);
      copy = rewrite(clauses, copy, key, operators);
    }
    for (const [operator, value] of Object.entries(operators)) {
      const location = `${path}.${key}.${operator}`;
      if (!permitsOperator(field.kind, operator)) invalid("invalid-operator", location);
      if (operator === "exists") {
        if (typeof value !== "boolean") invalid("invalid-field-value", location);
      } else if (operator === "includes" || operator === "includes_any") {
        // Checked with the enum-set refusal above.
      } else if (operator === "in" || operator === "not_in") {
        if (!Array.isArray(value)) invalid("invalid-field-value", location);
        value.forEach((item, index) => checkValue(field, item, `${location}.${index}`));
      } else {
        if (value === null && operator !== "equals" && operator !== "not_equals")
          invalid("invalid-field-value", location);
        checkValue(field, value, location);
      }
    }
  }
  return copy === undefined ? clauses : Object.freeze(copy);
}

/** Whole days and months a window bound may reach from today, as a filter preset's (about 100 years). */
const WINDOW_LIMIT = { days: 36_500, months: 1_200 } as const;

/**
 * A date filter's `days: { from?, to? }` or `months: { from?, to? }` as Date bounds, counted from
 * the UTC date when the operation is captured, both ends inclusive: whole days from today, so
 * `{ from: -6 }` is the last seven days with today and `{ to: -1 }` is before today, or whole
 * calendar months from this one, so `{ from: -1, to: -1 }` is last month. `from` is
 * `greater_than_equal` the first day's UTC midnight and `to` is `less_than` the one after the last
 * day. Each bound is an integer within the unit's limit, at least one is given, `from <= to`, and
 * the filter names neither the other unit nor those operators itself.
 */
function dateWindow(
  operators: Readonly<Record<string, unknown>>,
  path: string,
): Readonly<Record<string, unknown>> {
  const unit = Object.hasOwn(operators, "days") ? "days" : "months";
  const { [unit]: given, ...others } = operators;
  const at = `${path}.${unit}`;
  const window = record(given, at);
  const bound = (value: unknown): value is number | undefined =>
    value === undefined ||
    (typeof value === "number" && Number.isInteger(value) && Math.abs(value) <= WINDOW_LIMIT[unit]);
  const { from, to, ...extra } = window;
  if (
    Object.keys(extra).length > 0 ||
    (from === undefined && to === undefined) ||
    !bound(from) ||
    !bound(to) ||
    (from !== undefined && to !== undefined && from > to) ||
    Object.hasOwn(others, "days") ||
    Object.hasOwn(others, "months") ||
    Object.hasOwn(others, "greater_than_equal") ||
    Object.hasOwn(others, "less_than")
  )
    invalid("invalid-filter", at);
  const now = new Date();
  // Date.UTC carries a day or month past its range into the next month or year.
  const start = (offset: number) =>
    new Date(
      unit === "days"
        ? Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset)
        : Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1),
    );
  return Object.freeze({
    ...others,
    ...(from === undefined ? {} : { greater_than_equal: start(from) }),
    ...(to === undefined ? {} : { less_than: start(to + 1) }),
  });
}

function validateSort(collection: CollectionDefinition, value: unknown, path: string): void {
  if (!Array.isArray(value)) invalid("invalid-sort", path);
  for (const [index, part] of value.entries()) {
    const item = record(part, `${path}.${index}`);
    const entries = Object.entries(item);
    if (entries.length !== 1) invalid("invalid-sort", `${path}.${index}`);
    const [name, direction] = entries[0]!;
    const { kind } = fieldOf(collection, name, `${path}.${index}.${name}`);
    if (kind === "enum-set")
      enumSetRefusal(collection, name, `${path}.${index}.${name}`, "invalid-sort");
    // Each engine orders these by its own storage: jsonb's rules or a canonical text.
    if (kind === "json" || kind === "blob") invalid("invalid-sort", `${path}.${index}.${name}`);
    if (direction !== "asc" && direction !== "desc")
      invalid("invalid-sort", `${path}.${index}.${name}`);
  }
}

function validatePagination(options: Record<string, unknown>, path: string): void {
  if (
    Object.hasOwn(options, "limit") &&
    options.limit !== null &&
    (!Number.isSafeInteger(options.limit) || (options.limit as number) < 0)
  )
    invalid("invalid-limit", `${path}.limit`);
  if (
    Object.hasOwn(options, "offset") &&
    (!Number.isSafeInteger(options.offset) || (options.offset as number) < 0)
  )
    invalid("invalid-offset", `${path}.offset`);
}

function validateSelect(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  raw: unknown,
  path: string,
  depth = 0,
): Readonly<Record<string, unknown>> {
  if (depth > 32) invalid("selection-too-deep", path);
  const select = record(raw, path);
  let copy: Record<string, unknown> | undefined;
  for (const [key, selected] of Object.entries(select)) {
    if (Object.hasOwn(collection.fields, key)) {
      if (selected !== true) invalid("invalid-selection", `${path}.${key}`);
      continue;
    }
    const relation = relationOf(collection, key);
    if (!relation) return unknownField(collection, key, `${path}.${key}`, true);
    const nested = relationSelection(selected, `${path}.${key}`);
    const target = definition(schema, relation.target);
    assertKeys(
      nested,
      relation.cardinality === "many"
        ? ["select", "where", "sort", "limit", "offset"]
        : ["select", "where"],
      `${path}.${key}`,
    );
    let options: Record<string, unknown> | undefined;
    if (Object.hasOwn(nested, "select")) {
      const at = `${path}.${key}.select`;
      options = rewrite(
        nested,
        options,
        "select",
        validateSelect(schema, target, nested.select, at, depth + 1),
      );
    }
    if (Object.hasOwn(nested, "where")) {
      const at = `${path}.${key}.where`;
      options = rewrite(nested, options, "where", validateWhere(schema, target, nested.where, at));
    }
    if (Object.hasOwn(nested, "sort")) validateSort(target, nested.sort, `${path}.${key}.sort`);
    if (relation.cardinality === "many") validatePagination(nested, `${path}.${key}`);
    if (options !== undefined) copy = rewrite(select, copy, key, Object.freeze(options));
  }
  return copy === undefined ? select : Object.freeze(copy);
}

/**
 * A number field holds only numbers, so an object there can only be `{ $inc: n }`. A `json` field's
 * object stays data. Any other field naming `$inc` refuses, as `create` does for every increment.
 */
function validateIncrement(
  field: CollectionField,
  value: unknown,
  path: string,
  mayIncrement: boolean,
): void {
  if (field.kind === "json" || typeof value !== "object" || value === null) return;
  const plain = Object.getPrototypeOf(value) === Object.prototype;
  if (field.kind !== "number") {
    if (plain && Object.hasOwn(value, "$inc")) invalid("invalid-increment-value", path);
    return;
  }
  const keys = plain ? Object.keys(value) : [];
  if (
    !mayIncrement ||
    keys.length !== 1 ||
    keys[0] !== "$inc" ||
    !Number.isFinite((value as { $inc: unknown }).$inc)
  )
    invalid("invalid-increment-value", path);
}

/** Refuse a `data` key that is no field; a to-one relation's name also names the stored key its value goes under. */
function unknownDataKey(collection: CollectionDefinition, key: string, path: string): never {
  const relation = relationOf(collection, key);
  if (
    relation?.cardinality === "one" &&
    collection.fields[relation.sourceField]?.kind === "reference"
  )
    throw new CollectionOperationError(
      INVALID_COLLECTION_OPERATION,
      "unknown-field",
      { path, storedKey: relation.sourceField },
      undefined,
      `"${key}" is a relationship of ${collection.key}, not a field: send the related row's id as "${relation.sourceField}".`,
    );
  return unknownField(collection, key, path);
}

/**
 * KST_BULK_CREATE_ROWS_INVALID's message: how many of `total` rows are invalid, the first one's
 * index and message, and that every row is sent again.
 */
function createRowsMessage(
  collection: CollectionDefinition,
  total: number,
  errors: readonly { readonly index: number; readonly diagnostic: CreateRowDiagnostic }[],
): string {
  const [first] = errors;
  const more = errors.length - 1;
  const head = `${errors.length} of ${total} ${total === 1 ? "row" : "rows"} for ${collection.key} ${errors.length === 1 ? "is" : "are"} invalid, so no row was written. data[${first!.index}]: `;
  const tail =
    (more === 0 ? "" : ` ${more} more ${more === 1 ? "row is" : "rows are"} invalid too.`) +
    (total === 1
      ? " Correct it and send it again."
      : ` Correct every invalid row and send all ${total} rows again in one call.`);
  const room = Math.max(0, MESSAGE_MAX_BYTES - utf8.encode(head + tail).byteLength);
  const said = first!.diagnostic.message.trimEnd();
  const problem = said.endsWith(".") ? said : `${said}.`;
  return `${head}${headBytes(problem, room)}${tail}`;
}

/**
 * A multiple enum's written set in the form `validate` stores: each value once, in `values` order,
 * and null for none. The host validates an update's values again and refuses any it would change,
 * so the operation sends this form. A value that is not such a set stays for `validate` to refuse.
 */
function canonicalSet(field: CollectionField, value: unknown): unknown {
  const values = field.enumValues ?? [];
  if (
    !Array.isArray(value) ||
    !value.every((member) => typeof member === "string" && values.includes(member))
  )
    return value;
  const set = enumSetCanonicalV1(value as readonly string[], values);
  return set.length === 0 ? null : Object.freeze(set);
}

/** Refuses invalid `data` and returns it with each multiple enum's set in canonical form. */
function validateData(
  collection: CollectionDefinition,
  raw: unknown,
  path: string,
  mayIncrement: boolean,
): Readonly<Record<string, unknown>> {
  const data = record(raw, path);
  let copy: Record<string, unknown> | undefined;
  for (const [key, value] of Object.entries(data)) {
    const field = Object.hasOwn(collection.fields, key)
      ? collection.fields[key]!
      : unknownDataKey(collection, key, `${path}.${key}`);
    if (key === (collection.idField ?? "id")) invalid("identity-not-writable", `${path}.${key}`);
    // Host owns requiredness, defaults, system fields, FK checks and write validation.
    if (value === undefined || typeof value === "function")
      invalid("invalid-field-value", `${path}.${key}`);
    validateIncrement(field, value, `${path}.${key}`, mayIncrement);
    if (field.kind === "enum-set") copy = rewrite(data, copy, key, canonicalSet(field, value));
  }
  return copy === undefined ? data : Object.freeze(copy);
}

/**
 * The to-one relation of `source` stored in `on` that targets `listed`, through which a rollup's
 * records link to a listed row. Only a stored relationship key qualifies.
 */
function rollupLink(
  source: CollectionDefinition,
  on: unknown,
  listed: CollectionDefinition,
): CollectionRelation | undefined {
  if (typeof on !== "string" || source.fields[on]?.kind !== "reference") return undefined;
  return Object.values(source.relations).find(
    (relation) =>
      relation.cardinality === "one" &&
      relation.sourceField === on &&
      relation.target === listed.key,
  );
}

/**
 * A rollup's pick: `latest` or `earliest` names one field of `source` that is no json or blob field,
 * and `by` a number or date field of `source` that orders the linked records.
 */
function validatePick(
  source: CollectionDefinition,
  measure: Readonly<Record<string, unknown>>,
  path: string,
): void {
  const { by, ...picked } = measure;
  const entries = Object.entries(picked);
  if (entries.length !== 1) invalid("invalid-measure", path);
  const [operation, field] = entries[0]!;
  const location = `${path}.${operation}`;
  if (typeof field !== "string") return invalid("invalid-measure", location);
  const { kind } = fieldOf(source, field, location);
  if (kind === "json" || kind === "blob") invalid("invalid-measure", location);
  if (typeof by !== "string") return invalid("invalid-measure", `${path}.by`);
  if (!MEASURE_FIELD_KINDS.get("max")!.includes(fieldOf(source, by, `${path}.by`).kind))
    invalid("invalid-measure", `${path}.by`);
}

/**
 * `rollups` names measures over the records of `from` whose stored relationship `on` points at each
 * row: one measure as in `aggregate`, `{ count: "all" }`, or a pick (`latest` or `earliest` of one
 * field, ordered `by` a number or date field: that field of one linked record), and an optional `where` over `from`'s
 * stored fields only (a relation path is not taken). A name is no field or relation of the
 * collection and not `__proto__`, so it never shadows a row member where a view merges `_rollups`
 * into the row.
 */
function validateRollups(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  raw: unknown,
  path: string,
): Readonly<Record<string, unknown>> {
  const rollups = record(raw, path);
  let copy: Record<string, unknown> | undefined;
  for (const [name, value] of Object.entries(rollups)) {
    const at = `${path}.${name}`;
    if (
      name === "__proto__" ||
      Object.hasOwn(collection.fields, name) ||
      relationOf(collection, name) !== undefined
    )
      invalid("invalid-rollups", at);
    const rollup = record(value, at);
    const { from, on, where, ...measure } = rollup;
    const source =
      typeof from === "string" && Object.hasOwn(schema.collections, from)
        ? schema.collections[from]
        : undefined;
    if (source === undefined || source.key !== from)
      return invalid("invalid-rollups", `${at}.from`);
    if (rollupLink(source, on, collection) === undefined) invalid("invalid-rollups", `${at}.on`);
    if (Object.hasOwn(measure, "latest") || Object.hasOwn(measure, "earliest"))
      validatePick(source, measure, at);
    else
      validateMeasure(source, measure.count === "all" ? { ...measure, count: true } : measure, at);
    if (where === undefined) continue;
    const checked = validateWhere(schema, { ...source, relations: {} }, where, `${at}.where`);
    if (checked !== where)
      copy = rewrite(rollups, copy, name, Object.freeze({ ...rollup, where: checked }));
  }
  return copy === undefined ? rollups : Object.freeze(copy);
}

/** `groupBy` and `distinct` take scalar, single enum, date and stored relationship fields. */
function validateGroupField(collection: CollectionDefinition, name: unknown, path: string): void {
  if (typeof name !== "string") invalid("invalid-group-field", path);
  const { kind } = fieldOf(collection, name as string, path);
  if (kind === "enum-set") enumSetRefusal(collection, name as string, path, "invalid-option");
  if (kind === "json" || kind === "blob") invalid("invalid-group-field", path);
}

/** A measure is a count, or one operation on one field. */
function validateMeasure(collection: CollectionDefinition, raw: unknown, path: string): void {
  const entries = Object.entries(record(raw, path));
  if (entries.length !== 1) invalid("invalid-measure", path);
  const [operation, field] = entries[0]!;
  const location = `${path}.${operation}`;
  if (operation === "count") {
    if (field !== true) invalid("invalid-measure", location);
    return;
  }
  if (!MEASURE_FIELD_KINDS.has(operation) || typeof field !== "string")
    return invalid("invalid-measure", location);
  if (!MEASURE_FIELD_KINDS.get(operation)!.includes(fieldOf(collection, field, location).kind))
    invalid("invalid-measure", location);
}

function validateAggregate(
  collection: CollectionDefinition,
  options: Record<string, unknown>,
): void {
  const groupBy = options.groupBy === undefined ? [] : options.groupBy;
  if (!Array.isArray(groupBy)) return invalid("invalid-group-field", "options.groupBy");
  groupBy.forEach((name: unknown, index) => {
    validateGroupField(collection, name, `options.groupBy.${index}`);
    if (groupBy.indexOf(name) !== index) invalid("invalid-group-field", `options.groupBy.${index}`);
  });
  if (!Object.hasOwn(options, "measures")) invalid("missing-measures", "options.measures");
  const measures = record(options.measures, "options.measures");
  const names = Object.keys(measures);
  if (names.length === 0) invalid("missing-measures", "options.measures");
  for (const name of names) {
    const path = `options.measures.${name}`;
    // Drizzle assigns each row member by name, so a `__proto__` measure would vanish from the row.
    if (name === "__proto__" || groupBy.includes(name)) invalid("invalid-measure-name", path);
    validateMeasure(collection, measures[name], path);
  }
  if (groupBy.length === 0) {
    if (Object.hasOwn(options, "sort")) invalid("sort-without-groups", "options.sort");
    if (Object.hasOwn(options, "limit")) invalid("limit-without-groups", "options.limit");
  }
  if (Object.hasOwn(options, "sort")) validateGroupSort(options.sort, groupBy, measures);
  validatePagination(options, "options");
}

/** Sorting names a group field or a measure, where `validateSort` knows only collection fields. */
function validateGroupSort(
  value: unknown,
  groupBy: readonly unknown[],
  measures: Record<string, unknown>,
): void {
  if (!Array.isArray(value)) invalid("invalid-sort", "options.sort");
  for (const [index, part] of (value as readonly unknown[]).entries()) {
    const entries = Object.entries(record(part, `options.sort.${index}`));
    if (entries.length !== 1) invalid("invalid-sort", `options.sort.${index}`);
    const [name, direction] = entries[0]!;
    if (
      (!groupBy.includes(name) && !Object.hasOwn(measures, name)) ||
      (direction !== "asc" && direction !== "desc")
    )
      invalid("invalid-sort", `options.sort.${index}.${name}`);
  }
}

function validateDistinct(
  collection: CollectionDefinition,
  options: Record<string, unknown>,
): void {
  if (!Object.hasOwn(options, "field")) invalid("missing-field", "options.field");
  validateGroupField(collection, options.field, "options.field");
  if (Object.hasOwn(options, "sort") && options.sort !== "asc" && options.sort !== "desc")
    invalid("invalid-sort", "options.sort");
  validatePagination(options, "options");
}

function collectReach(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  where: unknown,
  select: unknown,
  reads: Set<string>,
  depth = 0,
): void {
  if (depth > 32) invalid("operation-too-deep", "select");
  reads.add(collection.entity);
  if (where && typeof where === "object") {
    for (const [key, value] of Object.entries(where)) {
      if (key === "and" || key === "or")
        (value as readonly unknown[]).forEach((part) =>
          collectReach(schema, collection, part, undefined, reads, depth + 1),
        );
      else if (relationOf(collection, key)) {
        const relation = relationOf(collection, key)!;
        const target = definition(schema, relation.target);
        const predicates =
          relation.cardinality === "many"
            ? Object.values(value as Record<string, unknown>)
            : [value];
        for (const nested of predicates)
          collectReach(schema, target, nested, undefined, reads, depth + 1);
      }
    }
  }
  if (select && typeof select === "object") {
    for (const [key, value] of Object.entries(select)) {
      if (!relationOf(collection, key)) continue;
      const relation = relationOf(collection, key)!;
      const target = definition(schema, relation.target);
      const nested = relationSelection(value, `select.${key}`);
      collectReach(schema, target, nested.where, nested.select, reads, depth + 1);
    }
  }
}

/** Exhaustive, so a new method can't reach a root without saying which rule binds it. */
const METHOD_RULES: Readonly<Record<CollectionMethod, AccessOperation>> = {
  find: "read",
  findById: "read",
  findOne: "read",
  count: "read",
  aggregate: "read",
  distinct: "read",
  create: "create",
  createMany: "create",
  update: "update",
  remove: "remove",
  updateMany: "update",
  removeMany: "remove",
};

/**
 * The rule on the rows an operation targets. A `create` has no target. An `update` or `remove` target
 * must pass the read rule too, because the write returns its row.
 */
function rootAccess(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  method: CollectionMethod,
  context: AccessContext,
): AccessWhere {
  const operation = METHOD_RULES[method];
  if (operation === "create") return true;
  const read = operationAccessWhere(schema, collection, "read", context);
  return operation === "read"
    ? read
    : allOf([operationAccessWhere(schema, collection, operation, context), read]);
}

/** A row check after a write: the part of its rule left to test, and the fields that part compares. */
interface PostImageCheck {
  readonly where: LogicalWhere;
  readonly fields: readonly string[];
}

function postImageCheck(collection: CollectionDefinition, where: LogicalWhere): PostImageCheck {
  return Object.freeze({ where, fields: Object.freeze(ruleRowFields(collection, where)) });
}

function rowFailsRule(collection: CollectionDefinition, method: CollectionMethod): never {
  throw ruleDenial(collection, method);
}

function ruleDenial(collection: CollectionDefinition, method: CollectionMethod): Error {
  return new CollectionOperationError(
    ROW_FAILS_RULE,
    "row-fails-access-rule",
    { collection: collection.key, operation: method },
    "satisfy-access-rule",
  );
}

/** A constant false refuses before anything is written, and a constant true needs no check. */
function createCheck(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  method: "create" | "createMany",
  context: AccessContext,
): PostImageCheck | undefined {
  const rule = operationAccessWhere(schema, collection, "create", context);
  if (rule === false) rowFailsRule(collection, method);
  return rule === true ? undefined : postImageCheck(collection, rule);
}

/** The update guard passed on the row as it was, so only what `data` names can fail afterwards. */
function updateCheck(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  data: Readonly<Record<string, unknown>>,
  context: AccessContext,
): PostImageCheck | undefined {
  const rule = operationAccessWhere(schema, collection, "update", context);
  if (typeof rule === "boolean") return undefined;
  const changed = changedPart(collection, rule, new Set(Object.keys(data)));
  return changed === undefined ? undefined : postImageCheck(collection, changed);
}

/**
 * Incoming `data` under the field rules and the owner field, at capture, so a bulk write's rows report
 * their refusals by index. Below author, a `create` stamps the caller and an `update` can't name the
 * key. A signed-out `create` leaves it empty.
 */
function incomingData(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  data: Readonly<Record<string, unknown>>,
  operation: "create" | "update",
  context: AccessContext,
): Readonly<Record<string, unknown>> {
  if (context === "off" || collection.access === undefined) return data;
  const caller = contextCaller(context);
  const denied = deniedWriteField(schema, collection, Object.keys(data), operation, caller);
  if (denied !== undefined)
    throw new CollectionOperationError(
      FIELD_WRITE_DENIED,
      "field-write-denied",
      { collection: collection.key, field: denied },
      "omit-denied-field",
    );
  const owner = collection.access.ownerField;
  if (owner === undefined) return data;
  const named = Object.hasOwn(data, owner);
  const allowed =
    !named ||
    caller?.roles.includes("author") === true ||
    (operation === "create" && data[owner] === (caller?.id ?? null));
  if (!allowed)
    throw new CollectionOperationError(
      OWNER_FIELD_REFUSED,
      "owner-field-refused",
      { collection: collection.key, field: owner },
      "omit-owner-field",
    );
  return operation === "create" && !named && caller != null
    ? Object.freeze({ ...data, [owner]: caller.id })
    : data;
}

/**
 * `data` under the collection's stamp rules (`stampWhen`). A `"create"` date takes now on a
 * `create` that gives it no date and keeps one it gives; an update leaves it as stored, whatever
 * `data` gives for it. Otherwise, while the watched field holds the value,
 * the date holds when it reached it; otherwise it is null. A `create` whose watched field (or its
 * default) holds the value keeps the date `data` gives, else stamps now; one that does not stores no
 * date. An update that sets the watched field to the value keeps a date `data` gives; else `stamps`
 * names the date, which the write sets to now only where it is null, so a row that already held
 * the value keeps its date. An update that sets the watched field to another value clears the date,
 * and one that leaves the watched field alone writes the date as `data` gives it.
 */
function stampedData(
  collection: CollectionDefinition,
  data: Readonly<Record<string, unknown>>,
  create: boolean,
): { readonly data: Readonly<Record<string, unknown>>; readonly stamps: readonly string[] } {
  let copy: Record<string, unknown> | undefined;
  const stamps: string[] = [];
  for (const [name, field] of Object.entries(collection.fields)) {
    if (field.stampWhen === undefined) continue;
    if (field.stampWhen === "create") {
      if (create ? (data[name] ?? null) !== null : !Object.hasOwn(data, name)) continue;
      copy ??= { ...data };
      if (create) copy[name] = new Date();
      else delete copy[name];
      continue;
    }
    const { field: watched, value } = field.stampWhen;
    if (!create && !Object.hasOwn(data, watched)) continue;
    const current = Object.hasOwn(data, watched)
      ? data[watched]
      : collection.fields[watched]?.default;
    const given = data[name] ?? null;
    copy ??= { ...data };
    if (current !== value) {
      if (create) delete copy[name];
      else copy[name] = null;
    } else if (given === null) {
      if (create) copy[name] = new Date();
      else {
        delete copy[name];
        stamps.push(name);
      }
    }
  }
  return { data: copy === undefined ? data : Object.freeze(copy), stamps };
}

/** The read rule of each target a `labels` or `rollups` read reaches, where one applies. */
function targetReadRules(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  options: Record<string, unknown>,
  context: AccessContext,
): ReadonlyMap<string, LogicalWhere> {
  const reached = [
    ...rollupSources(schema, options, true),
    ...(options.labels === true
      ? labelRelations(schema, collection, options.select).map((label) => label.target)
      : []),
  ];
  const rules = new Map<string, LogicalWhere>();
  for (const target of reached) {
    const rule = constrainWhere(
      target,
      undefined,
      operationAccessWhere(schema, target, "read", context),
    );
    if (rule !== undefined) rules.set(target.key, rule);
  }
  return rules;
}

/**
 * An update's `data` for one row as it was (`before`), under the stamp rules as `update` keeps them:
 * a date left for the write to stamp keeps the row's date, else takes `now`. For a writer that
 * decides the row's values before it writes, as the data tools' previews do.
 */
export function collectionStampedUpdate(
  collection: CollectionDefinition,
  data: Readonly<Record<string, unknown>>,
  before: Readonly<Record<string, unknown>>,
  now: Date,
): Readonly<Record<string, unknown>> {
  const stamped = stampedData(collection, data, false);
  if (stamped.stamps.length === 0) return stamped.data;
  return Object.freeze({
    ...stamped.data,
    ...Object.fromEntries(stamped.stamps.map((name) => [name, before[name] ?? now])),
  });
}

/** The compiled `data`, and `stamps` when an update leaves a date for its write to stamp. */
function stampedOptions(
  collection: CollectionDefinition,
  data: Readonly<Record<string, unknown>>,
  create: boolean,
): Readonly<Record<string, unknown>> {
  const stamped = stampedData(collection, data, create);
  return stamped.stamps.length === 0
    ? { data: stamped.data }
    : { data: stamped.data, stamps: Object.freeze(stamped.stamps) };
}

function captureCollectionOperationInner(
  schema: CollectionSchema,
  method: CollectionMethod,
  input: unknown,
  context: AccessContext,
): CapturedCollectionOperation {
  const dataKey =
    method === "create" || method === "update" || method === "updateMany"
      ? safeStringMember(input, "collection")
      : undefined;
  const dataOmission =
    dataKey === undefined
      ? undefined
      : { collection: definition(schema, dataKey), create: method === "create" };
  let options: Readonly<Record<string, unknown>> = record(
    capture(input, "options", new WeakSet<object>(), 0, dataOmission),
    "options",
  );
  const key = options.collection;
  if (typeof key !== "string") invalid("unknown-collection", "collection");
  const collection = definition(schema, key as string);
  const common = ["collection"];
  const selected = ["select"];
  const filtered = ["where"];
  const ordered = ["sort"];
  const paged = ["limit", "offset"];
  const identified = ["id"];
  const data = ["data"];
  const labelled = ["labels"];
  const allowed: Record<CollectionMethod, readonly string[]> = {
    find: [...common, ...filtered, ...ordered, ...paged, ...selected, ...labelled, "rollups"],
    findById: [...common, ...identified, ...selected, ...labelled, "rollups"],
    findOne: [...common, ...filtered, ...ordered, ...selected, ...labelled],
    count: [...common, ...filtered],
    aggregate: [...common, ...filtered, ...ordered, "groupBy", "measures", "limit"],
    distinct: [...common, ...filtered, ...ordered, "field", "limit"],
    create: [...common, ...data, ...selected],
    createMany: [...common, ...data],
    update: [...common, ...identified, ...filtered, ...data, ...selected],
    remove: [...common, ...identified, ...selected],
    updateMany: [...common, ...filtered, ...data],
    removeMany: [...common, ...filtered],
  };
  if (!allowed[method]) invalid("unknown-method", "method");
  assertKeys(options, allowed[method], "options");
  if (
    Object.hasOwn(options, "id") &&
    (typeof options.id !== "string" || options.id.trim().length === 0)
  )
    invalid("invalid-id", "options.id");
  if (["findById", "update", "remove"].includes(method) && !Object.hasOwn(options, "id"))
    invalid("missing-id", "options.id");
  if (["updateMany", "removeMany"].includes(method) && !Object.hasOwn(options, "where"))
    invalid("missing-where", "options.where");
  if (["create", "update", "updateMany"].includes(method) && !Object.hasOwn(options, "data"))
    invalid("missing-data", "options.data");
  // Validation returns each filter in operator form; `normalized` copies `options` only for a
  // bare where value.
  let normalized: Record<string, unknown> | undefined;
  if (Object.hasOwn(options, "where")) {
    const where = validateWhere(schema, collection, options.where, "options.where");
    normalized = rewrite(options, normalized, "where", where);
  }
  if (Object.hasOwn(options, "select")) {
    const select = validateSelect(schema, collection, options.select, "options.select");
    normalized = rewrite(options, normalized, "select", select);
  }
  if (Object.hasOwn(options, "sort") && method !== "aggregate" && method !== "distinct")
    validateSort(collection, options.sort, "options.sort");
  if (method === "find") validatePagination(options, "options");
  if (Object.hasOwn(options, "data")) {
    const data = validateData(collection, options.data, "options.data", method !== "create");
    normalized = rewrite(options, normalized, "data", data);
  }
  if (Object.hasOwn(options, "labels") && typeof options.labels !== "boolean")
    invalid("invalid-labels", "options.labels");
  if (Object.hasOwn(options, "rollups")) {
    const rollups = validateRollups(schema, collection, options.rollups, "options.rollups");
    normalized = rewrite(options, normalized, "rollups", rollups);
  }
  if (normalized !== undefined) options = Object.freeze(normalized);
  if (method === "aggregate") validateAggregate(collection, options);
  if (method === "distinct") validateDistinct(collection, options);
  // Everything validated so far is authored. Execution reads this compiled copy, whose extra members
  // can't be authored: `assertKeys` refused any option outside the method's list above.
  const targetRules = targetReadRules(schema, collection, options, context);
  const authored = options.data as Readonly<Record<string, unknown>>;
  const postImage =
    method === "create"
      ? createCheck(schema, collection, method, context)
      : method === "update" || method === "updateMany"
        ? updateCheck(schema, collection, authored, context)
        : undefined;
  const compiled: Readonly<Record<string, unknown>> = {
    ...compileOperationAccess(
      schema,
      collection,
      options,
      rootAccess(schema, collection, method, context),
      context,
    ),
    ...(Object.hasOwn(options, "data")
      ? stampedOptions(
          collection,
          incomingData(
            schema,
            collection,
            authored,
            method === "create" ? "create" : "update",
            context,
          ),
          method === "create",
        )
      : {}),
    ...(targetRules.size === 0 ? {} : { targetRules }),
    ...(postImage === undefined ? {} : { postImage }),
  };
  const reads = new Set<string>();
  const writes = new Set<string>();
  collectReach(schema, collection, compiled.where, compiled.select, reads);
  // A `create` has no guard, so only its check reads the rule's tables.
  if (postImage !== undefined) collectReach(schema, collection, postImage.where, undefined, reads);
  // Each rollup reads its `from` in the same statement; its `where` names only `from`'s fields.
  for (const source of rollupSources(schema, options))
    collectReach(schema, source, targetRules.get(source.key), undefined, reads);
  if (options.labels === true) {
    // The read statement loads exactly the labelled targets, through their label relations.
    for (const label of labelRelations(schema, collection, options.select, targetRules)) {
      if (label.with !== undefined)
        collectReach(schema, label.target, label.rule, undefined, reads);
    }
  }
  if (METHOD_RULES[method] !== "read") writes.add(collection.entity);
  const operation = Object.freeze({
    method,
    generation: schema.generation,
    collection: key as string,
    // The public copy is diagnostic only. A Date remains mutable even when
    // frozen, so execution uses the private copy captured above.
    options: capture(options, "options") as Readonly<Record<string, unknown>>,
    reach: Object.freeze({
      reads: Object.freeze([...reads].sort()),
      writes: Object.freeze([...writes].sort()),
    }),
  });
  capturedOperations.set(operation, compiled);
  return operation;
}

export interface CreateRowDiagnostic {
  readonly code: string;
  readonly fault: "user";
  readonly message: string;
  readonly repair?: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
}

/** Pure host create validation, using the same pinned shape validator as single inserts. */
export type ValidateCreateRow = (
  collection: CollectionDefinition,
  data: Readonly<Record<string, unknown>>,
) => CreateRowDiagnostic | undefined;

function captureCreateMany(
  schema: CollectionSchema,
  input: unknown,
  validateCreate: ValidateCreateRow | undefined,
  context: AccessContext,
): CapturedCollectionOperation {
  // Inspect the outer record without evaluating accessors or recursively stopping at the first bad row.
  if (typeof input !== "object" || input === null || isProxy(input))
    invalid("invalid-value", "options");
  const descriptors = Object.getOwnPropertyDescriptors(input);
  const outer: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(descriptors)) {
    const member = descriptors[key as string]!;
    if (typeof key !== "string" || !member.enumerable || !Object.hasOwn(member, "value"))
      invalid("invalid-value", "options");
    Object.defineProperty(outer, key, { value: member.value, enumerable: true });
  }
  if (![Object.prototype, null].includes(Object.getPrototypeOf(input)))
    invalid("invalid-value", "options");
  assertKeys(outer, ["collection", "data"], "options");
  if (typeof outer.collection !== "string") invalid("unknown-collection", "collection");
  const collection = definition(schema, outer.collection);
  const data = outer.data;
  if (!Array.isArray(data) || isProxy(data) || Object.getPrototypeOf(data) !== Array.prototype)
    invalid("invalid-value", "options.data");
  const members = Object.getOwnPropertyDescriptors(data);
  if (
    Reflect.ownKeys(members).some(
      (key) =>
        key !== "length" &&
        (typeof key !== "string" || !/^(0|[1-9]\d*)$/u.test(key) || Number(key) >= data.length),
    )
  )
    invalid("invalid-value", "options.data");
  const postImage = createCheck(schema, collection, "createMany", context);
  const rows: Readonly<Record<string, unknown>>[] = [];
  const errors: { index: number; diagnostic: CreateRowDiagnostic }[] = [];
  for (let index = 0; index < data.length; index++) {
    try {
      const member = members[String(index)];
      const raw = member && Object.hasOwn(member, "value") ? member.value : undefined;
      const single = captureCollectionOperation(
        schema,
        "create",
        { collection: collection.key, data: raw },
        undefined,
        context,
      );
      const row = ownedOptions(single).data as Readonly<Record<string, unknown>>;
      const diagnostic = validateCreate?.(collection, row);
      if (diagnostic) errors.push({ index, diagnostic });
      else rows.push(row);
    } catch (error) {
      if (!(error instanceof CollectionOperationError)) throw error;
      errors.push({
        index,
        diagnostic: {
          code: error.code,
          fault: error.fault,
          message: error.message,
          repair: error.repair,
        },
      });
    }
  }
  if (errors.length)
    throw new CollectionOperationError(
      "KST_BULK_CREATE_ROWS_INVALID",
      "invalid-create-rows",
      {
        collection: collection.key,
        errors,
      },
      "correct-create-rows",
      createRowsMessage(collection, data.length, errors),
    );
  const options = Object.freeze({ collection: collection.key, data: Object.freeze(rows) });
  const reads = new Set<string>();
  collectReach(schema, collection, postImage?.where, undefined, reads);
  const operation: CapturedCollectionOperation = Object.freeze({
    method: "createMany",
    generation: schema.generation,
    collection: collection.key,
    options: capture(options, "options") as Readonly<Record<string, unknown>>,
    reach: Object.freeze({
      reads: Object.freeze([...reads].sort()),
      writes: Object.freeze([collection.entity]),
    }),
  });
  capturedOperations.set(operation, postImage === undefined ? options : { ...options, postImage });
  return operation;
}

export function captureCollectionOperation(
  schema: CollectionSchema,
  method: CollectionMethod,
  input: unknown,
  validateCreate?: ValidateCreateRow,
  context: AccessContext = "off",
): CapturedCollectionOperation {
  try {
    return method === "createMany"
      ? captureCreateMany(schema, input, validateCreate, context)
      : captureCollectionOperationInner(schema, method, input, context);
  } catch (error) {
    return attributeInvalid(method, input, error);
  }
}

/** Rethrows a KST_COLLECTION_OPERATION_INVALID refusal naming the operation and the collection the caller passed. */
function attributeInvalid(method: string, input: unknown, error: unknown): never {
  if (!(error instanceof CollectionOperationError) || error.code !== INVALID_COLLECTION_OPERATION)
    throw error;
  const candidate =
    typeof input === "object" && input !== null && !isProxy(input)
      ? Object.getOwnPropertyDescriptor(input, "collection")?.value
      : undefined;
  throw new CollectionOperationError(
    error.code,
    error.repair.params.reason as string,
    {
      operation: method,
      ...(typeof candidate === "string" ? { collection: candidate } : {}),
      path: error.repair.params.path,
      ...(error.repair.params.storedKey === undefined
        ? {}
        : { storedKey: error.repair.params.storedKey }),
    },
    undefined,
    error.message,
  );
}

function safeStringMember(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null || isProxy(value)) return undefined;
  const member = Object.getOwnPropertyDescriptor(value, key);
  return member && Object.hasOwn(member, "value") && typeof member.value === "string"
    ? member.value
    : undefined;
}

type Columns = Readonly<Record<string, Column>>;

/** The installed tables keyed by collection, and their relations config, built once per binding. */
export interface CollectionDatabase {
  readonly schema: CollectionSchema;
  readonly tables: Readonly<Record<string, Table>>;
  readonly relations: AnyRelations;
  readonly dialect: CollectionDialect;
}

/** A table or column that disagrees with the physical facts is a host fault, not an authored operation error. */
export function prepareCollectionDatabase(
  schema: CollectionSchema,
  tables: Readonly<Record<string, unknown>>,
  dialect: CollectionDialect,
): CollectionDatabase {
  const bound: Record<string, Table> = {};
  for (const [key, collection] of Object.entries(schema.collections)) {
    const table = Object.hasOwn(tables, key) ? tables[key] : undefined;
    if (!is(table, dialect.Table))
      throw new Error(`collection ${key} has no generated Drizzle table`);
    const config = dialect.getTableConfig(table);
    const physical = collection.physicalTable.includes(".")
      ? collection.physicalTable
      : `public.${collection.physicalTable}`;
    if (`${config.schema ?? "public"}.${config.name}` !== physical)
      throw new Error(`collection ${key} table is not ${collection.physicalTable}`);
    const columns = getTableColumns(table);
    for (const [name, field] of Object.entries(collection.fields)) {
      if (!Object.hasOwn(columns, name) || columns[name]!.name !== field.physicalName)
        throw new Error(`collection ${key} table has no column ${field.physicalName} for ${name}`);
    }
    bound[key] = table;
  }
  // Each Karst relation becomes the Drizzle relation of the same name. Explicit from/to on every
  // relation lets several relations share a target, including a self-relation, without aliases.
  // A labelable relationship to a target with a title or a rule also gets its label relation.
  const relations = defineRelations(bound, (r) => {
    const builder = r as unknown as {
      one: Record<string, (config: object) => unknown>;
      many: Record<string, (config: object) => unknown>;
    } & Record<string, Record<string, unknown>>;
    return Object.fromEntries(
      Object.entries(schema.collections).map(([key, collection]) => [
        key,
        Object.fromEntries(
          Object.entries(collection.relations).flatMap(([name, relation], index) => {
            const link = () =>
              (relation.cardinality === "one" ? builder.one : builder.many)[relation.target]!({
                from: builder[key]![relation.sourceField],
                to: builder[relation.target]![relation.targetField],
              });
            const target = schema.collections[relation.target];
            const labelled =
              labelable(collection, relation) &&
              (target?.title !== undefined || target?.access !== undefined);
            return labelled
              ? [
                  [name, link()],
                  [labelRelationName(index), link()],
                ]
              : [[name, link()]];
          }),
        ),
      ]),
    ) as never;
  });
  return Object.freeze({ schema, tables: Object.freeze(bound), relations, dialect });
}

const SELECT_OPERATION = Object.freeze({ kind: "select", metadataKind: "select" } as const);

/**
 * One reader per read call; each statement carries the operation's reach, select tag and generation.
 * Drizzle maps rows by position, so object rows would read as undefined fields.
 */
function readerFor(
  database: CollectionDatabase,
  operation: CapturedCollectionOperation,
  port: CollectionOperationPort,
) {
  const reach = Object.freeze({ reads: operation.reach.reads, writes: Object.freeze([]) });
  return database.dialect.reader(async (text, params) => {
    const rows = await port.query(
      Object.freeze({
        sql: text,
        params: Object.freeze(params),
        method: "all",
        reach,
        operation: SELECT_OPERATION,
        generation: operation.generation,
      }),
    );
    if (!rows.every(Array.isArray))
      throw new Error("collection query port returned non-positional rows");
    return rows;
  }, database.relations);
}

/**
 * No stored row of an id field holds a value that is not a uuid, so comparing with one matches nothing,
 * as an absent id does. Only these comparisons decide it: a URL segment is author-visible input, and the
 * database would refuse the statement as a system fault.
 */
const neverStoredId = (field: CollectionField | undefined, value: unknown): boolean =>
  (field?.kind === "uuid" || field?.kind === "reference") &&
  typeof value === "string" &&
  !UUID_RE.test(value);

/** {@link neverStoredId} for the id an operation names. */
const neverStoredRecord = (collection: CollectionDefinition, id: unknown): boolean =>
  neverStoredId(collection.fields[collection.idField ?? "id"], id);

/** `table` is the Drizzle table of this level; relation filters read an `alias()` of the target. */
function whereSql(
  database: CollectionDatabase,
  collection: CollectionDefinition,
  table: Columns,
  raw: unknown,
  next: { n: number },
): SQL {
  const parts: SQL[] = [];
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key === "and" || key === "or") {
      parts.push(
        combineConditions(
          key,
          (value as readonly unknown[]).map((part) =>
            whereSql(database, collection, table, part, next),
          ),
        ),
      );
      continue;
    }
    const relation = relationOf(collection, key);
    if (relation) {
      const target = definition(database.schema, relation.target);
      const targetTable = database.tables[relation.target]!;
      const quantifiers =
        relation.cardinality === "many"
          ? Object.entries(value as Record<string, unknown>).filter(
              ([mode]) => mode !== EVERY_VISIBLE,
            )
          : [["some", value]];
      for (const [mode, nested] of quantifiers) {
        // An interpolated alias() renders only its name, so the FROM item names the table itself.
        // Drizzle names its own levels d<n> and relation filters f<n>.
        const name = `karst_e${next.n++}`;
        const child = database.dialect.alias(targetTable, name) as unknown as Columns;
        const condition = whereSql(database, target, child, nested, next);
        const link = sql`${child[relation.targetField]} = ${table[relation.sourceField]}`;
        // A rule is never negated: `every` ranges over visible rows, so a hidden one is no counterexample.
        const visible =
          mode === "every" && relation.cardinality === "many"
            ? (value as Record<string, unknown>)[EVERY_VISIBLE]
            : undefined;
        const ranged =
          visible === undefined
            ? link
            : sql`${link} and ${whereSql(database, target, child, visible, next)}`;
        const exists = sql`exists (select 1 from ${targetTable} as ${sql.identifier(name)} where ${ranged} and ${mode === "every" ? sql`not (${condition})` : condition})`;
        parts.push(mode === "none" || mode === "every" ? sql`not (${exists})` : exists);
      }
      continue;
    }
    const column = table[key]!;
    const field = collection.fields[key];
    for (const [operator, operand] of Object.entries(value as Record<string, unknown>)) {
      if (neverStoredId(field, operand)) {
        // `exists` takes a boolean, so only `equals` and `not_equals` reach here with a string.
        parts.push(operator === "equals" ? sql`false` : sql`true`);
        continue;
      }
      // Values bind through their column's encoder and codec; null stays SQL NULL.
      const bind = (item: unknown) => (item === null ? null : sql.param(item, column));
      // A set's values bind as texts, never through the JSON column's encoder.
      const bound =
        operator === "exists" ||
        operator === "contains" ||
        operator.endsWith("like") ||
        operator.startsWith("includes")
          ? operand
          : operator === "in" || operator === "not_in"
            ? (operand as readonly unknown[])
                .filter((item) => !neverStoredId(field, item))
                .map(bind)
            : bind(operand);
      parts.push(
        scalarCondition(sql`${column}`, operator as ScalarOperator, bound, database.dialect),
      );
    }
  }
  return combineConditions("and", parts);
}

/** A write's rendered guard and the entities its statement reads, its own included. */
export interface RenderedCollectionGuard {
  readonly condition: SQL;
  readonly reads: readonly string[];
}

/**
 * Validated `data` as the port writes it: one value per field, so a field is a plain value or an
 * increment and never both. `increments` is absent without one, which keeps the plain update path.
 */
function splitUpdateData(
  collection: CollectionDefinition,
  data: unknown,
): { values: Record<string, unknown>; increments?: Readonly<Record<string, number>> } {
  const values: Record<string, unknown> = {};
  const increments: Record<string, number> = {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (collection.fields[key]!.kind === "number" && typeof value === "object" && value !== null)
      increments[key] = (value as { $inc: number }).$inc;
    else values[key] = value;
  }
  return Object.keys(increments).length === 0
    ? { values }
    : { values, increments: Object.freeze(increments) };
}

/** The `set` of each increment: a null counts as zero, and `n` is a bound parameter. */
export function collectionIncrementSet(
  columns: Readonly<Record<string, Column>>,
  increments: Readonly<Record<string, number>>,
): Record<string, SQL> {
  return Object.fromEntries(
    Object.entries(increments).map(([name, n]) => [
      name,
      sql`coalesce(${columns[name]!}, 0) + ${n}`,
    ]),
  );
}

/**
 * Validates a write's logical `where` and renders it. A writer conjoins the condition with the id
 * in one statement, so the database settles a race on the row: both ports build the same statement.
 */
export function renderCollectionGuard(
  database: CollectionDatabase,
  key: string,
  guard: unknown,
): RenderedCollectionGuard {
  const { collection, where, reads } = checkedGuard(database.schema, key, guard);
  return {
    condition: whereSql(
      database,
      collection,
      database.tables[collection.key] as unknown as Columns,
      where,
      { n: 0 },
    ),
    reads,
  };
}

/**
 * The collections a guard reads through its relations: the collection itself only when a relation
 * leads back to it.
 */
export function collectionGuardRelationReads(
  schema: CollectionSchema,
  key: string,
  guard: unknown,
): readonly string[] {
  const collection = definition(schema, key);
  const reads = new Set<string>();
  const walk = (where: unknown): void => {
    for (const [field, value] of Object.entries(where as Record<string, unknown>)) {
      if (field === "and" || field === "or") {
        (value as readonly unknown[]).forEach(walk);
        continue;
      }
      const relation = relationOf(collection, field);
      if (relation === undefined) continue;
      const target = definition(schema, relation.target);
      const predicates =
        relation.cardinality === "many" ? Object.values(value as Record<string, unknown>) : [value];
      for (const nested of predicates) collectReach(schema, target, nested, undefined, reads);
    }
  };
  walk(guard);
  return [...reads].sort();
}

/** The collections a guard reads, sorted; refuses a guard that is not valid for the collection. */
export function collectionGuardReads(
  schema: CollectionSchema,
  key: string,
  guard: unknown,
): readonly string[] {
  return checkedGuard(schema, key, guard).reads;
}

/** A compiled guard as validated, and the collections it reads, sorted. */
function checkedGuard(
  schema: CollectionSchema,
  key: string,
  guard: unknown,
): {
  readonly collection: CollectionDefinition;
  readonly where: Readonly<Record<string, unknown>>;
  readonly reads: readonly string[];
} {
  const collection = definition(schema, key);
  const where = validateWhere(schema, collection, guard, "options.where", 0, true);
  const reads = new Set<string>();
  collectReach(schema, collection, where, undefined, reads);
  return { collection, where, reads: [...reads].sort() };
}

/**
 * A labelled read orders a relationship's stored key by its label, so `limit` keeps the
 * rows a label sort shows first: the target's title, then the stored key. A text title falls back to
 * the key when null or empty, as the label does.
 */
function orderSql(
  database: CollectionDatabase,
  collection: CollectionDefinition,
  table: Columns,
  raw: unknown,
  next: { n: number },
  labels?: readonly LabelRelation[],
): SQL[] {
  const sort = (raw ?? []) as readonly Record<string, "asc" | "desc">[];
  const id = collection.idField ?? "id";
  const items = sort.flatMap((item) => {
    const [field, direction] = Object.entries(item)[0]!;
    const order = (value: Column | SQL) => database.dialect.order(value, direction);
    const label = labels?.find(
      (entry) => entry.storedKey === field && entry.target.title !== undefined,
    );
    if (label === undefined) return [order(table[field]!)];
    const { relation, target, rule } = label;
    const targetTable = database.tables[relation.target]!;
    const name = `karst_e${next.n++}`;
    const child = database.dialect.alias(targetTable, name) as unknown as Columns;
    const link = sql`${child[relation.targetField]} = ${table[field]}`;
    // A hidden target's title is null here, so the order says nothing about its value.
    const row =
      rule === undefined ? link : sql`${link} and ${whereSql(database, target, child, rule, next)}`;
    const title = sql`(select ${child[target.title!]} from ${targetTable} as ${sql.identifier(name)} where ${row})`;
    return [
      order(
        target.fields[target.title!]!.kind === "text"
          ? sql`coalesce(nullif(${title}, ''), cast(${table[field]} as text))`
          : title,
      ),
      order(table[field]!),
    ];
  });
  if (!sort.some((item) => Object.hasOwn(item, id)))
    items.push(database.dialect.order(table[id]!, "asc"));
  return items;
}

function selectionFields(collection: CollectionDefinition, raw: unknown): readonly string[] {
  return raw === undefined
    ? Object.keys(collection.fields)
    : Object.keys(raw as Record<string, unknown>).filter((key) =>
        Object.hasOwn(collection.fields, key),
      );
}

interface LabelRelation {
  /** The Drizzle relation that loads the target; absent for a titleless target with no rule. */
  readonly with?: string;
  /** The target's read rule, when one applies: a hidden target loads no row and has no label. */
  readonly rule?: LogicalWhere;
  /** The relationship's stored key (`owner` → `ownerId`), which keys `_labels`. */
  readonly storedKey: string;
  readonly relation: CollectionRelation;
  readonly target: CollectionDefinition;
}

/** A to-one relationship stored in a reference field; only these carry labels. */
function labelable(collection: CollectionDefinition, relation: CollectionRelation): boolean {
  return (
    relation.cardinality === "one" &&
    Object.hasOwn(collection.fields, relation.sourceField) &&
    collection.fields[relation.sourceField]!.kind === "reference"
  );
}

/**
 * Each labelable relationship to a target with a title or a rule gets a second Drizzle relation under
 * this name, so a label loads independently of an authored selection (and its `where`) of the same
 * relationship.
 * The name is the relationship's position in `relations`: it becomes a SQL alias, and a prefixed
 * relation name could exceed PostgreSQL's 63-byte identifiers and collide after truncation.
 */
function labelRelationName(index: number): string {
  return `__karst_label_${index}`;
}

/**
 * The relationships a labelled read covers: those whose stored key it projects. A titled target is
 * loaded, and so is a target under a rule, which must prove it is visible; otherwise the label is the
 * stored id itself.
 */
function labelRelations(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  select: unknown,
  rules?: ReadonlyMap<string, LogicalWhere>,
): readonly LabelRelation[] {
  const projected = new Set(selectionFields(collection, select));
  return Object.entries(collection.relations).flatMap(([, relation], index) => {
    if (!labelable(collection, relation) || !projected.has(relation.sourceField)) return [];
    const target = definition(schema, relation.target);
    const rule = rules?.get(target.key);
    return [
      {
        ...(target.title === undefined && rule === undefined
          ? {}
          : { with: labelRelationName(index) }),
        ...(rule === undefined ? {} : { rule }),
        storedKey: relation.sourceField,
        relation,
        target,
      },
    ];
  });
}

type Rollup = Readonly<Record<string, unknown>> & { readonly from: string; readonly on: string };

/**
 * The `from` collection of each validated rollup, once each; with `ruled`, only of those its read
 * rule narrows, which a `count: "all"` is not.
 */
function rollupSources(
  schema: CollectionSchema,
  options: Readonly<Record<string, unknown>>,
  ruled = false,
): readonly CollectionDefinition[] {
  const rollups = Object.values((options.rollups ?? {}) as Readonly<Record<string, Rollup>>);
  const sources = rollups.filter((rollup) => !ruled || rollup.count !== "all");
  return [...new Set(sources.map((rollup) => rollup.from))].map((from) => definition(schema, from));
}

interface RollupMeasure {
  /** The rollup's name, which keys `_rollups`. */
  readonly name: string;
  /** The extras key holding the value: the rollup's position. */
  readonly key: string;
  readonly source: CollectionDefinition;
  readonly link: CollectionRelation;
  /**
   * `{ count: true }` or one operation on one field, as an `aggregate` measure, `{ count: "all" }`,
   * or a pick (`{ latest, by }` or `{ earliest, by }`).
   */
  readonly measure: Readonly<Record<string, unknown>>;
  /**
   * `from`'s read rule and the rollup's `where`: a hidden or unmatched record doesn't count. A
   * `count: "all"` takes no rule: it counts every linked record, and returns no row's values.
   */
  readonly where?: LogicalWhere;
}

/** The measures a validated `rollups` read computes, in the order it names them. */
function rollupMeasures(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  rollups: unknown,
  rules: ReadonlyMap<string, LogicalWhere> | undefined,
): readonly RollupMeasure[] | undefined {
  if (rollups === undefined) return undefined;
  return Object.entries(rollups as Readonly<Record<string, Rollup>>).map(
    ([name, { from, on, where, ...measure }], index) => {
      const source = definition(schema, from);
      const rule = measure.count === "all" ? undefined : rules?.get(from);
      const filter =
        where === undefined
          ? rule
          : rule === undefined
            ? (where as LogicalWhere)
            : { and: [where, rule] };
      return {
        name,
        key: `__karst_rollup_${index}`,
        source,
        link: rollupLink(source, on, collection)!,
        measure,
        ...(filter === undefined ? {} : { where: filter }),
      };
    },
  );
}

/** A rollup's value for the row of `table`, as one correlated subquery. */
function rollupSql(
  database: CollectionDatabase,
  { source, link, measure, where }: RollupMeasure,
  table: Columns,
  next: { n: number },
): SQL {
  const sourceTable = database.tables[source.key]!;
  const name = `karst_e${next.n++}`;
  const child = database.dialect.alias(sourceTable, name) as unknown as Columns;
  const linked = sql`${child[link.sourceField]} = ${table[link.targetField]}`;
  const row =
    where === undefined
      ? linked
      : sql`${linked} and ${whereSql(database, source, child, where, next)}`;
  // A pick reads its field of the linked record with the greatest (`latest`) or least (`earliest`)
  // `by`, the greater or lesser id among equal ones; a record without a `by` has no place in the order.
  const direction = Object.hasOwn(measure, "latest")
    ? "desc"
    : Object.hasOwn(measure, "earliest")
      ? "asc"
      : undefined;
  if (direction !== undefined) {
    const field = child[(measure.latest ?? measure.earliest) as string]!;
    const by = child[measure.by as string]!;
    const id = child[source.idField ?? "id"]!;
    const order = sql`${database.dialect.order(by, direction)}, ${database.dialect.order(id, direction)}`;
    return sql`(select ${field} from ${sourceTable} as ${sql.identifier(name)} where ${row} and ${by} is not null order by ${order} limit 1)`.mapWith(
      field,
    );
  }
  // A count or sum over no records is 0: a customer with no paid orders has paid 0.
  const value = measureSql(child, measure, database.dialect);
  const zeroed = Object.hasOwn(measure, "sum") ? sql`coalesce(${value}, 0)` : value;
  const statement = sql`(select ${zeroed} from ${sourceTable} as ${sql.identifier(name)} where ${row})`;
  // `min` and `max` decode as their column, as `aggregate` does.
  const [operation, field] = Object.entries(measure)[0]!;
  return operation === "min" || operation === "max"
    ? statement.mapWith(child[field as string]!)
    : statement;
}

/** A blank title would render an empty label or link, so it falls back to the id like null. */
function labelOr(title: unknown, id: unknown): unknown {
  return title === null || title === undefined || title === "" ? id : title;
}

/**
 * One relational query level, always ordered (`id asc` appended). A `many` level pages, 100 rows per
 * parent by default and all for `limit: null`; any other level reads its first row, so a to-one link
 * to a non-unique field reads the lowest id.
 */
function queryConfig(
  database: CollectionDatabase,
  collection: CollectionDefinition,
  options: Readonly<Record<string, unknown>>,
  many: boolean,
  next: { n: number },
  id?: unknown,
  labels?: readonly LabelRelation[],
  rollups?: readonly RollupMeasure[],
): Record<string, unknown> {
  const fields = selectionFields(collection, options.select);
  // A labelled level also reads its id and title for `_label`; `shape` drops unselected columns.
  const columns =
    labels === undefined
      ? fields
      : [
          ...new Set([
            ...fields,
            collection.idField ?? "id",
            ...(collection.title === undefined ? [] : [collection.title]),
          ]),
        ];
  const config: Record<string, unknown> = {
    columns: Object.fromEntries(columns.map((field) => [field, true])),
  };
  const relations: Record<string, unknown> = {};
  for (const [name, raw] of Object.entries((options.select ?? {}) as Record<string, unknown>)) {
    const relation = relationOf(collection, name);
    if (relation)
      relations[name] = queryConfig(
        database,
        definition(database.schema, relation.target),
        relationSelection(raw, `select.${name}`),
        relation.cardinality === "many",
        next,
      );
  }
  // Labels: each loaded target's title, or its id with no title, through its label relation, inside
  // the same statement. The link is the target's id, so it never adds or removes a row.
  for (const { with: name, target, rule } of labels ?? [])
    if (name !== undefined)
      relations[name] = {
        columns: { [target.title ?? target.idField ?? "id"]: true },
        ...(rule === undefined
          ? {}
          : { where: { RAW: (table: Columns) => whereSql(database, target, table, rule, next) } }),
      };
  if (Object.keys(relations).length > 0) config.with = relations;
  // Drizzle refuses a level with no columns and no relations; read the id, which `shape` drops.
  else if (columns.length === 0) config.columns = { [collection.idField ?? "id"]: true };
  // Rollups: one correlated subquery each inside the same statement, so a list reads every row's
  // counts and totals at once. It never adds or removes a row.
  const extras: Record<string, (table: Columns) => SQL> = {};
  for (const rollup of rollups ?? [])
    extras[rollup.key] = (table) => rollupSql(database, rollup, table, next);
  if (Object.keys(extras).length > 0) config.extras = extras;
  const where = options.where;
  if (where !== undefined || id !== undefined) {
    config.where = {
      RAW: (table: Columns) => {
        const parts =
          where === undefined ? [] : [whereSql(database, collection, table, where, next)];
        if (id !== undefined) {
          const column = table[collection.idField ?? "id"]!;
          parts.push(
            neverStoredRecord(collection, id)
              ? sql`false`
              : sql`${column} = ${sql.param(id, column)}`,
          );
        }
        return combineConditions("and", parts);
      },
    };
  }
  config.orderBy = (table: Columns) =>
    orderSql(database, collection, table, options.sort, next, labels);
  if (many) {
    if (options.limit !== null) config.limit = options.limit ?? 100;
    else if (options.offset !== undefined && database.dialect.unbounded !== undefined)
      config.limit = database.dialect.unbounded;
    if (options.offset !== undefined) config.offset = options.offset;
  }
  return config;
}

/** Exactly the selected keys; a missing to-one is null and an empty to-many []. */
function shape(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  select: unknown,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const key of select === undefined
    ? Object.keys(collection.fields)
    : Object.keys(select as Record<string, unknown>)) {
    if (!Object.hasOwn(row, key)) throw new Error("collection read omitted a selected key");
    const value = row[key];
    const relation = relationOf(collection, key);
    if (!relation) {
      output[key] = value;
      continue;
    }
    const target = definition(schema, relation.target);
    const nested = relationSelection(
      (select as Record<string, unknown>)[key],
      `select.${key}`,
    ).select;
    output[key] =
      relation.cardinality === "many"
        ? (value as Record<string, unknown>[]).map((child) => shape(schema, target, nested, child))
        : value === null
          ? null
          : shape(schema, target, nested, value as Record<string, unknown>);
  }
  return output;
}

function relationalQuery(
  database: CollectionDatabase,
  operation: CapturedCollectionOperation,
  port: CollectionOperationPort,
  collection: CollectionDefinition,
): CollectionRelationalQuery {
  return readerFor(database, operation, port).query[collection.key]!;
}

/**
 * `_labels` maps each covered stored key to `{ label, collection, field? }`, `field` naming the
 * target's title field when the label is its value, and `_label` is the row's own title. A null relationship and a target that loaded no row, hidden or dangling, have no entry; a
 * titleless target or a null or empty title falls back to the id.
 */
function labelled(
  collection: CollectionDefinition,
  labels: readonly LabelRelation[],
  row: Record<string, unknown>,
  output: Record<string, unknown>,
): Record<string, unknown> {
  const entries: Record<string, unknown> = {};
  for (const { with: name, storedKey, relation, target } of labels) {
    const value = row[storedKey];
    if (value === null || value === undefined) continue;
    const joined = name === undefined ? undefined : (row[name] as Record<string, unknown> | null);
    if (joined === null) continue;
    const title = target.title === undefined ? null : joined?.[target.title];
    const label = labelOr(title, value);
    entries[storedKey] = {
      label,
      collection: relation.target,
      // The field the label is the value of, which fills a record page addressed by it.
      ...(label === title ? { field: target.title } : {}),
    };
  }
  output._labels = entries;
  output._label = labelOr(
    collection.title === undefined ? null : row[collection.title],
    row[collection.idField ?? "id"],
  );
  return output;
}

function readLabels(
  database: CollectionDatabase,
  collection: CollectionDefinition,
  options: Readonly<Record<string, unknown>>,
): readonly LabelRelation[] | undefined {
  return options.labels === true
    ? labelRelations(database.schema, collection, options.select, targetRulesOf(options))
    : undefined;
}

function targetRulesOf(
  options: Readonly<Record<string, unknown>>,
): ReadonlyMap<string, LogicalWhere> | undefined {
  return options.targetRules as ReadonlyMap<string, LogicalWhere> | undefined;
}

async function readMany(
  database: CollectionDatabase,
  operation: CapturedCollectionOperation,
  port: CollectionOperationPort,
  collection: CollectionDefinition,
  options: Readonly<Record<string, unknown>>,
): Promise<readonly Record<string, unknown>[]> {
  const labels = readLabels(database, collection, options);
  const rules = targetRulesOf(options);
  const rollups = rollupMeasures(database.schema, collection, options.rollups, rules);
  const rows = await relationalQuery(database, operation, port, collection).findMany(
    queryConfig(database, collection, options, true, { n: 0 }, undefined, labels, rollups),
  );
  return rows.map((row) => {
    const output = shape(database.schema, collection, options.select, row);
    const read = labels === undefined ? output : labelled(collection, labels, row, output);
    return rollups === undefined ? read : rolledUp(rollups, row, read);
  });
}

/** `_rollups` maps each rollup's name to its measure over the records that link to this row. */
function rolledUp(
  rollups: readonly RollupMeasure[],
  row: Record<string, unknown>,
  output: Record<string, unknown>,
): Record<string, unknown> {
  const entries: Record<string, unknown> = {};
  for (const { name, key, measure } of rollups) {
    const value = row[key];
    // A count or sum is never null here (`coalesce`); the others are null over no records.
    if (value === null && (Object.hasOwn(measure, "count") || Object.hasOwn(measure, "sum")))
      throw new Error("collection rollup adapter returned an invalid value");
    checkMeasure(measure, value);
    entries[name] = value;
  }
  output._rollups = entries;
  return output;
}

async function readFirst(
  database: CollectionDatabase,
  operation: CapturedCollectionOperation,
  port: CollectionOperationPort,
  collection: CollectionDefinition,
  options: Readonly<Record<string, unknown>>,
  id?: unknown,
): Promise<Record<string, unknown> | undefined> {
  const labels = readLabels(database, collection, options);
  const rollups = rollupMeasures(
    database.schema,
    collection,
    options.rollups,
    targetRulesOf(options),
  );
  const row = await relationalQuery(database, operation, port, collection).findFirst(
    queryConfig(database, collection, options, false, { n: 0 }, id, labels, rollups),
  );
  if (row === undefined) return undefined;
  const output = shape(database.schema, collection, options.select, row);
  const read = labels === undefined ? output : labelled(collection, labels, row, output);
  return rollups === undefined ? read : rolledUp(rollups, row, read);
}

async function countRows(
  database: CollectionDatabase,
  operation: CapturedCollectionOperation,
  port: CollectionOperationPort,
  collection: CollectionDefinition,
  where: unknown,
): Promise<number> {
  const table = database.tables[collection.key]!;
  const rows = await readerFor(database, operation, port)
    .select({ count: database.dialect.count() })
    .from(table)
    .where(
      where === undefined
        ? undefined
        : whereSql(database, collection, table as unknown as Columns, where, { n: 0 }),
    );
  const value = rows[0]?.count;
  if (typeof value !== "number" || !Number.isSafeInteger(value))
    throw new Error("collection count adapter returned an invalid value");
  return value;
}

/**
 * One `select ... group by` statement. Measures stay unaliased and `order by` repeats their
 * expression: Drizzle maps rows by position, and PostgreSQL truncates two long aliases to one
 * 63-byte name, which makes `order by` ambiguous.
 */
function readGroups(
  database: CollectionDatabase,
  operation: CapturedCollectionOperation,
  port: CollectionOperationPort,
  collection: CollectionDefinition,
  selection: Readonly<Record<string, Column | SQL>>,
  groups: readonly Column[],
  order: readonly SQL[],
  limit: unknown,
): PromiseLike<readonly Record<string, unknown>[]> {
  const where = ownedOptions(operation).where;
  const table = database.tables[collection.key]!;
  const statement = readerFor(database, operation, port)
    .select(selection)
    .from(table)
    .where(
      where === undefined
        ? undefined
        : whereSql(database, collection, table as unknown as Columns, where, { n: 0 }),
    )
    .groupBy(...groups)
    .orderBy(...order);
  return limit === null ? statement : statement.limit((limit as number | undefined) ?? 100);
}

/** `min` and `max` decode as their column, or a date stays a string on the standalone driver. */
function measureSql(
  columns: Columns,
  measure: Readonly<Record<string, unknown>>,
  dialect: CollectionDialect,
): SQL {
  const [operation, field] = Object.entries(measure)[0]!;
  if (operation === "count") return dialect.count();
  const column = columns[field as string]!;
  if (operation === "sum") return sql`sum(${column})`;
  if (operation === "average") return sql`avg(${column})`;
  return (operation === "min" ? sql`min(${column})` : sql`max(${column})`).mapWith(column);
}

/** A count is a safe integer; a `sum` or `average` of `double precision` is a number or null. */
function checkMeasure(measure: Readonly<Record<string, unknown>>, value: unknown): void {
  if (
    Object.hasOwn(measure, "count")
      ? !Number.isSafeInteger(value)
      : (Object.hasOwn(measure, "sum") || Object.hasOwn(measure, "average")) &&
        value !== null &&
        typeof value !== "number"
  )
    throw new Error("collection aggregate adapter returned an invalid value");
}

async function aggregateRows(
  database: CollectionDatabase,
  operation: CapturedCollectionOperation,
  port: CollectionOperationPort,
  collection: CollectionDefinition,
  options: Readonly<Record<string, unknown>>,
): Promise<readonly Record<string, unknown>[]> {
  const columns = database.tables[collection.key] as unknown as Columns;
  const groupBy = (options.groupBy ?? []) as readonly string[];
  const measures = options.measures as Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  const selection: Record<string, Column | SQL> = {};
  for (const name of groupBy) selection[name] = columns[name]!;
  for (const [name, measure] of Object.entries(measures))
    selection[name] = measureSql(columns, measure, database.dialect);
  const sort = (options.sort ?? []) as readonly Record<string, "asc" | "desc">[];
  const order = sort.map((item) => {
    const [name, direction] = Object.entries(item)[0]!;
    return database.dialect.order(selection[name]!, direction);
  });
  // The group fields order last, so equal measures and `limit` stay deterministic.
  for (const name of groupBy)
    if (!sort.some((item) => Object.hasOwn(item, name)))
      order.push(database.dialect.order(columns[name]!, "asc"));
  const rows = await readGroups(
    database,
    operation,
    port,
    collection,
    selection,
    groupBy.map((name) => columns[name]!),
    order,
    // Without group fields the statement returns one row and has no limit.
    groupBy.length === 0 ? null : options.limit,
  );
  for (const row of rows)
    for (const [name, measure] of Object.entries(measures)) checkMeasure(measure, row[name]);
  return rows;
}

async function distinctValues(
  database: CollectionDatabase,
  operation: CapturedCollectionOperation,
  port: CollectionOperationPort,
  collection: CollectionDefinition,
  options: Readonly<Record<string, unknown>>,
): Promise<readonly unknown[]> {
  const column = (database.tables[collection.key] as unknown as Columns)[options.field as string]!;
  const rows = await readGroups(
    database,
    operation,
    port,
    collection,
    { value: column },
    [column],
    [database.dialect.order(column, options.sort === "desc" ? "desc" : "asc")],
    options.limit,
  );
  return rows.map((row) => row.value);
}

async function idsForWhere(
  database: CollectionDatabase,
  operation: CapturedCollectionOperation,
  port: CollectionOperationPort,
  collection: CollectionDefinition,
): Promise<readonly string[]> {
  const table = database.tables[collection.key]!;
  const id = (table as unknown as Columns)[collection.idField ?? "id"]!;
  const rows = await readerFor(database, operation, port)
    .select({ id })
    .from(table)
    .where(
      whereSql(database, collection, table as unknown as Columns, ownedOptions(operation).where, {
        n: 0,
      }),
    )
    .orderBy(database.dialect.order(id, "asc"));
  return rows.map((row) => {
    if (typeof row.id !== "string")
      throw new Error("collection ID adapter returned an invalid value");
    return row.id;
  });
}

/** A relation is the one thing a write's own statement cannot return, so it needs a read. */
function selectsRelation(collection: CollectionDefinition, select: unknown): boolean {
  return (
    select !== undefined &&
    Object.keys(select as Record<string, unknown>).some(
      (key) => relationOf(collection, key) !== undefined,
    )
  );
}

function postImageOf(options: Readonly<Record<string, unknown>>): PostImageCheck | undefined {
  return options.postImage as PostImageCheck | undefined;
}

/**
 * What a single-row write's statement returns: `select`'s fields, none under a relation's read, and
 * the fields its row check compares. `shape` keeps only what `select` asked for.
 */
function writeReturning(
  collection: CollectionDefinition,
  options: Readonly<Record<string, unknown>>,
): readonly string[] {
  const selected = selectsRelation(collection, options.select)
    ? []
    : selectionFields(collection, options.select);
  const checked = postImageOf(options)?.fields ?? [];
  return checked.length === 0 ? selected : [...new Set([...selected, ...checked])];
}

/**
 * Each written row under its rule, in the operation's transaction: on the returned row where that
 * settles it, then one count over the rest. A refusal rolls the operation's savepoint back.
 */
async function checkPostImage(
  database: CollectionDatabase,
  operation: CapturedCollectionOperation,
  port: CollectionOperationPort,
  collection: CollectionDefinition,
  written: readonly CollectionWrittenRow[],
): Promise<void> {
  const check = postImageOf(ownedOptions(operation));
  if (check === undefined) return;
  const id = collection.idField ?? "id";
  const undecided: unknown[] = [];
  for (const row of written) {
    const verdict = rowVerdict(collection, check.where, row);
    if (verdict === false) rowFailsRule(collection, operation.method);
    if (verdict === undefined) undecided.push(row[id]);
  }
  if (undecided.length === 0) return;
  const where = { and: [check.where, { [id]: { in: undecided } }] };
  if (port.checkAtSave !== undefined) {
    const table = database.tables[collection.key] as unknown as Columns;
    return port.checkAtSave(
      collection,
      whereSql(database, collection, table, where, { n: 0 }),
      undecided.length,
      () => ruleDenial(collection, operation.method),
    );
  }
  const passing = await countRows(database, operation, port, collection, where);
  if (passing !== undecided.length) rowFailsRule(collection, operation.method);
}

/** The compiled `where` of an `update` or `remove`: one statement with the write. */
function writeGuard(
  options: Readonly<Record<string, unknown>>,
): Record<string, unknown> | undefined {
  return options.where === undefined
    ? undefined
    : (capture(options.where, "options.where") as Record<string, unknown>);
}

function notFound(
  operation: CapturedCollectionOperation,
  collection: CollectionDefinition,
  id = ownedOptions(operation).id,
): never {
  throw new CollectionOperationError(
    COLLECTION_RECORD_NOT_FOUND,
    "record-not-found",
    {
      op: operation.method,
      entity: collection.entity,
      id,
    },
    "refresh-row-and-retry",
  );
}

/**
 * After an update's write, each date its stamp rule left (`stamps`) set to now where it is still
 * null, in the same transaction: the row the last such write returned, else `written`.
 */
async function stampRow(
  port: CollectionOperationPort,
  collection: CollectionDefinition,
  operation: CapturedCollectionOperation,
  options: Readonly<Record<string, unknown>>,
  written: CollectionWrittenRow,
  id: unknown,
  returning = writeReturning(collection, options),
): Promise<CollectionWrittenRow> {
  let row = written;
  for (const name of (options.stamps as readonly string[] | undefined) ?? []) {
    const stamped = await port.update(
      collection,
      id as string,
      { [name]: new Date() },
      operation,
      returning,
      { [name]: { equals: null } },
    );
    if (stamped !== undefined) row = stamped;
  }
  return row;
}

/** True when `where` filters through a relation, which reads the relation's target. */
export function whereReadsRelation(collection: CollectionDefinition, where: unknown): boolean {
  return (
    where !== undefined &&
    Object.entries(where as Record<string, unknown>).some(([key, value]) =>
      key === "and" || key === "or"
        ? (value as readonly unknown[]).some((part) => whereReadsRelation(collection, part))
        : relationOf(collection, key) !== undefined,
    )
  );
}

/**
 * `findById` on a port that saves at the end. A read of the row alone (no relation in `select` or
 * `where`, no labels) answers from the invocation's unsaved write of that id when its rule decides
 * on the row, its rollups held to their saved values ({@link heldRollups}); without rollups it
 * otherwise reads the saved row, which no unsaved write changes. Anything else reads as usual,
 * where the port refuses a collection with unsaved writes.
 */
async function findOwnWrite(
  database: CollectionDatabase,
  operation: CapturedCollectionOperation,
  port: CollectionOperationPort,
  collection: CollectionDefinition,
  options: Readonly<Record<string, unknown>>,
): Promise<unknown> {
  const id = options.id;
  const alone =
    !selectsRelation(collection, options.select) &&
    options.labels !== true &&
    !whereReadsRelation(collection, options.where);
  if (alone) {
    if (neverStoredRecord(collection, id)) return null;
    const pending = await port.pendingRow!(collection, id as string);
    if (pending === null) return null;
    if (pending === undefined && options.rollups === undefined) {
      const reach = Object.freeze({
        reads: operation.reach.reads.filter((entity) => entity !== collection.entity),
        writes: operation.reach.writes,
      });
      return (
        (await readFirst(database, { ...operation, reach }, port, collection, options, id)) ?? null
      );
    }
    const verdict =
      pending === undefined
        ? undefined
        : options.where === undefined
          ? true
          : rowVerdict(collection, options.where as LogicalWhere, pending);
    if (verdict === false) return null;
    if (verdict === true) {
      const row = shape(database.schema, collection, options.select, { ...pending });
      if (options.rollups === undefined) return row;
      const rollups = await heldRollups(database, operation, port, collection, options, pending!);
      if (rollups !== undefined) return { ...row, _rollups: rollups };
    }
  }
  return (await readFirst(database, operation, port, collection, options, id)) ?? null;
}

/**
 * The rollups of a row this invocation updated and has not saved, on a port that saves at the
 * end, when they read no collection it wrote: each read now on saved rows and held to that value
 * until the save. An engine holding the updated row's lock reads them current; this one fails the
 * save if they changed. Undefined when they read the row's own collection, or the row is not saved
 * yet: the usual read then refuses.
 */
async function heldRollups(
  database: CollectionDatabase,
  operation: CapturedCollectionOperation,
  port: CollectionOperationPort,
  collection: CollectionDefinition,
  options: Readonly<Record<string, unknown>>,
  pending: Readonly<Record<string, unknown>>,
): Promise<Readonly<Record<string, unknown>> | undefined> {
  const rules = targetRulesOf(options);
  const reads = new Set<string>();
  for (const source of rollupSources(database.schema, options))
    collectReach(database.schema, source, rules?.get(source.key), undefined, reads);
  if (reads.has(collection.entity)) return undefined;
  const idField = collection.idField ?? "id";
  const id = pending[idField] as string;
  // The saved row only carries the rollups; a write to a collection they read refuses here.
  const reach = Object.freeze({ reads: [...reads], writes: operation.reach.writes });
  const saved = await readFirst(
    database,
    { ...operation, reach },
    port,
    collection,
    { select: { [idField]: true }, rollups: options.rollups, targetRules: rules },
    id,
  );
  if (saved === undefined) return undefined;
  const values = saved._rollups as Readonly<Record<string, unknown>>;
  const table = database.tables[collection.key] as unknown as Columns;
  const next = { n: 0 };
  // `is` is SQLite's null-safe equality: only the SQLite save-at-end port holds at save.
  const held = rollupMeasures(database.schema, collection, options.rollups, rules)!.map(
    (rollup) => sql`${rollupSql(database, rollup, table, next)} is ${values[rollup.name]}`,
  );
  await port.holdAtSave!(collection, id, combineConditions("and", held));
  return values;
}

/** Executes inside the host's existing transaction and active invocation. */
async function executeCollectionOperationInner(
  database: CollectionDatabase,
  operation: CapturedCollectionOperation,
  port: CollectionOperationPort,
): Promise<unknown> {
  if (database.schema.generation !== operation.generation)
    invalid("stale-generation", "generation");
  const options = ownedOptions(operation);
  const collection = definition(database.schema, operation.collection);
  switch (operation.method) {
    case "find":
      return readMany(database, operation, port, collection, options);
    case "findOne":
      return (await readFirst(database, operation, port, collection, options)) ?? null;
    case "findById":
      return port.pendingRow === undefined
        ? ((await readFirst(database, operation, port, collection, options, options.id)) ?? null)
        : findOwnWrite(database, operation, port, collection, options);
    case "count":
      return countRows(database, operation, port, collection, options.where);
    case "aggregate":
      return aggregateRows(database, operation, port, collection, options);
    case "distinct":
      return distinctValues(database, operation, port, collection, options);
    case "create": {
      const written = await port.insert(
        collection,
        capture(options.data, "options.data") as Record<string, unknown>,
        operation,
        writeReturning(collection, options),
      );
      await checkPostImage(database, operation, port, collection, [written]);
      if (!selectsRelation(collection, options.select))
        return shape(database.schema, collection, options.select, written);
      const id = written[collection.idField ?? "id"];
      const result = await readFirst(database, operation, port, collection, options, id);
      if (!result) throw new Error("insert stage did not expose the inserted row");
      return result;
    }
    case "update": {
      const hasChanges = Object.keys(options.data as Record<string, unknown>).length > 0;
      const { values, increments } = splitUpdateData(collection, options.data);
      if (neverStoredRecord(collection, options.id)) notFound(operation, collection);
      if (hasChanges) {
        let written = await port.update(
          collection,
          options.id as string,
          capture(values, "options.data") as Record<string, unknown>,
          operation,
          writeReturning(collection, options),
          writeGuard(options),
          increments,
        );
        if (written === undefined) notFound(operation, collection);
        written = await stampRow(port, collection, operation, options, written, options.id);
        await checkPostImage(database, operation, port, collection, [written]);
        if (!selectsRelation(collection, options.select))
          return shape(database.schema, collection, options.select, written);
      }
      // The write may have changed what `where` tests, so the row it wrote is read by id alone, under
      // no root rule. With no changes this read is the guard check, so it keeps `where`.
      const { where: _guard, ...returned } = options;
      const result = await readFirst(
        database,
        operation,
        port,
        collection,
        hasChanges ? returned : options,
        options.id,
      );
      if (!result && !hasChanges) notFound(operation, collection);
      if (!result) throw new Error("update stage did not expose the updated row");
      return result;
    }
    case "remove": {
      if (neverStoredRecord(collection, options.id)) notFound(operation, collection);
      // A relation's rows can only be read while the row still exists. This read's `where` is the
      // guard, so a hidden row answers as absent here too.
      const before = selectsRelation(collection, options.select)
        ? await readFirst(database, operation, port, collection, options, options.id)
        : null;
      if (before === undefined) notFound(operation, collection);
      const written = await port.remove(
        collection,
        options.id as string,
        operation,
        writeReturning(collection, options),
        writeGuard(options),
      );
      if (written === undefined) notFound(operation, collection);
      return before ?? shape(database.schema, collection, options.select, written);
    }
    case "createMany": {
      const rows = options.data as readonly Readonly<Record<string, unknown>>[];
      if (rows.length > 0) {
        const written = await port.insertMany(
          collection,
          rows,
          operation,
          postImageOf(options)?.fields ?? [],
        );
        await checkPostImage(database, operation, port, collection, written);
      }
      return { count: rows.length };
    }
    case "updateMany": {
      const ids = await idsForWhere(database, operation, port, collection);
      if (Object.keys(options.data as Record<string, unknown>).length > 0) {
        const { values, increments } = splitUpdateData(collection, options.data);
        const returning = postImageOf(options)?.fields ?? [];
        const written: CollectionWrittenRow[] = [];
        for (const id of ids) {
          const row = await port.update(
            collection,
            id,
            capture(values, "options.data") as Record<string, unknown>,
            operation,
            returning,
            undefined,
            increments,
          );
          if (row === undefined) notFound(operation, collection, id);
          written.push(await stampRow(port, collection, operation, options, row, id, returning));
        }
        await checkPostImage(database, operation, port, collection, written);
      }
      return { count: ids.length };
    }
    case "removeMany": {
      const ids = await idsForWhere(database, operation, port, collection);
      for (const id of ids)
        if ((await port.remove(collection, id, operation, [])) === undefined)
          notFound(operation, collection, id);
      return { count: ids.length };
    }
  }
}

export async function executeCollectionOperation(
  database: CollectionDatabase,
  operation: CapturedCollectionOperation,
  port: CollectionOperationPort,
): Promise<unknown> {
  try {
    return await executeCollectionOperationInner(database, operation, port);
  } catch (error) {
    if (!(error instanceof CollectionOperationError) || error.code !== INVALID_COLLECTION_OPERATION)
      throw error;
    throw new CollectionOperationError(error.code, error.repair.params.reason as string, {
      operation: safeStringMember(operation, "method") ?? "unknown",
      ...(safeStringMember(operation, "collection")
        ? { collection: safeStringMember(operation, "collection") }
        : {}),
      path: error.repair.params.path,
    });
  }
}

const RELATIONSHIP_OPTIONS_LIMIT = 500;

/**
 * The target of a `one` reference relationship of `collection`, named by its stored key. Anything
 * else (a scalar, a `many` relation, an unknown field) is a KST_COLLECTION_OPERATION_INVALID refusal.
 */
function relationshipOptionsTarget(schema: CollectionSchema, input: unknown): CollectionDefinition {
  const options = record(capture(input, "options"), "options");
  assertKeys(options, ["collection", "field"], "options");
  if (typeof options.collection !== "string") return invalid("unknown-collection", "collection");
  const source = definition(schema, options.collection);
  if (typeof options.field !== "string")
    return invalid("invalid-relationship-field", "options.field");
  const relation = Object.values(source.relations).find(
    (candidate) => candidate.sourceField === options.field && labelable(source, candidate),
  );
  if (relation === undefined) return invalid("invalid-relationship-field", "options.field");
  return definition(schema, relation.target);
}

/**
 * Picker options for a relationship: the target's id and label, at most 500,
 * sorted by label. Numbers sort by value, anything else by its text (ISO text for a date), as the
 * record composites compare values.
 */
async function readRelationshipOptions(
  database: CollectionDatabase,
  target: CollectionDefinition,
  port: CollectionOperationPort,
  context: AccessContext,
): Promise<readonly { value: string; label: string }[]> {
  const operation = captureCollectionOperation(
    database.schema,
    "find",
    {
      collection: target.key,
      select: { id: true },
      limit: RELATIONSHIP_OPTIONS_LIMIT + 1,
      labels: true,
    },
    undefined,
    context,
  );
  const targets = (await executeCollectionOperation(database, operation, port)) as readonly {
    id: string;
    _label: unknown;
  }[];
  if (targets.length > RELATIONSHIP_OPTIONS_LIMIT) {
    throw new CollectionOperationError(
      "KST_RELATIONSHIP_OPTIONS_TOO_MANY",
      "More than 500 relationship options; narrow the list or use another filter.",
      { collection: target.key, limit: RELATIONSHIP_OPTIONS_LIMIT },
      NARROW_RELATIONSHIP_OPTIONS,
    );
  }
  const text = (label: unknown): string =>
    label instanceof Date ? label.toISOString() : String(label);
  return [...targets]
    .sort((left, right) => {
      const first = left._label;
      const second = right._label;
      return typeof first === "number" && typeof second === "number"
        ? first - second
        : text(first) < text(second)
          ? -1
          : text(first) > text(second)
            ? 1
            : 0;
    })
    .map((row) => ({ value: row.id, label: text(row._label) }));
}

export interface CollectionDatabaseBinding {
  readonly schema: CollectionSchema;
  readonly entities: readonly EntityStatement[];
  readonly tables: Readonly<Record<string, unknown>>;
  readonly port: CollectionOperationPort;
  readonly drizzle?: CollectionDrizzle;
  /** The engine's SQL. Each isolate imports and installs exactly one. */
  readonly dialect: CollectionDialect;
  /** Who the rules apply to; a capture reads it once per operation. Absent means `"off"`. */
  accessContext?(): AccessContext;
}

let installedDatabase:
  | { readonly binding: CollectionDatabaseBinding; readonly database: CollectionDatabase }
  | undefined;
const SOLID_SAFE_ERROR = Symbol.for("solid.SafeError");

function unavailableCollectionDatabase(): never {
  throw Object.assign(
    new Error(
      "KST_CAPABILITY_USED_OUTSIDE_REQUEST: database operations require an active admitted server invocation",
    ),
    {
      code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
      fault: "user",
      [SOLID_SAFE_ERROR]: true,
    },
  );
}

/** A binding whose tables are checked and relations built, ready to install without failing. */
export interface PreparedCollectionDatabaseInstall {
  readonly binding: CollectionDatabaseBinding;
  readonly database: CollectionDatabase;
}

/** Check `binding`'s tables against its schema and build its relations; installs nothing. */
export function prepareCollectionDatabaseInstall(
  binding: CollectionDatabaseBinding,
): PreparedCollectionDatabaseInstall {
  return Object.freeze({
    binding,
    database: prepareCollectionDatabase(binding.schema, binding.tables, binding.dialect),
  });
}

/**
 * Make `prepared` this realm's database. Each operation reads it once, when it starts; a Worker
 * schema revision replaces it this way.
 */
export function installPreparedCollectionDatabase(
  prepared: PreparedCollectionDatabaseInstall,
): void {
  installedDatabase = prepared;
  setCollectionDrizzle(prepared.binding.drizzle);
}

/** The standalone connector or admitted Worker installs this realm's database explicitly. */
export function installCollectionDatabase(binding: CollectionDatabaseBinding): void {
  installPreparedCollectionDatabase(prepareCollectionDatabaseInstall(binding));
}

export { drizzle, setCollectionDrizzle } from "./collection-authoring";

/** Captures logical inputs once; preparation and write validation belong to the installed port. */
export function runInstalledCollectionOperation<T>(
  method: CollectionMethod | "relationshipOptions",
  options: unknown,
): Promise<T> {
  const installed = installedDatabase;
  if (installed === undefined) unavailableCollectionDatabase();
  const { binding, database } = installed;
  try {
    const context =
      binding.accessContext === undefined ? "off" : checkedAccessContext(binding.accessContext());
    if (method === "relationshipOptions") {
      // Not a CollectionMethod: it reads the relation's target as one labelled `find`, in one transaction.
      let target: CollectionDefinition;
      try {
        target = relationshipOptionsTarget(binding.schema, options);
      } catch (error) {
        return attributeInvalid(method, options, error);
      }
      return binding.port.transaction(
        (port) => readRelationshipOptions(database, target, port, context) as Promise<T>,
      );
    }
    const operation = captureCollectionOperation(
      binding.schema,
      method,
      options,
      binding.port.validateCreate,
      context,
    );
    return binding.port.transaction(
      (port) => executeCollectionOperation(database, operation, port) as Promise<T>,
    );
  } catch (error) {
    return Promise.reject(error);
  }
}

/** Authored `transaction`, on the installed port. An installed port without `group` refuses it. */
export function runInstalledCollectionTransaction<T>(callback: () => Promise<T>): Promise<T> {
  const installed = installedDatabase;
  if (installed === undefined) unavailableCollectionDatabase();
  const { port } = installed.binding;
  if (port.group === undefined) {
    return Promise.reject(
      new CollectionOperationError(
        "KST_DRIZZLE_TRANSACTION_UNAVAILABLE",
        "request-transaction-nested",
        {},
        "remove-request-transaction",
      ),
    );
  }
  try {
    return port.group(callback);
  } catch (error) {
    return Promise.reject(error);
  }
}

export {
  aggregate,
  collection,
  count,
  create,
  createMany,
  distinct,
  find,
  findById,
  findOne,
  relationshipOptions,
  remove,
  removeMany,
  transaction,
  update,
  updateMany,
} from "./collection-authoring";
