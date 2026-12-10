/**
 * The project service's row operations on the published image: the data tools' reads, inserts, and
 * the selection, change and removal of rows a person confirms. They run the application's own collection
 * operations with access rules off, as `asSystem` does, against the saved shape the published
 * artifact declares.
 */
import { readableLabel } from "@karst/catalog/readable-label";
import {
  captureCollectionOperation,
  collectionStampedUpdate,
  CollectionOperationError,
  type CollectionDefinition,
  type CollectionSchema,
  type CreateRowDiagnostic,
  type ValidateCreateRow,
} from "@karst/db/collection-runtime";
import { mintRowId, validate, writeValueRepair } from "@karst/db/shape";
import type { EntityStatement } from "@karst/nf-core";
import type { ReleaseImageId } from "@karst/atlas";

import { entityContentIdsFromArtifact } from "./accepted-artifact-codec.js";
import {
  createApplicationDatabaseBindingCache,
  type ApplicationDatabaseImageBinding,
} from "./application-database-binding.js";
import { createApplicationTransactionRunner } from "./application-transaction.js";
import {
  createApplicationWriteStage,
  readTrustedApplicationWriteReject,
} from "./application-write-stage.js";
import type { VersionArtifact } from "./artifact.js";
import type { DatabasePort } from "./database-port.js";
import { collectionGuardSchema } from "./module-database.js";
import type { ImageShapeRoster, SnapshotCollectionRead } from "./physical-database.js";
import { physicalFault, readTrustedApplicationDatabaseError } from "./physical-engine.js";
import type { WriteOpSpec } from "./write-set.js";

/** One read's encoded result, its envelope included, stops at this many bytes. */
const PROJECT_ROWS_RESULT_MAX_BYTES = 60_000;
/** A listed text or JSON cell keeps this many bytes of its head. */
const PROJECT_ROWS_CELL_MAX_BYTES = 1_024;
const LIMIT_MAX = 200;
const LIMIT_DEFAULT = 100;
const WHOLE_CELLS_LIMIT = 50;
const PATH_HOPS_MAX = 3;
const REQUEST_HOPS_MAX = 8;
const ROW_PRODUCT_MAX = 10_000;
const DIAGNOSTIC_PARAMS_MAX_BYTES = 4_096;
const DIAGNOSTIC_ARRAY_MAX_ITEMS = 40;
const DIAGNOSTIC_MESSAGE_MAX_BYTES = 512;

/** One published image's rows: its binding, built once per fenced call, and its collection schema. */
export interface ProjectServiceRowsBinding {
  readonly image: ApplicationDatabaseImageBinding;
  readonly schema: CollectionSchema;
}

/**
 * Bind the published artifact's entities with their shape roster: without it a write to a
 * superseded shape would not refuse KST_SHAPE_CHANGED_DURING_WRITE, and retained blob references would not release.
 */
export function createProjectServiceRowsBinding(
  artifact: VersionArtifact,
): ProjectServiceRowsBinding {
  return projectRowsBinding(artifact.entities ?? [], entityContentIdsFromArtifact(artifact));
}

/** @internal The binding over entities and their shape roster, as an artifact supplies them. */
export function projectRowsBinding(
  entities: readonly EntityStatement[],
  shapes: ImageShapeRoster | undefined,
): ProjectServiceRowsBinding {
  // A cache of one: the write stage accepts only a binding the cache stamped. Its key names nothing else.
  const image = createApplicationDatabaseBindingCache().getOrCreate({
    releaseImageId: "project-service-rows" as ReleaseImageId,
    entities,
    serverTableEntities: undefined,
    ...(shapes === undefined ? {} : { shapes }),
  });
  return Object.freeze({ image, schema: collectionGuardSchema(image.projection) });
}

// ---------------------------------------------------------------------------------------------
// Refusals

/** A coded refusal, carried as the collection operations carry KST_COLLECTION_OPERATION_INVALID. */
export interface ProjectRowsDiagnostic {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: {
    readonly id: string;
    readonly params?: Readonly<Record<string, unknown>>;
  };
}

/**
 * A refusal this module raises: KST_PROJECT_CHANGE_INVALID for a request past its limits, KST_COLLECTION_OPERATION_INVALID for a result, and
 * an update value's own write code (KST_ENUM_VALUE_INVALID, KST_FIELD_TYPE_MISMATCH, ...) with its `writeValueRepair`.
 * Each site writes its code and repair id as literals, so the diagnostics lint pairs them.
 */
class ProjectRowsRefusal extends Error {
  readonly fault = "user" as const;
  readonly code: string;
  readonly repair?: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
  constructor(refusal: {
    readonly code: string;
    readonly message: string;
    readonly repair?: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
  }) {
    super(`${refusal.code}: ${refusal.message}`);
    this.name = "ProjectRowsRefusal";
    this.code = refusal.code;
    if (refusal.repair !== undefined)
      this.repair = Object.freeze({
        id: refusal.repair.id,
        params: Object.freeze({ ...refusal.repair.params }),
      });
  }
}

/**
 * The insert's transaction may have committed: a system fault arrived after its rows were written.
 * Nothing proves either outcome, so the caller answers KST_DATA_CREATE_OUTCOME_UNKNOWN `uncertain`.
 */
export class ProjectRowsCommitUnproved extends Error {
  constructor(cause: unknown) {
    super("the rows were written, but the commit was not confirmed", { cause });
    this.name = "ProjectRowsCommitUnproved";
  }
}

/** KST_PROJECT_CHANGE_INVALID: the request is past a limit the tool sets, before anything is captured. */
function overLimit(reason: string, path: string): never {
  throw new ProjectRowsRefusal({
    code: "KST_PROJECT_CHANGE_INVALID",
    message: reason,
    repair: { id: "fix-project-change", params: { reason, path } },
  });
}

/**
 * The coded refusal a read or insert threw, whichever layer raised it: an option the operation
 * refused, a limit, a result too large, a write's type, unique or reference check, or a shape
 * superseded since the revision was published. Undefined for a system fault.
 */
export function projectRowsRefusal(error: unknown): ProjectRowsDiagnostic | undefined {
  if (error instanceof ProjectRowsRefusal || error instanceof CollectionOperationError) {
    return Object.freeze({
      code: error.code,
      fault: error.fault,
      message: error.message,
      ...(error.repair === undefined ? {} : { repair: error.repair }),
    });
  }
  const trusted =
    readTrustedApplicationWriteReject(error) ?? readTrustedApplicationDatabaseError(error);
  if (
    trusted === undefined ||
    (trusted.fault !== "user" && trusted.code !== "KST_SHAPE_CHANGED_DURING_WRITE")
  )
    return undefined;
  return Object.freeze({
    code: trusted.code,
    fault: trusted.fault,
    message: trusted.message,
    ...(trusted.repair === undefined ? {} : { repair: trusted.repair }),
  });
}

