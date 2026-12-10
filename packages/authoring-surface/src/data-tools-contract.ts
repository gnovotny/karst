/**
 * The data tools (`data_find`, `data_count`, `data_distinct`, `data_aggregate`, `data_schema`,
 * `data_create`, `data_update`, `data_remove`): request shapes, result shapes and the builders a
 * host answers with. `data_update` and `data_remove` answer with the database cleanup hold's
 * `DatabaseCleanupResultV1`.
 *
 * This layer checks only JSON shape. A read's options pass through untouched: their meaning
 * (limits, `wholeCells`, request cost, dates, which options exist) is `@karst/app-host`'s, which
 * refuses with KST_PROJECT_CHANGE_INVALID or KST_COLLECTION_OPERATION_INVALID as coded errors. The handler turns a coded throw into a
 * `refused` result carrying that diagnostic.
 */
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";

import { codedDiagnosticFrom, serveRegisteredDiagnosticV1 } from "./final-authoring-surface.js";
import { fieldText } from "./prompt-fragment.js";

/** A JSON value as a tool request or result carries it. */
export type DataJsonV1 =
  | null
  | boolean
  | number
  | string
  | readonly DataJsonV1[]
  | { readonly [key: string]: DataJsonV1 };
export type DataRowV1 = { readonly [key: string]: DataJsonV1 };

/** The collection operation a read tool runs. */
export type DataReadOperationV1 = "find" | "count" | "distinct" | "aggregate";
export const DATA_READ_TOOLS_V1 = Object.freeze({
  data_find: "find",
  data_count: "count",
  data_distinct: "distinct",
  data_aggregate: "aggregate",
} as const satisfies Record<string, DataReadOperationV1>);
export type DataReadToolV1 = keyof typeof DATA_READ_TOOLS_V1;

/**
 * One read: `options` is the tool's arguments as sent, `collection` and the operation's options,
 * the same object the operation takes.
 */
export interface DataReadRequestV1 {
  readonly operation: DataReadOperationV1;
  readonly options: Readonly<{ collection: string } & Record<string, DataJsonV1>>;
}
/** No collection lists the saved collections. */
export interface DataSchemaRequestV1 {
  readonly collection?: string;
}
export interface DataCreateRequestV1 {
  readonly collection: string;
  readonly data: readonly [DataRowV1, ...DataRowV1[]];
}

/**
 * data_remove's request: `collection` and `removeMany`'s options as sent, `where` selecting the
 * rows. The hold owner validates them as the operation does.
 */
export type DataRemoveRequestV1 = Readonly<{ collection: string } & Record<string, DataJsonV1>>;

/**
 * data_update's request: `collection` and `updateMany`'s options as sent, `where` selecting the rows
 * and `data` the one record applied to all of them. The hold owner validates them as the operation
 * does.
 */
export type DataUpdateRequestV1 = Readonly<
  { collection: string; data: DataRowV1 } & Record<string, DataJsonV1>
>;

export const DATA_CREATE_LIMITS_V1 = Object.freeze({
  /** As the catalog's CSV import. */
  rows: 500,
  /** UTF-8 bytes of `data` as JSON, as a source edit's limit. */
  bytes: 2_097_152,
});

export type DataToolRefusedResultV1 = {
  readonly revision: 1;
  readonly outcome: "refused";
  readonly diagnostics: readonly [GateDiagnostic, ...GateDiagnostic[]];
  /** A data_create's reading of its rows (KST_RELATION_NAME_AS_STORED_KEY), on its refusal too. */
  readonly notices?: readonly [GateDiagnostic, ...GateDiagnostic[]];
};

/** A cell cut to fit: `path` locates the row or related object holding it (`[3]`, `[3].customer`). */
export interface DataCutCellV1 {
  readonly path: string;
  readonly field: string;
  readonly bytes: number;
}
export interface DataFindResultV1 {
  readonly revision: 1;
  readonly outcome: "fetched";
  readonly collection: string;
  /** Every row the `where` matches, not only this page's. */
  readonly rowCount: number;
  readonly rows: readonly DataRowV1[];
  /** The `offset` of the next page, or null when this page ends the matches. */
  readonly nextOffset: number | null;
  readonly omittedFields: readonly string[];
  readonly cutCells: readonly DataCutCellV1[];
}
export interface DataCountResultV1 {
  readonly revision: 1;
  readonly outcome: "fetched";
  readonly collection: string;
  readonly count: number;
}
export interface DataDistinctResultV1 {
  readonly revision: 1;
  readonly outcome: "fetched";
  readonly collection: string;
  readonly values: readonly DataJsonV1[];
}
export interface DataAggregateResultV1 {
  readonly revision: 1;
  readonly outcome: "fetched";
  readonly collection: string;
  readonly rows: readonly DataRowV1[];
}
export type DataFetchedResultV1 =
  | DataFindResultV1
  | DataCountResultV1
  | DataDistinctResultV1
  | DataAggregateResultV1;
