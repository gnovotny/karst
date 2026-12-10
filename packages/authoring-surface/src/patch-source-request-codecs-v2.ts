import { isPortableLogicalPath } from "@karst/nf-transform/style-dependency";

import { PATCH_LIMITS_V1 } from "./agent-protocol-patch.js";

const UTF8 = new TextEncoder();

export interface SelectedReadSourceArgumentsV2 {
  readonly selections: readonly [
    {
      readonly path: string;
      readonly startLine?: number;
      readonly lineCount?: number;
    },
    ...{
      readonly path: string;
      readonly startLine?: number;
      readonly lineCount?: number;
    }[],
  ];
}

export interface SelectedSearchSourceArgumentsV2 {
  readonly query: string;
  readonly pathPrefix?: string;
  readonly limit?: number;
}

function record(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
  at: string,
) {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  ) {
    throw new TypeError(`${at} must be a plain object`);
  }
  const row = value as Record<string, unknown>;
  const keys = Reflect.ownKeys(row);
  const allowed = new Set([...required, ...optional]);
  if (
    keys.some((key) => typeof key !== "string" || !allowed.has(key)) ||
    required.some((key) => !Object.hasOwn(row, key))
  ) {
    throw new TypeError(`${at} has missing or extra fields`);
  }
  return row;
}

function string(value: unknown, at: string, maximumBytes: number): string {
  if (typeof value !== "string") throw new TypeError(`${at} must be a bounded string`);
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff)
        throw new TypeError(`${at} contains an unpaired surrogate`);
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new TypeError(`${at} contains an unpaired surrogate`);
    }
  }
  if (UTF8.encode(value).byteLength > maximumBytes) {
    throw new TypeError(`${at} must be a bounded string`);
  }
  return value;
}

function positiveInteger(value: unknown, at: string, maximum?: number): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    (maximum !== undefined && value > maximum)
  ) {
    throw new TypeError(`${at} must be a bounded positive integer`);
  }
  return value;
}

function path(value: unknown, at: string): string {
  const selected = string(value, at, PATCH_LIMITS_V1.pathUtf8Bytes);
  if (!isPortableLogicalPath(selected)) throw new TypeError(`${at} is not a portable source path`);
  return selected;
}

function pathPrefix(value: unknown, at: string): string {
  const selected = string(value, at, PATCH_LIMITS_V1.pathUtf8Bytes);
  if (selected === "") return selected;
  const withoutSlash = selected.endsWith("/") ? selected.slice(0, -1) : selected;
  if (!isPortableLogicalPath(withoutSlash) || selected.includes("//")) {
    throw new TypeError(`${at} is not a portable source path prefix`);
  }
  return selected;
}

/** Own a closed read selection for use by observation and typed read repairs. */
export function ownSelectedReadSourceArgumentsV2(value: unknown): SelectedReadSourceArgumentsV2 {
  const row = record(value, ["selections"], [], "source_read arguments");
  if (
    !Array.isArray(row.selections) ||
    row.selections.length < 1 ||
    row.selections.length > PATCH_LIMITS_V1.readSelections
  ) {
    throw new TypeError("source_read arguments.selections is invalid");
  }
  const selections = row.selections.map((value, index) => {
    const item = record(
      value,
      ["path"],
      ["startLine", "lineCount"],
      `source_read arguments.selections[${index}]`,
    );
    return Object.freeze({
      path: path(item.path, `source_read arguments.selections[${index}].path`),
      ...(item.startLine === undefined
        ? {}
        : {
            startLine: positiveInteger(
              item.startLine,
              `source_read arguments.selections[${index}].startLine`,
            ),
          }),
      ...(item.lineCount === undefined
        ? {}
        : {
            lineCount: positiveInteger(
              item.lineCount,
              `source_read arguments.selections[${index}].lineCount`,
              PATCH_LIMITS_V1.readMaximumLineCount,
            ),
          }),
    });
  });
  return Object.freeze({
    selections: Object.freeze(selections) as SelectedReadSourceArgumentsV2["selections"],
  });
}

/** Own a closed literal search for use by observation and typed read repairs. */
export function ownSelectedSearchSourceArgumentsV2(
  value: unknown,
): SelectedSearchSourceArgumentsV2 {
  const row = record(value, ["query"], ["pathPrefix", "limit"], "source_search arguments");
  const query = string(
    row.query,
    "source_search arguments.query",
    PATCH_LIMITS_V1.searchQueryUtf8Bytes,
  );
  if (query.length === 0 || query.includes("\n") || query.includes("\r")) {
    throw new TypeError("source_search arguments.query is invalid");
  }
  return Object.freeze({
    query,
    ...(row.pathPrefix === undefined
      ? {}
      : {
          pathPrefix: pathPrefix(row.pathPrefix, "source_search arguments.pathPrefix"),
        }),
    ...(row.limit === undefined
      ? {}
      : {
          limit: positiveInteger(
            row.limit,
            "source_search arguments.limit",
            PATCH_LIMITS_V1.searchMaximumLimit,
          ),
        }),
  });
}

/**
 * The closed-request primitives, exported under explicit names so the
 * revision-3 request codecs decode the same shapes rather than restating them.
 * Revision 3 adds one optional `view` member and changes nothing else about a
 * selection, filter or limit.
 */
export {
  record as ownExactRequestRecordV2,
  string as ownBoundedRequestStringV2,
  positiveInteger as ownBoundedPositiveIntegerV2,
  pathPrefix as ownSourcePathPrefixV2,
};