// ---------------------------------------------------------------------------------------------
// Values

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/u;
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:(Z)|([+-])(\d{2}):(\d{2}))$/u;

/**
 * An ISO-8601 date from JSON: `YYYY-MM-DD` is UTC midnight, and a date-time names `Z` or an offset.
 * The calendar part must name a real day, since `new Date("2026-02-31")` gives March 3, and a time
 * with no zone would take the host's. Anything else is undefined, and stays a string.
 */
export function decodeIsoDate(text: string): Date | undefined {
  const match = DATE_ONLY.exec(text) ?? DATE_TIME.exec(text);
  if (match === null) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return undefined;
  if (match.length === 4) return date;
  const [hours, minutes, seconds] = [Number(match[4]), Number(match[5]), Number(match[6] ?? 0)];
  const milliseconds = Number((match[7] ?? "").padEnd(3, "0").slice(0, 3));
  const offsetHours = Number(match[10] ?? 0);
  const offsetMinutes = Number(match[11] ?? 0);
  if (hours > 23 || minutes > 59 || seconds > 59 || offsetHours > 23 || offsetMinutes > 59)
    return undefined;
  date.setUTCHours(hours, minutes, seconds, milliseconds);
  const offset = (match[9] === "-" ? -1 : 1) * (offsetHours * 60 + offsetMinutes) * 60_000;
  return new Date(date.getTime() - offset);
}

/** Every `Date` at any depth as its ISO string, by value: a measure's name is not a field. */
function plainValues(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(plainValues);
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plainValues(item)]));
  return value;
}

const encoder = new TextEncoder();
const utf8Bytes = (text: string): number => encoder.encode(text).byteLength;
const jsonBytes = (value: unknown): number => utf8Bytes(JSON.stringify(value));

/** The longest head of `text` within `max` UTF-8 bytes, never splitting a character. */
function utf8Head(text: string, max: number): string {
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    const size = utf8Bytes(character);
    if (bytes + size > max) break;
    bytes += size;
    end += character.length;
  }
  return text.slice(0, end);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

// ---------------------------------------------------------------------------------------------
// Requests

export type ProjectRowsOperation = SnapshotCollectionRead | "createMany" | ProjectRowsWrite;
/** The write operations whose `where` a person's confirmation pins to exact rows. */
export type ProjectRowsWrite = "removeMany" | "updateMany";

export interface PreparedProjectRowsRequest {
  /** The operation's options, dates decoded: capture validates them. */
  readonly options: Readonly<Record<string, unknown>>;
  readonly wholeCells: boolean;
}

interface RequestCost {
  hops: number;
}

/** One relation hop at `depth` hops from the collection, counted against both hop limits. */
function hop(depth: number, cost: RequestCost, path: string): number {
  const next = depth + 1;
  if (next > PATH_HOPS_MAX)
    overLimit(
      `more than ${PATH_HOPS_MAX} relation hops on one path; each further hop costs about ten times more`,
      path,
    );
  cost.hops += 1;
  if (cost.hops > REQUEST_HOPS_MAX)
    overLimit(`more than ${REQUEST_HOPS_MAX} relation hops in one request`, path);
  return next;
}

/** A `limit` no read may take: null, or above 200. An absent one is undefined. */
function checkedLimit(value: unknown, path: string, max = LIMIT_MAX): number | undefined {
  if (value === null)
    overLimit(`limit null reads every row; give a limit of at most ${max} and page`, path);
  if (typeof value === "number" && value > max)
    overLimit(`limit ${value} is above ${max}; page with offset`, path);
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function decodeDateOperand(value: unknown): unknown {
  if (typeof value === "string") return decodeIsoDate(value) ?? value;
  if (Array.isArray(value))
    return value.map((item) => (typeof item === "string" ? (decodeIsoDate(item) ?? item) : item));
  return value;
}

/** `where` with its dates decoded, its relation hops counted. `and` and `or` are not hops. */
function prepareWhere(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  where: unknown,
  path: string,
  depth: number,
  cost: RequestCost,
): unknown {
  if (!isRecord(where)) return where;
  return Object.fromEntries(
    Object.entries(where).map(([key, value]) => {
      const at = `${path}.${key}`;
      if ((key === "and" || key === "or") && Array.isArray(value))
        return [
          key,
          value.map((part, index) =>
            prepareWhere(schema, collection, part, `${at}.${index}`, depth, cost),
          ),
        ];
      const relation = own(collection.relations, key);
      const target = relation === undefined ? undefined : own(schema.collections, relation.target);
      if (relation !== undefined && target !== undefined) {
        if (relation.cardinality === "one")
          return [key, prepareWhere(schema, target, value, at, hop(depth, cost, at), cost)];
        if (!isRecord(value)) return [key, value];
        // Each quantifier of a to-many filter is its own subquery, so each is a hop.
        return [
          key,
          Object.fromEntries(
            Object.entries(value).map(([quantifier, child]) => [
              quantifier,
              prepareWhere(
                schema,
                target,
                child,
                `${at}.${quantifier}`,
                hop(depth, cost, `${at}.${quantifier}`),
                cost,
              ),
            ]),
          ),
        ];
      }
      if (own(collection.fields, key)?.kind !== "date") return [key, value];
      // A bare date is `equals` (`validateWhere`, `@karst/db`).
      if (typeof value === "string") return [key, decodeIsoDate(value) ?? value];
      if (!isRecord(value)) return [key, value];
      return [
        key,
        Object.fromEntries(
          Object.entries(value).map(([operator, operand]) => [
            operator,
            operator === "exists" ? operand : decodeDateOperand(operand),
          ]),
        ),
      ];
    }),
  );
}

/**
 * `select` with its nested filters prepared. Each to-many level reads up to its `limit` rows per
 * parent, so the limits along a path multiply; an unstated one is 100.
 */
function prepareSelect(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  select: unknown,
  path: string,
  depth: number,
  rows: number,
  cost: RequestCost,
): unknown {
  if (!isRecord(select)) return select;
  return Object.fromEntries(
    Object.entries(select).map(([key, value]) => {
      const relation = own(collection.relations, key);
      const target = relation === undefined ? undefined : own(schema.collections, relation.target);
      if (relation === undefined || target === undefined) return [key, value];
      const at = `${path}.${key}`;
      const level = hop(depth, cost, at);
      const nested = value === true ? {} : value;
      if (!isRecord(nested)) return [key, value];
      let product = rows;
      if (relation.cardinality === "many") {
        product *= checkedLimit(nested.limit, `${at}.limit`) ?? LIMIT_DEFAULT;
        if (product > ROW_PRODUCT_MAX)
          overLimit(
            `the limits along this select path read up to ${product} rows, more than ${ROW_PRODUCT_MAX}; lower a limit`,
            `${at}.limit`,
          );
      }
      if (value === true) return [key, value];
      return [
        key,
        Object.fromEntries(
          Object.entries(nested).map(([option, member]) => [
            option,
            option === "where"
              ? prepareWhere(schema, target, member, `${at}.where`, level, cost)
              : option === "select"
                ? prepareSelect(schema, target, member, `${at}.select`, level, product, cost)
                : member,
          ]),
        ),
      ];
    }),
  );
}

/** One `data` row with its dates decoded by declared kind, so a date-like text stays text. */
function prepareData(collection: CollectionDefinition, row: unknown): unknown {
  if (!isRecord(row)) return row;
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      own(collection.fields, key)?.kind === "date" && typeof value === "string"
        ? (decodeIsoDate(value) ?? value)
        : value,
    ]),
  );
}