export type DataReadResultV1 = DataFetchedResultV1 | DataToolRefusedResultV1;

export type DataFieldTypeV1 =
  | "id"
  | "text"
  | "number"
  | "boolean"
  | "date"
  | "blob"
  | "json"
  | "enum"
  | "relationship";
/** One stored field. `key` is the name the other data tools take; a relationship's is its stored key. */
export interface DataSchemaFieldV1 {
  readonly key: string;
  readonly type: DataFieldTypeV1;
  readonly required: boolean;
  readonly unique: boolean;
  /** A date default is an ISO-8601 string, the form data_create takes. */
  readonly default?: DataJsonV1;
  readonly enumValues?: readonly string[];
  /**
   * An enum holding a set of its values: data_create and data_update take an array of them, and
   * `where` takes `includes`, `includes_any` and `exists`.
   */
  readonly multiple?: true;
  /** The referenced collection of a relationship. */
  readonly target?: string;
  /** The relation name a relationship's stored key belongs to, as `where` and `select` name it. */
  readonly relation?: string;
  /**
   * A date's stamp rule: `"create"`, a create sets it and no update changes it; else every write
   * sets it while this one field holds this value, and empties it otherwise.
   */
  readonly stampWhen?: Readonly<Record<string, string | boolean>> | "create";
}
export interface DataSchemaCollectionV1 {
  readonly name: string;
  /** The declared title field. */
  readonly title?: string;
  readonly fieldCount: number;
}
export interface DataSchemaCollectionsResultV1 {
  readonly revision: 1;
  readonly outcome: "described";
  readonly collections: readonly DataSchemaCollectionV1[];
}
export interface DataSchemaFieldsResultV1 {
  readonly revision: 1;
  readonly outcome: "described";
  readonly collection: string;
  readonly fields: readonly DataSchemaFieldV1[];
}
export type DataSchemaResultV1 =
  | DataSchemaCollectionsResultV1
  | DataSchemaFieldsResultV1
  | DataToolRefusedResultV1;

export interface DataCreatedResultV1 {
  readonly revision: 1;
  readonly outcome: "created";
  readonly collection: string;
  /** The new rows' ids, in input order. */
  readonly ids: readonly string[];
  /** What the write took in its one reading: KST_RELATION_NAME_AS_STORED_KEY. */
  readonly notices?: readonly [GateDiagnostic, ...GateDiagnostic[]];
}
/** A system fault after the write began: the commit is not proved either way (KST_DATA_CREATE_OUTCOME_UNKNOWN). */
export interface DataCreateUncertainResultV1 {
  readonly revision: 1;
  readonly outcome: "uncertain";
  readonly collection: string;
  readonly diagnostics: readonly [GateDiagnostic, ...GateDiagnostic[]];
  /** What the write took in its one reading: KST_RELATION_NAME_AS_STORED_KEY. */
  readonly notices?: readonly [GateDiagnostic, ...GateDiagnostic[]];
}
export type DataCreateResultV1 =
  | DataCreatedResultV1
  | DataCreateUncertainResultV1
  | DataToolRefusedResultV1;

// ---------------------------------------------------------------------------------------------
// Requests

const COLLECTION_INPUT = Object.freeze({
  type: "string",
  minLength: 1,
  description: fieldText("data-collection"),
});
const WHERE_INPUT = Object.freeze({
  type: "object",
  description: fieldText("data-find-where"),
});
/** The aggregate-style reads take data_find's `where`; data_find's schema states it once. */
const WHERE_AS_FIND_INPUT = Object.freeze({
  type: "object",
  description: fieldText("data-where-as-find"),
});
const SORT_INPUT = Object.freeze({
  type: "array",
  items: Object.freeze({ type: "object" }),
  description: fieldText("data-find-sort"),
});
const LIMIT_INPUT = Object.freeze({ type: "integer", description: fieldText("data-limit") });

/**
 * The request arms the read tools advertise. They state no value limits and no
 * `additionalProperties: false`: the operation owns its options and refuses them with its own codes.
 */
