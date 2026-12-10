import { isAssemblyRecordV1 } from "./assembly-record";
import {
  catalogRecordDigestOfTextV1,
  catalogRecordRowV1,
  catalogRecordTextV1,
  type CatalogRecordRowV1,
  type CatalogRecordV1,
} from "./catalog-record";
import { isInstanceRecordV1, isJsonObject } from "./instance-record";
import type { JsonValue } from "./json-value";

/**
 * `karst.records.json`: the records an owner's source names, keyed by digest without its `r:`
 * prefix. Outside Karst, source plus this file is the unit that stands on its own.
 */
export const CATALOG_RECORDS_FILE_NAME_V1 = "karst.records.json";
export const CATALOG_RECORDS_FILE_SCHEMA_V1 = "karst.records.v1";

/** Why `splitCatalogRecordsFileV1` refused a file. */
export type CatalogRecordsFileFaultV1 =
  | "invalid-json"
  | "shape"
  | "schema"
  | "record"
  | "digest-mismatch"
  | "not-canonical";

export type CatalogRecordsFileSplitV1 =
  | { readonly ok: true; readonly rows: readonly CatalogRecordRowV1[] }
  | { readonly ok: false; readonly fault: CatalogRecordsFileFaultV1; readonly detail: string };

/** JSON with two-space indentation and sorted keys at every level (code-unit order). */
function pretty(value: JsonValue, pad: string): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const inner = `${pad}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return `[\n${value.map((item) => inner + pretty(item, inner)).join(",\n")}\n${pad}]`;
  }
  const record = value as Readonly<Record<string, JsonValue>>;
  const keys = Object.keys(record).sort();
  if (keys.length === 0) return "{}";
  return `{\n${keys
    .map((key) => `${inner}${JSON.stringify(key)}: ${pretty(record[key]!, inner)}`)
    .join(",\n")}\n${pad}}`;
}

/** The file text holding exactly `records`; the caller passes the set its source names. */
export function joinCatalogRecordsFileV1(
  records: Iterable<CatalogRecordV1 | CatalogRecordRowV1>,
): string {
  const byKey = new Map<string, JsonValue>();
  for (const entry of records) {
    const row = "digest" in entry && "text" in entry ? entry : catalogRecordRowV1(entry);
    byKey.set(row.digest.slice(2), JSON.parse(row.text) as JsonValue);
  }
  return `${pretty({ records: Object.fromEntries(byKey), schema: CATALOG_RECORDS_FILE_SCHEMA_V1 }, "")}\n`;
}

/**
 * The store rows of a records file, sorted by digest. Refuses invalid JSON, any other shape or
 * schema, an entry that is not a valid instance or assembly record, a key that is not the digest of
 * its record, and any text `joinCatalogRecordsFileV1` would not print byte for byte.
 */
export function splitCatalogRecordsFileV1(text: string): CatalogRecordsFileSplitV1 {
  const refuse = (fault: CatalogRecordsFileFaultV1, detail: string): CatalogRecordsFileSplitV1 => ({
    ok: false,
    fault,
    detail,
  });
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return refuse("invalid-json", "the records file is not JSON");
  }
  if (
    !isJsonObject(value) ||
    Object.keys(value).length !== 2 ||
    !isJsonObject(value.records) ||
    !Object.hasOwn(value, "schema")
  )
    return refuse("shape", 'the records file is not exactly {"records": {...}, "schema": ...}');
  if (value.schema !== CATALOG_RECORDS_FILE_SCHEMA_V1)
    return refuse("schema", `the records file schema is not ${CATALOG_RECORDS_FILE_SCHEMA_V1}`);
  const rows: CatalogRecordRowV1[] = [];
  for (const [key, record] of Object.entries(value.records)) {
    if (!isInstanceRecordV1(record) && !isAssemblyRecordV1(record))
      return refuse("record", `entry ${key} is not a valid instance or assembly record`);
    const recordText = catalogRecordTextV1(record);
    const digest = catalogRecordDigestOfTextV1(recordText);
    if (digest !== `r:${key}`)
      return refuse("digest-mismatch", `entry ${key} holds a record whose digest is ${digest}`);
    rows.push({ digest, text: recordText });
  }
  rows.sort((left, right) => (left.digest < right.digest ? -1 : 1));
  if (joinCatalogRecordsFileV1(rows) !== text)
    return refuse("not-canonical", "the records file is not in its canonical form");
  return { ok: true, rows };
}