/**
 * An update's one `data` record with its dates decoded. `$inc` refuses KST_PROJECT_CHANGE_INVALID: a person confirms
 * the values written, which an increment computes only at the write.
 */
function prepareUpdateData(collection: CollectionDefinition, data: unknown): unknown {
  if (!isRecord(data)) return data;
  for (const [key, value] of Object.entries(data))
    if (
      own(collection.fields, key)?.kind !== "json" &&
      isRecord(value) &&
      Object.hasOwn(value, "$inc")
    )
      overLimit(
        "$inc is not taken: read the value with data_find and set the new one in data",
        `options.data.${key}`,
      );
  return prepareData(collection, data);
}

/**
 * The one walk over a tool request before capture: dates decoded by declared kind in `where`, nested
 * `select` filters and `data`, and the Request cost limits and the tool's own limits, refused KST_PROJECT_CHANGE_INVALID.
 * It compiles nothing: capture validates what it returns, so an unknown name passes through for
 * capture to refuse as KST_COLLECTION_OPERATION_INVALID with its path.
 */
export function prepareRequest(
  schema: CollectionSchema,
  operation: ProjectRowsOperation,
  request: Readonly<Record<string, unknown>>,
): PreparedProjectRowsRequest {
  for (const key of ["labels", "rollups"])
    if (Object.hasOwn(request, key))
      overLimit(
        `${key} is not taken; select a relation's title, or count with data_count or data_aggregate`,
        `options.${key}`,
      );
  let wholeCells = false;
  let limit: number | undefined;
  const { wholeCells: whole, ...options } = request;
  if (operation === "find") {
    if (whole !== undefined && typeof whole !== "boolean")
      overLimit("wholeCells must be true or false", "options.wholeCells");
    wholeCells = whole === true;
    limit = checkedLimit(
      options.limit,
      "options.limit",
      wholeCells ? WHOLE_CELLS_LIMIT : LIMIT_MAX,
    );
  } else {
    // Every other operation refuses `wholeCells` at capture, as it does any option it lacks.
    if (whole !== undefined) Object.assign(options, { wholeCells: whole });
    if (operation === "distinct" || operation === "aggregate")
      checkedLimit(options.limit, "options.limit");
  }
  const collection =
    typeof options.collection === "string"
      ? own(schema.collections, options.collection)
      : undefined;
  const rows = limit ?? (wholeCells ? WHOLE_CELLS_LIMIT : LIMIT_DEFAULT);
  const cost: RequestCost = { hops: 0 };
  const prepared =
    collection === undefined
      ? options
      : Object.fromEntries(
          Object.entries(options).map(([key, value]) => [
            key,
            key === "where"
              ? prepareWhere(schema, collection, value, "options.where", 0, cost)
              : key === "select" && operation === "find"
                ? prepareSelect(schema, collection, value, "options.select", 0, rows, cost)
                : key === "data" && operation === "createMany" && Array.isArray(value)
                  ? value.map((row) => prepareData(collection, row))
                  : key === "data" && operation === "updateMany"
                    ? prepareUpdateData(collection, value)
                    : value,
          ]),
        );
  if (wholeCells && limit === undefined) prepared.limit = WHOLE_CELLS_LIMIT;
  return Object.freeze({ options: prepared, wholeCells });
}

// ---------------------------------------------------------------------------------------------
// Results

export interface ProjectRowsCutCell {
  /** The row in the result, as `rows.3` or `rows.3.orders.0`. */
  readonly path: string;
  readonly field: string;
  /** The whole cell's UTF-8 bytes; the result keeps its first 1,024. */
  readonly bytes: number;
}

export interface ProjectRowsFound {
  readonly collection: string;
  /** Every row `where` matches, in the same snapshot as `rows`. */
  readonly rowCount: number;
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  /** The `offset` of the next page, or null when `rows` reach the last match. */
  readonly nextOffset: number | null;
  /** Blob fields left out, by path, as `attachment` or `orders.receipt`. */
  readonly omittedFields: readonly string[];
  readonly cutCells: readonly ProjectRowsCutCell[];
}

export interface ProjectRowsCounted {
  readonly collection: string;
  readonly count: number;
}

export interface ProjectRowsDistinct {
  readonly collection: string;
  readonly values: readonly unknown[];
}

export interface ProjectRowsAggregated {
  readonly collection: string;
  readonly rows: readonly Readonly<Record<string, unknown>>[];
}

interface ProjectRowsReads {
  readonly find: ProjectRowsFound;
  readonly count: ProjectRowsCounted;
  readonly distinct: ProjectRowsDistinct;
  readonly aggregate: ProjectRowsAggregated;
}

/** What the tool result encodes, its envelope included. */
const resultBytes = (body: object): number =>
  jsonBytes({ revision: 1, outcome: "fetched", ...body });

/** The nested `select` of one selected relation, or undefined for all of the target's fields. */
function nestedSelect(select: unknown, key: string): unknown {
  const value = isRecord(select) ? select[key] : undefined;
  return isRecord(value) ? value.select : undefined;
}

/** The selected keys of one level: every stored field, or exactly what `select` names. */
function selectedKeys(collection: CollectionDefinition, select: unknown): readonly string[] {
  return isRecord(select) ? Object.keys(select) : Object.keys(collection.fields);
}

/** Blob fields the selection reaches, by path. They are dropped from every row. */
function omittedFields(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  select: unknown,
  prefix: string,
): string[] {
  return selectedKeys(collection, select).flatMap((key) => {
    if (own(collection.fields, key)?.kind === "blob") return [`${prefix}${key}`];
    const relation = own(collection.relations, key);
    const target = relation === undefined ? undefined : own(schema.collections, relation.target);
    return target === undefined
      ? []
      : omittedFields(schema, target, nestedSelect(select, key), `${prefix}${key}.`);
  });
}