export const DATA_READ_INPUT_SCHEMAS_V1 = Object.freeze({
  data_find: Object.freeze({
    type: "object",
    properties: Object.freeze({
      collection: COLLECTION_INPUT,
      where: WHERE_INPUT,
      sort: SORT_INPUT,
      limit: LIMIT_INPUT,
      offset: Object.freeze({ type: "integer" }),
      select: Object.freeze({
        type: "object",
        description: fieldText("data-find-select"),
      }),
      wholeCells: Object.freeze({
        type: "boolean",
        description: fieldText("data-whole-cells"),
      }),
    }),
    required: Object.freeze(["collection"]),
  }),
  data_count: Object.freeze({
    type: "object",
    properties: Object.freeze({ collection: COLLECTION_INPUT, where: WHERE_AS_FIND_INPUT }),
    required: Object.freeze(["collection"]),
  }),
  data_distinct: Object.freeze({
    type: "object",
    properties: Object.freeze({
      collection: COLLECTION_INPUT,
      field: Object.freeze({
        type: "string",
        description: fieldText("data-distinct-field"),
      }),
      where: WHERE_AS_FIND_INPUT,
      sort: Object.freeze({ type: "string", enum: Object.freeze(["asc", "desc"]) }),
      limit: LIMIT_INPUT,
    }),
    required: Object.freeze(["collection", "field"]),
  }),
  data_aggregate: Object.freeze({
    type: "object",
    properties: Object.freeze({
      collection: COLLECTION_INPUT,
      measures: Object.freeze({
        type: "object",
        description: fieldText("data-measures"),
      }),
      groupBy: Object.freeze({
        type: "array",
        items: Object.freeze({ type: "string" }),
        description: fieldText("data-group-by"),
      }),
      where: WHERE_AS_FIND_INPUT,
      sort: Object.freeze({
        ...SORT_INPUT,
        description: fieldText("data-aggregate-sort"),
      }),
      limit: LIMIT_INPUT,
    }),
    required: Object.freeze(["collection", "measures"]),
  }),
});

export const DATA_SCHEMA_INPUT_SCHEMA_V1 = Object.freeze({
  type: "object",
  properties: Object.freeze({
    collection: Object.freeze({
      type: "string",
      minLength: 1,
      description: fieldText("data-schema-collection"),
    }),
  }),
  additionalProperties: false,
});

/** Its row limits are the handler's (KST_PROJECT_CHANGE_INVALID), so both transports refuse them alike. */
export const DATA_CREATE_INPUT_SCHEMA_V1 = Object.freeze({
  type: "object",
  properties: Object.freeze({
    collection: COLLECTION_INPUT,
    data: Object.freeze({
      type: "array",
      items: Object.freeze({ type: "object" }),
      description: fieldText("data-create-rows", {
        dataCreateRows: String(DATA_CREATE_LIMITS_V1.rows),
      }),
    }),
  }),
  required: Object.freeze(["collection", "data"]),
  additionalProperties: false,
});

/** As the read tools': `removeMany`'s other options reach the operation, which refuses them. */
export const DATA_REMOVE_INPUT_SCHEMA_V1 = Object.freeze({
  type: "object",
  properties: Object.freeze({
    collection: COLLECTION_INPUT,
    where: Object.freeze({
      type: "object",
      description: fieldText("data-remove-where"),
    }),
  }),
  required: Object.freeze(["collection", "where"]),
});

