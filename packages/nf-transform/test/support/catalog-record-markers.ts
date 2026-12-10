/** Converts inline catalog records in test source to one-line markers naming them by digest. */
import {
  assemblyMarkerBodyV1,
  catalogRecordDigestV1,
  instanceMarkerBodyV1,
  type CatalogRecordV1,
} from "@karst/nf-core";

/** The opening of an inline record comment, as the inline-record lift accepted it. */
const INLINE_RECORD_OPENING = /\/\*\*\s*(?:\*\s*)?@(template-instance|assembly)\s+\{/gu;

/**
 * Replace each inline `/** @template-instance {...} *\/` and `/** @assembly {...} *\/` record,
 * multi-line or single-line, with `/** @template-instance <id> <digest> *\/` or
 * `/** @assembly <id> <digest> *\/` at the same place, and return the records by digest. A comment
 * whose body is not a JSON object with a string `id` is left as it is.
 */
export function inlineRecordsToMarkersV1(text: string): {
  readonly text: string;
  readonly records: Map<string, CatalogRecordV1>;
} {
  const records = new Map<string, CatalogRecordV1>();
  let out = "";
  let at = 0;
  for (const match of text.matchAll(INLINE_RECORD_OPENING)) {
    const start = match.index;
    if (start < at) continue;
    const end = text.indexOf("*/", start + match[0].length);
    if (end < 0) break;
    // The comment body without delimiters and line prefixes, as the inline-record lift read it.
    const body = text
      .slice(start + 3, end)
      .replace(/(^|[\r\n])[ \t]*\*[ \t]?/gu, "$1")
      .trim();
    const tag = match[1]!;
    let record: unknown;
    try {
      record = JSON.parse(body.slice(tag.length + 1));
    } catch {
      continue;
    }
    if (typeof record !== "object" || record === null || Array.isArray(record)) continue;
    const id = (record as { id?: unknown }).id;
    if (typeof id !== "string") continue;
    const digest = catalogRecordDigestV1(record as CatalogRecordV1);
    records.set(digest, record as CatalogRecordV1);
    const marker =
      tag === "assembly" ? assemblyMarkerBodyV1(id, digest) : instanceMarkerBodyV1(id, digest);
    out += `${text.slice(at, start)}/** ${marker} */`;
    at = end + 2;
  }
  return { text: out + text.slice(at), records };
}