/** The cell's bytes when it is text or JSON, else undefined. */
function cellBytes(kind: string | undefined, value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (kind === "text") return typeof value === "string" ? utf8Bytes(value) : undefined;
  if (kind === "json") return jsonBytes(value);
  return undefined;
}

/**
 * One row of plain values walked by the schema: blob fields dropped, and unless `whole`, text and
 * JSON cells past 1,024 bytes cut to their head and named in `cuts`.
 */
function shapeRow(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  select: unknown,
  row: Readonly<Record<string, unknown>>,
  path: string,
  whole: boolean,
  cuts: ProjectRowsCutCell[],
): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(row).flatMap(([key, value]) => {
      const field = own(collection.fields, key);
      if (field?.kind === "blob") return [];
      const relation = own(collection.relations, key);
      const target = relation === undefined ? undefined : own(schema.collections, relation.target);
      if (target !== undefined) {
        const nested = nestedSelect(select, key);
        if (Array.isArray(value))
          return [
            [
              key,
              value.map((child: Readonly<Record<string, unknown>>, index) =>
                shapeRow(schema, target, nested, child, `${path}.${key}.${index}`, whole, cuts),
              ),
            ],
          ];
        return [
          [
            key,
            isRecord(value)
              ? shapeRow(schema, target, nested, value, `${path}.${key}`, whole, cuts)
              : value,
          ],
        ];
      }
      const bytes = whole ? undefined : cellBytes(field?.kind, value);
      if (bytes === undefined || bytes <= PROJECT_ROWS_CELL_MAX_BYTES) return [[key, value]];
      cuts.push(Object.freeze({ path, field: key, bytes }));
      const text = typeof value === "string" ? value : JSON.stringify(value);
      return [[key, utf8Head(text, PROJECT_ROWS_CELL_MAX_BYTES)]];
    }),
  );
}

interface LargestCell {
  /** The field's path, as `pages.body`. */
  readonly field: string;
  readonly bytes: number;
  /** A row holding only this cell, nested as in the result. */
  readonly alone: Readonly<Record<string, unknown>>;
}

/** The largest text or JSON cell of a shaped row, by field path. */
function largestCell(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  row: Readonly<Record<string, unknown>>,
  prefix = "",
): LargestCell | undefined {
  let largest: LargestCell | undefined;
  for (const [key, value] of Object.entries(row)) {
    const relation = own(collection.relations, key);
    const target = relation === undefined ? undefined : own(schema.collections, relation.target);
    let candidates: readonly (LargestCell | undefined)[];
    if (target === undefined) {
      const bytes = cellBytes(own(collection.fields, key)?.kind, value);
      candidates =
        bytes === undefined ? [] : [{ field: `${prefix}${key}`, bytes, alone: { [key]: value } }];
    } else {
      candidates = (Array.isArray(value) ? value : [value]).filter(isRecord).map((child) => {
        const cell = largestCell(schema, target, child, `${prefix}${key}.`);
        return cell === undefined
          ? undefined
          : { ...cell, alone: { [key]: Array.isArray(value) ? [cell.alone] : cell.alone } };
      });
    }
    for (const candidate of candidates)
      if (candidate !== undefined && candidate.bytes > (largest?.bytes ?? -1)) largest = candidate;
  }
  return largest;
}

/** A diagnostic message within its byte bound. */
function boundedMessage(text: string): string {
  return utf8Bytes(text) <= DIAGNOSTIC_MESSAGE_MAX_BYTES
    ? text
    : `${utf8Head(text, DIAGNOSTIC_MESSAGE_MAX_BYTES - 3)}...`;
}

function tooLarge(
  operation: SnapshotCollectionRead,
  collection: string,
  path: string,
  reason: "row-too-large" | "rows-too-large" | "cell-too-large" | "result-too-large",
  message: string,
  params: Readonly<Record<string, unknown>>,
): never {
  throw new ProjectRowsRefusal({
    code: "KST_COLLECTION_OPERATION_INVALID",
    message: boundedMessage(message),
    repair: {
      id: "correct-collection-operation",
      params: { operation, collection, path, reason, ...params },
    },
  });
}

/**
 * Shape a `find`'s rows into its page. `found` always carries each row's `id`, which the size
 * refusals name; `hidesId` drops it from what is returned when `select` left it out.
 */
function shapeFound(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  options: Readonly<Record<string, unknown>>,
  wholeCells: boolean,
  hidesId: boolean,
  found: readonly Readonly<Record<string, unknown>>[],
  rowCount: number,
): ProjectRowsFound {
  const offset = typeof options.offset === "number" ? options.offset : 0;
  const omitted = Object.freeze(omittedFields(schema, collection, options.select, ""));
  const next = (returned: number) => (offset + returned < rowCount ? offset + returned : null);
  const body = (rows: readonly unknown[], cutCells: readonly ProjectRowsCutCell[]) =>
    Object.freeze({
      collection: collection.key,
      rowCount,
      rows: Object.freeze(rows) as ProjectRowsFound["rows"],
      nextOffset: next(rows.length),
      omittedFields: omitted,
      cutCells: Object.freeze(cutCells),
    });
  const idOf = (row: Readonly<Record<string, unknown>>) =>
    typeof row.id === "string" ? { id: row.id } : {};
  const shape = (index: number, whole: boolean, cuts: ProjectRowsCutCell[]) => {
    const shaped = shapeRow(
      schema,
      collection,
      options.select,
      found[index]!,
      `rows.${index}`,
      whole,
      cuts,
    );
    return hidesId
      ? Object.fromEntries(Object.entries(shaped).filter(([key]) => key !== "id"))
      : shaped;
  };
  if (wholeCells) {
    const cuts: ProjectRowsCutCell[] = [];
    const rows = found.map((_, index) => shape(index, true, cuts));
    const result = body(rows, cuts);
    const bytes = resultBytes(result);
    if (bytes <= PROJECT_ROWS_RESULT_MAX_BYTES) return result;
    if (rows.length === 1) {
      // Only a cell that passes the bound by itself, in a row holding nothing else, is unreadable.
      const cell = largestCell(schema, collection, rows[0]!);
      if (cell !== undefined && resultBytes(body([cell.alone], [])) > PROJECT_ROWS_RESULT_MAX_BYTES)
        tooLarge(
          "find",
          collection.key,
          "rows.0",
          "cell-too-large",
          `${cell.field} alone is ${cell.bytes} bytes, over the ${PROJECT_ROWS_RESULT_MAX_BYTES}-byte bound. ` +
            "No call returns that cell whole: say so, and do not overwrite it.",
          { ...idOf(found[0]!), field: cell.field, bytes: cell.bytes },
        );
      tooLarge(
        "find",
        collection.key,
        "rows.0",
        "row-too-large",
        `the row is ${bytes} bytes whole, over the ${PROJECT_ROWS_RESULT_MAX_BYTES}-byte bound` +
          (cell === undefined ? "" : `; its largest cell, ${cell.field}, is ${cell.bytes} bytes`) +
          ". Select fewer fields or relations, or lower a nested limit.",
        { ...idOf(found[0]!), bytes },
      );
    }
    tooLarge(
      "find",
      collection.key,
      "rows",
      "rows-too-large",
      `${rows.length} whole rows are ${bytes} bytes, over the ${PROJECT_ROWS_RESULT_MAX_BYTES}-byte bound; ` +
        `narrow where or lower limit. Bytes per row in order: ${rows.map(jsonBytes).join(", ")}`,
      { rows: rows.length, bytes },
    );
  }
  // The envelope with no rows, and the widest `nextOffset` it could carry.
  let used = resultBytes({ ...body([], []), nextOffset: Number.MAX_SAFE_INTEGER });
  const rows: Readonly<Record<string, unknown>>[] = [];
  const cutCells: ProjectRowsCutCell[] = [];
  for (const [index, row] of found.entries()) {
    const cuts: ProjectRowsCutCell[] = [];
    const shaped = shape(index, false, cuts);
    const added =
      jsonBytes(shaped) +
      (index === 0 ? 0 : 1) +
      cuts.reduce((sum, cut, at) => sum + jsonBytes(cut) + (cutCells.length + at === 0 ? 0 : 1), 0);
    if (used + added > PROJECT_ROWS_RESULT_MAX_BYTES) {
      if (index > 0) break;
      tooLarge(
        "find",
        collection.key,
        "rows.0",
        "row-too-large",
        `the first row alone is ${added} bytes after cutting, over the ${PROJECT_ROWS_RESULT_MAX_BYTES}-byte page; select fewer fields or relations`,
        { ...idOf(row), bytes: added },
      );
    }
    used += added;
    rows.push(shaped);
    cutCells.push(...cuts);
  }
  return body(rows, cutCells);
}