/** As data_remove's, with `updateMany`'s one `data` record. */
export const DATA_UPDATE_INPUT_SCHEMA_V1 = Object.freeze({
  type: "object",
  properties: Object.freeze({
    collection: COLLECTION_INPUT,
    where: Object.freeze({
      type: "object",
      description: fieldText("data-update-where"),
    }),
    data: Object.freeze({
      type: "object",
      description: fieldText("data-update-record"),
    }),
  }),
  required: Object.freeze(["collection", "where", "data"]),
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function collectionName(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${at}.collection must be a non-empty string`);
  return value;
}

/** Throws unless `value` is JSON: plain objects, arrays, finite numbers, strings, booleans, null. */
function assertJson(value: unknown, at: string): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (Number.isFinite(value)) return;
    throw new TypeError(`${at} is not a finite number`);
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertJson(item, `${at}[${index}]`));
    return;
  }
  if (!isPlainObject(value)) throw new TypeError(`${at} is not a JSON value`);
  for (const [key, item] of Object.entries(value)) assertJson(item, `${at}.${key}`);
}

/** The request of one read tool. Only `collection` is checked; the rest is the operation's. */
export function ownDataReadRequestV1(tool: DataReadToolV1, args: unknown): DataReadRequestV1 {
  const at = `${tool} request`;
  if (!isPlainObject(args)) throw new TypeError(`${at} must be an object`);
  collectionName(args.collection, at);
  assertJson(args, at);
  return Object.freeze({
    operation: DATA_READ_TOOLS_V1[tool],
    options: args as DataReadRequestV1["options"],
  });
}

export function ownDataSchemaRequestV1(args: unknown): DataSchemaRequestV1 {
  const at = "data_schema request";
  if (!isPlainObject(args)) throw new TypeError(`${at} must be an object`);
  const extra = Object.keys(args).filter((key) => key !== "collection");
  if (extra.length > 0) throw new TypeError(`${at} has unknown field ${extra[0]}`);
  return Object.freeze(
    args.collection === undefined ? {} : { collection: collectionName(args.collection, at) },
  );
}

/** At most `DATA_CREATE_LIMITS_V1` rows and bytes: the Pi bridge drops schema limits. */
export function ownDataCreateRequestV1(args: unknown): DataCreateRequestV1 {
  const at = "data_create request";
  if (!isPlainObject(args)) throw new TypeError(`${at} must be an object`);
  const extra = Object.keys(args).filter((key) => key !== "collection" && key !== "data");
  if (extra.length > 0) throw new TypeError(`${at} has unknown field ${extra[0]}`);
  const collection = collectionName(args.collection, at);
  const data = args.data;
  if (!Array.isArray(data) || data.length === 0)
    throw new TypeError(`${at}.data must be a non-empty array of rows`);
  if (data.length > DATA_CREATE_LIMITS_V1.rows)
    throw new TypeError(
      `${at}.data has ${data.length} rows; at most ${DATA_CREATE_LIMITS_V1.rows} per call`,
    );
  data.forEach((row, index) => {
    if (!isPlainObject(row)) throw new TypeError(`${at}.data[${index}] must be an object`);
    assertJson(row, `${at}.data[${index}]`);
  });
  const bytes = new TextEncoder().encode(JSON.stringify(data)).byteLength;
  if (bytes > DATA_CREATE_LIMITS_V1.bytes)
    throw new TypeError(
      `${at}.data is ${bytes} bytes; at most ${DATA_CREATE_LIMITS_V1.bytes} per call`,
    );
  return Object.freeze({ collection, data: data as unknown as DataCreateRequestV1["data"] });
}

/**
 * data_remove's request. Only `collection` and JSON are checked here; `where` is the operation's. An
 * `id` key refuses, since `where` names rows.
 */
export function ownDataRemoveRequestV1(args: unknown): DataRemoveRequestV1 {
  const at = "data_remove request";
  if (!isPlainObject(args)) throw new TypeError(`${at} must be an object`);
  if (Object.hasOwn(args, "id"))
    throw new TypeError(`${at} takes no id: select named rows with where: {id: {in: [...]}}`);
  collectionName(args.collection, at);
  assertJson(args, at);
  return Object.freeze({ ...(args as DataRemoveRequestV1) });
}

/**
 * data_update's request. Only `collection`, `data` being one object, and JSON are checked here;
 * `where` and `data`'s fields are the operation's. An `id` key refuses, since `where` names rows.
 */
export function ownDataUpdateRequestV1(args: unknown): DataUpdateRequestV1 {
  const at = "data_update request";
  if (!isPlainObject(args)) throw new TypeError(`${at} must be an object`);
  if (Object.hasOwn(args, "id"))
    throw new TypeError(`${at} takes no id: select named rows with where: {id: {in: [...]}}`);
  collectionName(args.collection, at);
  if (!isPlainObject(args.data))
    throw new TypeError(
      `${at}.data must be one object applied to every selected row; rows needing different values take separate calls`,
    );
  assertJson(args, at);
  return Object.freeze({ ...(args as DataUpdateRequestV1) });
}

/** The bytes of saved collection names an unknown-collection message lists before it counts the rest. */
const LISTED_COLLECTIONS_MAX_BYTES = 360;

/**
 * Why `collection` is not a saved collection, whether absent or only in a draft, with the saved
 * ones listed up to a byte bound.
 */
export function dataUnknownCollectionMessageV1(
  collection: string,
  saved: readonly string[],
): string {
  const listed: string[] = [];
  for (const name of saved) {
    if (
      new TextEncoder().encode(JSON.stringify([...listed, name])).byteLength >
      LISTED_COLLECTIONS_MAX_BYTES
    )
      break;
    listed.push(name);
  }
  const rest = saved.length - listed.length;
  const roster =
    saved.length === 0
      ? "There are no saved collections."
      : `Saved collections: ${listed.join(", ")}${rest === 0 ? "" : `, and ${rest} more`}.`;
  return `"${collection.slice(0, 128)}" is not a collection of the saved revision. ${roster} A collection in an unsaved draft does not count: save it first.`;
}

// ---------------------------------------------------------------------------------------------
// Builders

export function dataFindResultV1(
  body: Omit<DataFindResultV1, "revision" | "outcome">,
): DataFindResultV1 {
  return Object.freeze({ revision: 1, outcome: "fetched", ...body });
}
export function dataCountResultV1(
  body: Omit<DataCountResultV1, "revision" | "outcome">,
): DataCountResultV1 {
  return Object.freeze({ revision: 1, outcome: "fetched", ...body });
}
export function dataDistinctResultV1(
  body: Omit<DataDistinctResultV1, "revision" | "outcome">,
): DataDistinctResultV1 {
  return Object.freeze({ revision: 1, outcome: "fetched", ...body });
}
export function dataAggregateResultV1(
  body: Omit<DataAggregateResultV1, "revision" | "outcome">,
): DataAggregateResultV1 {
  return Object.freeze({ revision: 1, outcome: "fetched", ...body });
}
export function dataSchemaCollectionsResultV1(
  collections: readonly DataSchemaCollectionV1[],
): DataSchemaCollectionsResultV1 {
  return Object.freeze({ revision: 1, outcome: "described", collections });
}
export function dataSchemaFieldsResultV1(
  collection: string,
  fields: readonly DataSchemaFieldV1[],
): DataSchemaFieldsResultV1 {
  return Object.freeze({ revision: 1, outcome: "described", collection, fields });
}
export function dataCreatedResultV1(
  collection: string,
  ids: readonly string[],
  notices: readonly GateDiagnostic[] = [],
): DataCreatedResultV1 {
  return Object.freeze({
    revision: 1,
    outcome: "created",
    collection,
    ids: Object.freeze([...ids]),
    ...servedNotices(notices),
  });
}

/** A data_create refusal with what the write took in its one reading, when it took any. */
export function dataCreateRefusedResultV1(
  refusal: DataToolRefusedResultV1,
  notices: readonly GateDiagnostic[],
): DataToolRefusedResultV1 {
  return notices.length === 0 ? refusal : Object.freeze({ ...refusal, ...servedNotices(notices) });
}

/**
 * One relation name a data tool read as its relationship's stored key (`tool` as `toolId`), and
 * the request parts it was read in.
 */
export interface DataRelationKeyV1 {
  readonly from: string;
  readonly to: string;
  readonly at: readonly ("data" | "where")[];
}

/** The longest `where` a no-match notice quotes whole; a longer one is cut there. */
const NO_MATCH_WHERE_MAX_CHARS = 200;

/** KST_DATA_CHANGE_NO_MATCH: `where` selected no row of `collection`, so `tool` changed nothing. */
export function dataChangeNoMatchNoticeV1(
  tool: "data_update" | "data_remove",
  collection: string,
  where: unknown,
): GateDiagnostic {
  const quoted = JSON.stringify(where ?? {});
  const shown =
    quoted.length <= NO_MATCH_WHERE_MAX_CHARS
      ? quoted
      : `${quoted.slice(0, NO_MATCH_WHERE_MAX_CHARS)}…`;
  return Object.freeze({
    code: "KST_DATA_CHANGE_NO_MATCH",
    fault: "user",
    message: `No row of ${collection} matched where ${shown}; nothing was ${tool === "data_update" ? "changed" : "deleted"}. Check the where values with data_find.`,
    params: Object.freeze({ tool, collection }),
  });
}

/**
 * KST_RELATION_NAME_AS_STORED_KEY: `tool` named relationships of `collection` by relation name
 * where their stored keys belong, and read each value under its stored key.
 */
export function relationNameAsStoredKeyNoticeV1(
  tool: "data_create" | "data_update",
  collection: string,
  keys: readonly [DataRelationKeyV1, ...DataRelationKeyV1[]],
): GateDiagnostic {
  // data_create has only `data`, so only an update names where each name was read.
  const read = keys
    .map(({ from, to, at }) =>
      tool === "data_create" ? `${from} as ${to}` : `${from} as ${to} in ${at.join(" and ")}`,
    )
    .join(", ");
  const stored = keys.map(({ to }) => to).join(", ");
  // One wording for every outcome: a create's refusal or uncertain answer carries it too.
  return Object.freeze({
    code: "KST_RELATION_NAME_AS_STORED_KEY",
    fault: "user",
    message: `${tool} on ${collection} read ${read}; this result is for that reading. Next time send ${stored}, as data_schema lists.`,
    params: Object.freeze({
      tool,
      collection,
      keys: Object.freeze(
        keys.map(({ from, to, at }) => Object.freeze({ from, to, at: Object.freeze([...at]) })),
      ),
    }),
  });
}

function refused(diagnostic: GateDiagnostic): DataToolRefusedResultV1 {
  return Object.freeze({
    revision: 1,
    outcome: "refused",
    diagnostics: Object.freeze([serveRegisteredDiagnosticV1(diagnostic)] as const),
  });
}

/** A refusal from a thrown error: a coded one keeps its diagnostic, any other is KST_INTERNAL_FAULT. */
export function dataToolRefusedResultV1(error: unknown, tool: string): DataToolRefusedResultV1 {
  return refused(codedDiagnosticFrom(error, tool));
}

/** Why the fence found no application to read or write. */
export type DataToolFenceReasonV1 = "revision-not-active" | "no-application";

/** KST_DATA_TOOL_APP_UNAVAILABLE: the saved revision is not the active one, or no application runs. Nothing was read or written. */
export function dataToolFenceRefusedResultV1(
  reason: DataToolFenceReasonV1,
): DataToolRefusedResultV1 {
  return refused({
    code: "KST_DATA_TOOL_APP_UNAVAILABLE",
    fault: "user",
    message:
      reason === "revision-not-active"
        ? "The saved revision is not active yet, so its collections cannot be read or written. Retry after it is delivered."
        : "No saved application runs a database here. Save source that declares the collection, then retry once it is delivered.",
    repair: Object.freeze({ id: "retry-after", params: Object.freeze({ reason }) }),
  });
}

/** KST_DATA_CREATE_OUTCOME_UNKNOWN: a system fault after the write began left its commit unproved. */
export function dataCreateUncertainResultV1(
  collection: string,
  cause: string,
  notices: readonly GateDiagnostic[] = [],
): DataCreateUncertainResultV1 {
  return Object.freeze({
    revision: 1,
    outcome: "uncertain",
    collection,
    ...servedNotices(notices),
    diagnostics: Object.freeze([
      serveRegisteredDiagnosticV1({
        code: "KST_DATA_CREATE_OUTCOME_UNKNOWN",
        fault: "system",
        message: `data_create on ${collection} ended without proof of whether its rows were saved (${cause}). Check with data_find before retrying: a repeat after a commit adds the rows again.`,
        repair: Object.freeze({
          id: "report-system-fault",
          params: Object.freeze({ reason: "commit-unproved", collection }),
        }),
      }),
    ] as const),
  });
}

// ---------------------------------------------------------------------------------------------
// Owning a host's answer

function exactKeys(value: unknown, keys: readonly string[], at: string): Record<string, unknown> {
  if (!isPlainObject(value)) throw new TypeError(`${at} must be an object`);
  const own = Object.keys(value);
  if (own.length !== keys.length || keys.some((key) => !Object.hasOwn(value, key)))
    throw new TypeError(`${at} has fields ${own.join(", ")}; expected ${keys.join(", ")}`);
  return value;
}

function count(value: unknown, at: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new TypeError(`${at} must be a non-negative integer`);
  return value;
}

function textList(value: unknown, at: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item === ""))
    throw new TypeError(`${at} must be a list of non-empty strings`);
  return value as readonly string[];
}

function rowList(value: unknown, at: string): readonly DataRowV1[] {
  if (!Array.isArray(value)) throw new TypeError(`${at} must be an array`);
  value.forEach((row, index) => {
    if (!isPlainObject(row)) throw new TypeError(`${at}[${index}] must be an object`);
    assertJson(row, `${at}[${index}]`);
  });
  return value as readonly DataRowV1[];
}

function ownDiagnostics(
  value: unknown,
  at: string,
): readonly [GateDiagnostic, ...GateDiagnostic[]] {
  if (!Array.isArray(value) || value.length === 0)
    throw new TypeError(`${at} must hold at least one diagnostic`);
  return Object.freeze(value.map(serveRegisteredDiagnosticV1)) as unknown as readonly [
    GateDiagnostic,
    ...GateDiagnostic[],
  ];
}

/** `notices` served, as a result's optional field: absent when there is none. */
function servedNotices(notices: readonly GateDiagnostic[]): {
  readonly notices?: readonly [GateDiagnostic, ...GateDiagnostic[]];
} {
  return notices.length === 0
    ? {}
    : {
        notices: Object.freeze(notices.map(serveRegisteredDiagnosticV1)) as unknown as readonly [
          GateDiagnostic,
          ...GateDiagnostic[],
        ],
      };
}

/** A data_create result's `notices`: only KST_RELATION_NAME_AS_STORED_KEY. */
function ownCreateNotices(row: Record<string, unknown>, at: string): readonly GateDiagnostic[] {
  if (!Object.hasOwn(row, "notices")) return [];
  const notices = ownDiagnostics(row.notices, `${at}.notices`);
  if (notices.some((notice) => notice.code !== "KST_RELATION_NAME_AS_STORED_KEY"))
    throw new TypeError(`${at}.notices holds a code that is no data_create notice`);
  return notices;
}

/** A refusal; only a data_create's (`noticed`) may carry `notices`. */
function ownRefused(
  value: Record<string, unknown>,
  at: string,
  noticed = false,
): DataToolRefusedResultV1 {
  const extra = noticed && Object.hasOwn(value, "notices") ? ["notices"] : [];
  const row = exactKeys(value, ["revision", "outcome", "diagnostics", ...extra], at);
  return Object.freeze({
    revision: 1,
    outcome: "refused",
    diagnostics: ownDiagnostics(row.diagnostics, `${at}.diagnostics`),
    ...(noticed ? servedNotices(ownCreateNotices(row, at)) : {}),
  });
}

function sameCollection(value: unknown, expected: string, at: string): string {
  if (value !== expected) throw new TypeError(`${at}.collection is not ${expected}`);
  return expected;
}

/**
 * Own a read's answer against its request. Rows must be JSON: a value left as a `Date` would reach
 * the model as `{}`.
 */
export function ownDataReadResultV1(request: DataReadRequestV1, value: unknown): DataReadResultV1 {
  const at = `data ${request.operation} result`;
  if (!isPlainObject(value) || value.revision !== 1) throw new TypeError(`${at} is invalid`);
  if (value.outcome === "refused") return ownRefused(value, at);
  if (value.outcome !== "fetched") throw new TypeError(`${at}.outcome is invalid`);
  const collection = request.options.collection;
  switch (request.operation) {
    case "find": {
      const row = exactKeys(
        value,
        [
          "revision",
          "outcome",
          "collection",
          "rowCount",
          "rows",
          "nextOffset",
          "omittedFields",
          "cutCells",
        ],
        at,
      );
      if (!Array.isArray(row.cutCells)) throw new TypeError(`${at}.cutCells must be an array`);
      return dataFindResultV1({
        collection: sameCollection(row.collection, collection, at),
        rowCount: count(row.rowCount, `${at}.rowCount`),
        rows: rowList(row.rows, `${at}.rows`),
        nextOffset: row.nextOffset === null ? null : count(row.nextOffset, `${at}.nextOffset`),
        omittedFields: textList(row.omittedFields, `${at}.omittedFields`),
        cutCells: row.cutCells.map((cell, index) => {
          const owned = exactKeys(cell, ["path", "field", "bytes"], `${at}.cutCells[${index}]`);
          if (typeof owned.path !== "string" || typeof owned.field !== "string")
            throw new TypeError(`${at}.cutCells[${index}] is invalid`);
          return Object.freeze({
            path: owned.path,
            field: owned.field,
            bytes: count(owned.bytes, `${at}.cutCells[${index}].bytes`),
          });
        }),
      });
    }
    case "count": {
      const row = exactKeys(value, ["revision", "outcome", "collection", "count"], at);
      return dataCountResultV1({
        collection: sameCollection(row.collection, collection, at),
        count: count(row.count, `${at}.count`),
      });
    }
    case "distinct": {
      const row = exactKeys(value, ["revision", "outcome", "collection", "values"], at);
      if (!Array.isArray(row.values)) throw new TypeError(`${at}.values must be an array`);
      assertJson(row.values, `${at}.values`);
      return dataDistinctResultV1({
        collection: sameCollection(row.collection, collection, at),
        values: row.values as readonly DataJsonV1[],
      });
    }
    case "aggregate": {
      const row = exactKeys(value, ["revision", "outcome", "collection", "rows"], at);
      return dataAggregateResultV1({
        collection: sameCollection(row.collection, collection, at),
        rows: rowList(row.rows, `${at}.rows`),
      });
    }
  }
}

const FIELD_TYPES: ReadonlySet<string> = new Set<DataFieldTypeV1>([
  "id",
  "text",
  "number",
  "boolean",
  "date",
  "blob",
  "json",
  "enum",
  "relationship",
]);

function ownField(value: unknown, at: string): DataSchemaFieldV1 {
  if (!isPlainObject(value)) throw new TypeError(`${at} must be an object`);
  const allowed = new Set([
    "key",
    "type",
    "required",
    "unique",
    "default",
    "enumValues",
    "multiple",
    "target",
    "relation",
    "stampWhen",
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key)))
    throw new TypeError(`${at} has an unknown field`);
  if (
    typeof value.key !== "string" ||
    value.key === "" ||
    typeof value.type !== "string" ||
    !FIELD_TYPES.has(value.type) ||
    typeof value.required !== "boolean" ||
    typeof value.unique !== "boolean"
  )
    throw new TypeError(`${at} is invalid`);
  if (value.default !== undefined) assertJson(value.default, `${at}.default`);
  if (value.enumValues !== undefined) textList(value.enumValues, `${at}.enumValues`);
  if (value.multiple !== undefined && (value.multiple !== true || value.type !== "enum"))
    throw new TypeError(`${at}.multiple is invalid`);
  for (const key of ["target", "relation"] as const)
    if (value[key] !== undefined && (typeof value[key] !== "string" || value[key] === ""))
      throw new TypeError(`${at}.${key} is invalid`);
  if (
    value.stampWhen !== undefined &&
    value.stampWhen !== "create" &&
    (!isPlainObject(value.stampWhen) ||
      Object.keys(value.stampWhen).length !== 1 ||
      !Object.values(value.stampWhen).every(
        (reached) => typeof reached === "string" || typeof reached === "boolean",
      ))
  )
    throw new TypeError(`${at}.stampWhen is invalid`);
  return value as unknown as DataSchemaFieldV1;
}

export function ownDataSchemaResultV1(
  request: DataSchemaRequestV1,
  value: unknown,
): DataSchemaResultV1 {
  const at = "data_schema result";
  if (!isPlainObject(value) || value.revision !== 1) throw new TypeError(`${at} is invalid`);
  if (value.outcome === "refused") return ownRefused(value, at);
  if (value.outcome !== "described") throw new TypeError(`${at}.outcome is invalid`);
  if (request.collection === undefined) {
    const row = exactKeys(value, ["revision", "outcome", "collections"], at);
    if (!Array.isArray(row.collections)) throw new TypeError(`${at}.collections must be an array`);
    return dataSchemaCollectionsResultV1(
      Object.freeze(
        row.collections.map((item, index) => {
          const entry = `${at}.collections[${index}]`;
          if (!isPlainObject(item)) throw new TypeError(`${entry} must be an object`);
          const owned = exactKeys(
            item,
            item.title === undefined ? ["name", "fieldCount"] : ["name", "title", "fieldCount"],
            entry,
          );
          if (typeof owned.name !== "string" || owned.name === "")
            throw new TypeError(`${entry}.name is invalid`);
          if (owned.title !== undefined && typeof owned.title !== "string")
            throw new TypeError(`${entry}.title is invalid`);
          return Object.freeze({
            name: owned.name,
            ...(owned.title === undefined ? {} : { title: owned.title as string }),
            fieldCount: count(owned.fieldCount, `${entry}.fieldCount`),
          });
        }),
      ),
    );
  }
  const row = exactKeys(value, ["revision", "outcome", "collection", "fields"], at);
  if (!Array.isArray(row.fields)) throw new TypeError(`${at}.fields must be an array`);
  return dataSchemaFieldsResultV1(
    sameCollection(row.collection, request.collection, at),
    Object.freeze(row.fields.map((field, index) => ownField(field, `${at}.fields[${index}]`))),
  );
}

/** Own data_create's answer; `created` must name one id per requested row. */
export function ownDataCreateResultV1(
  request: DataCreateRequestV1,
  value: unknown,
): DataCreateResultV1 {
  const at = "data_create result";
  if (!isPlainObject(value) || value.revision !== 1) throw new TypeError(`${at} is invalid`);
  if (value.outcome === "refused") return ownRefused(value, at, true);
  const noticed = Object.hasOwn(value, "notices") ? ["notices"] : [];
  if (value.outcome === "uncertain") {
    const row = exactKeys(
      value,
      ["revision", "outcome", "collection", "diagnostics", ...noticed],
      at,
    );
    return Object.freeze({
      revision: 1,
      outcome: "uncertain",
      collection: sameCollection(row.collection, request.collection, at),
      diagnostics: ownDiagnostics(row.diagnostics, `${at}.diagnostics`),
      ...servedNotices(ownCreateNotices(row, at)),
    });
  }
  if (value.outcome !== "created") throw new TypeError(`${at}.outcome is invalid`);
  const row = exactKeys(value, ["revision", "outcome", "collection", "ids", ...noticed], at);
  const ids = textList(row.ids, `${at}.ids`);
  if (ids.length !== request.data.length)
    throw new TypeError(`${at} has ${ids.length} ids for ${request.data.length} rows`);
  return dataCreatedResultV1(
    sameCollection(row.collection, request.collection, at),
    ids,
    ownCreateNotices(row, at),
  );
}