function boundedRead<K extends "distinct" | "aggregate">(
  operation: K,
  body: ProjectRowsReads[K],
): ProjectRowsReads[K] {
  const bytes = resultBytes(body);
  if (bytes > PROJECT_ROWS_RESULT_MAX_BYTES)
    tooLarge(
      operation,
      body.collection,
      operation === "distinct" ? "values" : "rows",
      "result-too-large",
      `the result is ${bytes} bytes, over the ${PROJECT_ROWS_RESULT_MAX_BYTES}-byte bound; narrow where or lower limit`,
      { bytes },
    );
  return body;
}

/**
 * One data tool read in one snapshot: `find` with the same `where`'s `count`, or `count`, `distinct`
 * or `aggregate`. Refusals throw coded errors that {@link projectRowsRefusal} reads; anything else
 * is a system fault.
 */
export async function readProjectServiceRows<K extends SnapshotCollectionRead>(
  port: DatabasePort,
  binding: ProjectServiceRowsBinding,
  operation: K,
  request: Readonly<Record<string, unknown>>,
): Promise<ProjectRowsReads[K]> {
  const { options, wholeCells } = prepareRequest(binding.schema, operation, request);
  // A `find` reads each row's id even when `select` leaves it out: a size refusal names it.
  const hidesId =
    operation === "find" && isRecord(options.select) && !Object.hasOwn(options.select, "id");
  const read = await port.readSnapshot(async (session) => {
    const snapshot = await binding.image.snapshotBinder.bind(session);
    const value = await snapshot.readCollection(
      operation,
      hidesId ? { ...options, select: { ...(options.select as object), id: true } } : options,
    );
    const rowCount =
      operation === "find"
        ? await snapshot.readCollection("count", {
            collection: options.collection,
            ...(Object.hasOwn(options, "where") ? { where: options.where } : {}),
          })
        : undefined;
    return { value: plainValues(value), rowCount };
  });
  // Capture accepted the collection, so it is the schema's.
  const collection = binding.schema.collections[options.collection as string]!;
  switch (operation) {
    case "find":
      return shapeFound(
        binding.schema,
        collection,
        options,
        wholeCells,
        hidesId,
        read.value as readonly Readonly<Record<string, unknown>>[],
        read.rowCount as number,
      ) as ProjectRowsReads[K];
    case "count":
      return Object.freeze({
        collection: collection.key,
        count: read.value as number,
      }) as ProjectRowsReads[K];
    case "distinct":
      return boundedRead(
        "distinct",
        Object.freeze({ collection: collection.key, values: read.value as readonly unknown[] }),
      ) as ProjectRowsReads[K];
    default:
      return boundedRead(
        "aggregate",
        Object.freeze({
          collection: collection.key,
          rows: read.value as ProjectRowsAggregated["rows"],
        }),
      ) as ProjectRowsReads[K];
  }
}

// ---------------------------------------------------------------------------------------------
// Inserts

/**
 * KST_BULK_CREATE_ROWS_INVALID with the row errors that fit the diagnostic's params bound, and how many it left out.
 * Errors stay in input order, so the first invalid rows are the ones named.
 */
function boundedCreateRows(error: unknown): unknown {
  if (!(error instanceof CollectionOperationError) || error.code !== "KST_BULK_CREATE_ROWS_INVALID")
    return error;
  const { collection, errors } = error.repair.params as {
    readonly collection: string;
    readonly errors: readonly unknown[];
  };
  const kept: unknown[] = [];
  for (const entry of errors) {
    const candidate = { reason: "invalid-create-rows", collection, errors: [...kept, entry] };
    if (
      kept.length >= DIAGNOSTIC_ARRAY_MAX_ITEMS ||
      jsonBytes({ ...candidate, omitted: errors.length }) > DIAGNOSTIC_PARAMS_MAX_BYTES
    )
      break;
    kept.push(entry);
  }
  if (kept.length === errors.length) return error;
  return new CollectionOperationError(
    "KST_BULK_CREATE_ROWS_INVALID",
    "invalid-create-rows",
    { collection, errors: kept, omitted: errors.length - kept.length },
    "correct-create-rows",
    error.message,
  );
}

/**
 * Insert `data` into one collection, all or none, through `createMany`'s capture and checks, and
 * return the new ids in input order. Each call mints under its own mutation id, so a repeat adds new
 * rows; a replay's `recordedIds` (the ids the recorded call created, one per row) are written
 * instead, and a count that differs throws with nothing written. A refusal throws a coded error that
 * {@link projectRowsRefusal} reads, with nothing written; {@link ProjectRowsCommitUnproved} means
 * the rows may have committed.
 */
export async function insertProjectServiceRows(
  port: DatabasePort,
  binding: ProjectServiceRowsBinding,
  request: { readonly collection: string; readonly data: readonly unknown[] },
  recordedIds?: readonly string[],
): Promise<readonly string[]> {
  const { options } = prepareRequest(binding.schema, "createMany", request);
  const validateCreate: ValidateCreateRow = (collection, data): CreateRowDiagnostic | undefined => {
    const entity = own(binding.image.projection.validators, collection.entity);
    if (entity === undefined) throw physicalFault("execute", "vehicle-failure");
    const checked = validate(entity, "insert", { ...data });
    if (checked.ok) return undefined;
    const first = checked.diagnostics[0]!;
    if (first.fault !== "user") throw physicalFault("execute", "vehicle-failure");
    const repair = writeValueRepair(entity.name, first);
    return {
      code: first.code,
      fault: "user",
      message: first.message,
      ...(repair === undefined ? {} : { repair }),
    };
  };
  let rows: readonly Readonly<Record<string, unknown>>[];
  let entity: string;
  try {
    const operation = captureCollectionOperation(
      binding.schema,
      "createMany",
      options,
      validateCreate,
    );
    rows = operation.options.data as readonly Readonly<Record<string, unknown>>[];
    entity = binding.schema.collections[operation.collection]!.entity;
  } catch (error) {
    throw boundedCreateRows(error);
  }
  if (recordedIds !== undefined && recordedIds.length !== rows.length)
    throw new Error(
      `a replay sent ${String(recordedIds.length)} recorded row id${recordedIds.length === 1 ? "" : "s"} for ${String(rows.length)} rows; nothing was written`,
    );
  const ids = Object.freeze(recordedIds ?? newRowIds(rows.length));
  const specs: readonly WriteOpSpec[] = rows.map((values, index) => ({
    entity,
    op: "insert",
    targetId: ids[index]!,
    values: values as Record<string, unknown>,
  }));
  const stage = createApplicationWriteStage(port, binding.image);
  let written = false;
  try {
    await createApplicationTransactionRunner(port, binding.image.binder).transaction(
      async (transaction) => {
        const results = await stage.writeRowsIn(transaction, specs);
        if (results.some((result) => result.affectedRows !== 1))
          throw physicalFault("execute", "vehicle-failure");
        written = true;
      },
    );
  } catch (error) {
    if (written) throw new ProjectRowsCommitUnproved(error);
    throw error;
  }
  return ids;
}

/** `count` new row ids under a fresh mutation id: the mint is deterministic, so a reused one would collide. */
function newRowIds(count: number): readonly string[] {
  const mutationId = `project-service-rows:${globalThis.crypto.randomUUID()}`;
  return Array.from({ length: count }, (_, index) => mintRowId(mutationId, index));
}

// ---------------------------------------------------------------------------------------------
// Pinned rows

/**
 * The rows changed between the read a person saw and the write: one is absent or differs. The
 * transaction rolled back, so nothing was written.
 */
export class ProjectRowsChanged extends Error {
  constructor() {
    super("the selected rows changed since they were read; nothing was written");
    this.name = "ProjectRowsChanged";
  }
}

/** What a write's `where` matches now. */
export interface ProjectRowsSelection {
  readonly collection: string;
  readonly entity: string;
  /** Every row `where` matches. */
  readonly count: number;
  /**
   * When `count` is 1 to the limit, those rows whole as stored, every `Date` an ISO string, in `id`
   * order; otherwise empty.
   */
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  /**
   * For `updateMany`, its `data` as the update's validation coerced it, every `Date` an ISO string:
   * the values a confirmed write stores.
   */
  readonly after?: Readonly<Record<string, unknown>>;
}

/**
 * `data` of an `updateMany` checked as the write checks it, with the update's own validation, which
 * checks only the fields present: a wrong type or enum value throws its write code. A `"create"`
 * stamped date refuses, since the write drops it and the preview would show a change it never makes.
 */
function validatedUpdate(
  binding: ProjectServiceRowsBinding,
  collection: CollectionDefinition,
  data: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const stamped = Object.keys(data).find((name) => collection.fields[name]?.stampWhen === "create");
  if (stamped !== undefined)
    throw new ProjectRowsRefusal({
      code: "KST_COLLECTION_OPERATION_INVALID",
      message: `field ${JSON.stringify(stamped)} has stampWhen "create": it holds when the record was created and no update changes it, so leave it out`,
      repair: {
        id: "correct-collection-operation",
        params: {
          operation: "updateMany",
          collection: collection.key,
          path: `options.data.${stamped}`,
          reason: "invalid-value",
        },
      },
    });
  const entity = own(binding.image.projection.validators, collection.entity);
  if (entity === undefined) throw physicalFault("execute", "vehicle-failure");
  const checked = validate(entity, "update", { ...data });
  if (checked.ok) return Object.freeze(plainValues(checked.row) as Record<string, unknown>);
  const first = checked.diagnostics[0]!;
  if (first.fault !== "user") throw physicalFault("execute", "vehicle-failure");
  // The write code's own repair (`writeValueRepair` reads it from its typed table), naming the field.
  const repair = writeValueRepair(entity.name, first);
  throw new ProjectRowsRefusal({
    code: first.code,
    message: first.message,
    ...(repair === undefined
      ? {}
      : {
          repair: {
            id: repair.id,
            params: { ...repair.params, path: `options.data.${repair.params.field}` },
          },
        }),
  });
}

/**
 * Select the rows a write's `where` matches, as `removeMany` or `updateMany` would, without writing:
 * the request is prepared and captured as the operation's, an update's `data` validated as its write
 * would be, then one snapshot counts the matches and, when at most `limit`, reads their ids and those
 * rows whole. Refusals throw coded errors that {@link projectRowsRefusal} reads.
 */
export async function selectProjectServiceRows(
  port: DatabasePort,
  binding: ProjectServiceRowsBinding,
  operation: ProjectRowsWrite,
  request: Readonly<Record<string, unknown>>,
  limit: number,
): Promise<ProjectRowsSelection> {
  const { options } = prepareRequest(binding.schema, operation, request);
  const captured = captureCollectionOperation(binding.schema, operation, options);
  const collection = binding.schema.collections[captured.collection]!;
  const after =
    operation === "updateMany"
      ? validatedUpdate(binding, collection, options.data as Readonly<Record<string, unknown>>)
      : undefined;
  const where = { collection: collection.key, where: options.where };
  return port.readSnapshot(async (session) => {
    const snapshot = await binding.image.snapshotBinder.bind(session);
    const count = (await snapshot.readCollection("count", where)) as number;
    const ids =
      count === 0 || count > limit
        ? []
        : (
            (await snapshot.readCollection("find", {
              ...where,
              select: { id: true },
              limit: limit + 1,
            })) as readonly { readonly id: string }[]
          )
            .map((row) => row.id)
            .sort();
    const rows = await snapshot.selectEntityRows(collection.entity, ids);
    return Object.freeze({
      collection: collection.key,
      entity: collection.entity,
      count,
      rows: Object.freeze(rows.map((row) => plainValues(row) as Readonly<Record<string, unknown>>)),
      ...(after === undefined ? {} : { after }),
    });
  });
}

/**
 * The stored rows of `ids` in one collection, read in one snapshot as {@link selectProjectServiceRows}
 * reads them, in the order of `ids`; an absent id has no row.
 */
export async function readProjectServiceRowsById(
  port: DatabasePort,
  binding: ProjectServiceRowsBinding,
  collection: string,
  ids: readonly string[],
): Promise<readonly Readonly<Record<string, unknown>>[]> {
  const entity = binding.schema.collections[collection]!.entity;
  return port.readSnapshot(async (session) => {
    const snapshot = await binding.image.snapshotBinder.bind(session);
    const rows = await snapshot.selectEntityRows(entity, ids);
    return Object.freeze(rows.map((row) => plainValues(row) as Readonly<Record<string, unknown>>));
  });
}

/** One stored row as a person reviews it before it changes. */
export interface ProjectRowPreview {
  readonly id: string;
  /**
   * Every stored field but `id`. A blob shows as `[file]` or `[file: name]`; a text or JSON cell past
   * 1,024 bytes keeps its head and is named in `cut`.
   */
  readonly cells: Readonly<Record<string, unknown>>;
  readonly cut: readonly { readonly field: string; readonly bytes: number }[];
}

type PreviewCut = { readonly field: string; readonly bytes: number };

/**
 * One stored cell as a person reviews it: a blob as `[file]` or `[file: name]`, and a text or JSON
 * cell past 1,024 bytes as its head, named in `cut`.
 */
function previewCell(
  kind: string | undefined,
  field: string,
  value: unknown,
  cut: PreviewCut[],
): unknown {
  if (kind === "blob")
    return isRecord(value)
      ? typeof value.name === "string"
        ? `[file: ${value.name}]`
        : "[file]"
      : value;
  const bytes = cellBytes(kind, value);
  if (bytes === undefined || bytes <= PROJECT_ROWS_CELL_MAX_BYTES) return value;
  cut.push(Object.freeze({ field, bytes }));
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return utf8Head(text, PROJECT_ROWS_CELL_MAX_BYTES);
}

/** The preview of one row {@link selectProjectServiceRows} read. */
export function previewProjectRow(
  binding: ProjectServiceRowsBinding,
  collection: string,
  row: Readonly<Record<string, unknown>>,
): ProjectRowPreview {
  const fields = binding.schema.collections[collection]!.fields;
  const cut: PreviewCut[] = [];
  const cells = Object.fromEntries(
    Object.entries(row)
      .filter(([key]) => key !== "id")
      .map(([key, value]) => [key, previewCell(own(fields, key)?.kind, key, value, cut)]),
  );
  return Object.freeze({
    id: row.id as string,
    cells: Object.freeze(cells),
    cut: Object.freeze(cut),
  });
}

/** The most characters of a row's label. */
const ROW_LABEL_MAX_CHARACTERS = 120;

/**
 * What tells a stored row apart: its collection's title field, else its first declared text field,
 * at most 120 characters; undefined when that value is null or empty or no such field exists.
 */
function projectRowLabel(
  binding: ProjectServiceRowsBinding,
  collection: string,
  row: Readonly<Record<string, unknown>>,
): string | undefined {
  const definition = binding.schema.collections[collection]!;
  const declared = Object.keys(
    own(binding.image.projection.validators, definition.entity)?.fields ?? {},
  );
  const labelField =
    definition.title ?? declared.find((name) => own(definition.fields, name)?.kind === "text");
  const value = labelField === undefined ? undefined : row[labelField];
  if (value === null || value === undefined || value === "") return undefined;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return Array.from(text).slice(0, ROW_LABEL_MAX_CHARACTERS).join("");
}

/** How a person reads rows' `fields`: each field's label, and the label of each row they reference. */
export interface ProjectRowLabels {
  /** Each field's readable label; a reference's stored key reads without its `Id`. */
  readonly fields: Readonly<Record<string, string>>;
  /**
   * Per reference field, each row id its values hold with that row's label
   * ({@link projectRowLabel}); an id without one is absent.
   */
  readonly references: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/**
 * The labels of `fields` of `collection`, and of the rows the to-one references among them hold in
 * `values`, read in one snapshot per target collection; a dangling id has no label.
 */
export async function labelProjectRows(
  port: DatabasePort,
  binding: ProjectServiceRowsBinding,
  collection: string,
  fields: readonly string[],
  values: readonly Readonly<Record<string, unknown>>[],
): Promise<ProjectRowLabels> {
  const declared =
    own(binding.image.projection.validators, binding.schema.collections[collection]!.entity)
      ?.fields ?? {};
  // A reference field's target collection, by the field.
  const targets = new Map<string, string>();
  for (const field of fields) {
    const type = own(declared, field)?.type;
    if (type?.kind === "reference" && Object.hasOwn(binding.schema.collections, type.entity))
      targets.set(field, type.entity);
  }
  const wanted = new Map<string, Set<string>>();
  for (const [field, target] of targets)
    for (const row of values) {
      const id = row[field];
      if (typeof id !== "string") continue;
      const ids = wanted.get(target) ?? new Set<string>();
      ids.add(id);
      wanted.set(target, ids);
    }
  const labelled = new Map<string, Readonly<Record<string, string>>>();
  for (const [target, ids] of wanted) {
    const labels: Record<string, string> = {};
    for (const row of await readProjectServiceRowsById(port, binding, target, [...ids].sort())) {
      const label = projectRowLabel(binding, target, row);
      if (label !== undefined) labels[row.id as string] = label;
    }
    labelled.set(target, Object.freeze(labels));
  }
  const references: Record<string, Readonly<Record<string, string>>> = {};
  for (const [field, target] of targets) {
    const labels = Object.fromEntries(
      Object.entries(labelled.get(target) ?? {}).filter(([id]) =>
        values.some((row) => row[field] === id),
      ),
    );
    if (Object.keys(labels).length > 0) references[field] = Object.freeze(labels);
  }
  return Object.freeze({
    fields: Object.freeze(
      Object.fromEntries(
        fields.map((field) => [
          field,
          // A reference's stored key (`customerId`) reads as the row it names: "Customer".
          readableLabel(targets.has(field) && field.endsWith("Id") ? field.slice(0, -2) : field),
        ]),
      ),
    ),
    references: Object.freeze(references),
  });
}

/** One stored row as a person reviews a change to `fields` before it is written. */
export interface ProjectRowUpdatePreview {
  readonly id: string;
  /**
   * Tells rows apart: the collection's title field, else its first declared text field, else the id;
   * at most 120 characters.
   */
  readonly label: string;
  /**
   * The stored value of each of `fields` and each `stamped` date, a text or JSON value past 1,024
   * bytes as its head, named in `cut`.
   */
  readonly before: Readonly<Record<string, unknown>>;
  /** The dates the write stores in this row beside `after` ({@link stampedProjectRowUpdate}). */
  readonly stamped: Readonly<Record<string, unknown>>;
  readonly cut: readonly PreviewCut[];
}

/**
 * The preview of a change to `fields` of one row {@link selectProjectServiceRows} read, which also
 * stores its `stamped` dates.
 */
export function previewProjectRowUpdate(
  binding: ProjectServiceRowsBinding,
  collection: string,
  row: Readonly<Record<string, unknown>>,
  fields: readonly string[],
  stamped: Readonly<Record<string, unknown>>,
): ProjectRowUpdatePreview {
  const definition = binding.schema.collections[collection]!;
  const cut: PreviewCut[] = [];
  const before = Object.fromEntries(
    [...new Set([...fields, ...Object.keys(stamped)])].map((field) => [
      field,
      previewCell(own(definition.fields, field)?.kind, field, row[field] ?? null, cut),
    ]),
  );
  return Object.freeze({
    id: row.id as string,
    label: projectRowLabel(binding, collection, row) ?? (row.id as string),
    before: Object.freeze(before),
    stamped,
    cut: Object.freeze(cut),
  });
}

/**
 * Delete exactly `ids` from one collection in one transaction. It first reads and locks each row in
 * `id` order; `matches` sees those rows as {@link readProjectServiceRowsById} returns them and may
 * throw. An absent row, `matches` false, or a delete that removes no row throws
 * {@link ProjectRowsChanged}; any throw rolls every row back. A reference that blocks a delete is the
 * write's coded refusal (KST_REFERENCE_CONSTRAINT_VIOLATED, KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE), and deleting a row releases its blob references,
 * retained fields' included.
 */
export async function removeProjectServiceRows(
  port: DatabasePort,
  binding: ProjectServiceRowsBinding,
  collection: string,
  ids: readonly string[],
  matches: (rows: readonly Readonly<Record<string, unknown>>[]) => boolean,
): Promise<void> {
  const pinned = ids.map((id) => ({ id, values: {} }));
  await writePinnedRows(port, binding, collection, pinned, matches, "delete");
}

/**
 * The dates `collection`'s stamp rules (`stampWhen`) store when `after` is written to `row` (as
 * {@link selectProjectServiceRows} read it), as the collection's `update` decides them, wherever that
 * differs from `after`, or from the row for a date `after` leaves out: null when the watched field
 * leaves its value, the row's own date when it already held the value, else `now`. Dates as ISO
 * strings. {@link updateProjectServiceRows} stores no stamp of its own, so a preview that shows these
 * and writes them shows what the write stores.
 */
export function stampedProjectRowUpdate(
  binding: ProjectServiceRowsBinding,
  collection: string,
  after: Readonly<Record<string, unknown>>,
  row: Readonly<Record<string, unknown>>,
  now: Date,
): Readonly<Record<string, unknown>> {
  const definition = binding.schema.collections[collection]!;
  const written = collectionStampedUpdate(
    definition,
    prepareData(definition, after) as Readonly<Record<string, unknown>>,
    row,
    now,
  );
  const stamped: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(definition.fields)) {
    if (field.stampWhen === undefined) continue;
    const kept = row[name] ?? null;
    const value = !Object.hasOwn(written, name)
      ? kept
      : written[name] instanceof Date
        ? written[name].toISOString()
        : written[name];
    if (value !== (Object.hasOwn(after, name) ? after[name] : kept)) stamped[name] = value;
  }
  return Object.freeze(stamped);
}

/**
 * Write each pinned row's `after` to exactly its row of one collection in one transaction, as
 * {@link removeProjectServiceRows} deletes them: each row read and locked in `id` order, `matches`
 * asked, then one update per row that must change it, else {@link ProjectRowsChanged}; any throw rolls
 * every row back. `after` holds dates as ISO strings, decoded here by declared kind, and is stored as
 * given: no stamp rule runs, so a caller includes the dates {@link stampedProjectRowUpdate} names. A
 * unique or reference rule the change breaks is the write's coded refusal (KST_UNIQUE_FIELD_CONFLICT,
 * KST_REFERENCE_CONSTRAINT_VIOLATED). Fields left out keep their values, a blob's reference included.
 * The write records a row fact, so open pages refresh by poll.
 */
export async function updateProjectServiceRows(
  port: DatabasePort,
  binding: ProjectServiceRowsBinding,
  collection: string,
  rows: readonly { readonly id: string; readonly after: Readonly<Record<string, unknown>> }[],
  matches: (rows: readonly Readonly<Record<string, unknown>>[]) => boolean,
): Promise<void> {
  const definition = binding.schema.collections[collection]!;
  const pinned = rows.map(({ id, after }) => ({
    id,
    values: prepareData(definition, after) as Record<string, unknown>,
  }));
  await writePinnedRows(port, binding, collection, pinned, matches, "update");
}

async function writePinnedRows(
  port: DatabasePort,
  binding: ProjectServiceRowsBinding,
  collection: string,
  pinned: readonly { readonly id: string; readonly values: Record<string, unknown> }[],
  matches: (rows: readonly Readonly<Record<string, unknown>>[]) => boolean,
  op: "delete" | "update",
): Promise<void> {
  const entity = binding.schema.collections[collection]!.entity;
  const ordered = [...pinned].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const stage = createApplicationWriteStage(port, binding.image);
  await createApplicationTransactionRunner(port, binding.image.binder).transaction(
    async (transaction) => {
      const rows: Readonly<Record<string, unknown>>[] = [];
      for (const { id } of ordered) {
        const row = await transaction.project.selectByIdForUpdate(entity, id);
        if (row === undefined) throw new ProjectRowsChanged();
        rows.push(plainValues(row) as Readonly<Record<string, unknown>>);
      }
      if (!matches(rows)) throw new ProjectRowsChanged();
      const results = await stage.writeRowsIn(
        transaction,
        ordered.map(({ id, values }) => ({ entity, op, targetId: id, values: { ...values } })),
      );
      // writeRowsIn accepts a write that matched no row.
      if (results.some((result) => result.affectedRows !== 1)) throw new ProjectRowsChanged();
    },
  );
}
