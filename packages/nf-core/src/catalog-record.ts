import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { isAssemblyRecordV1, type AssemblyRecordV1 } from "./assembly-record";
import {
  canonicalInstanceJsonV1,
  isInstanceRecordV1,
  type InstanceRecordV1,
} from "./instance-record";
import type { JsonValue } from "./json-value";
import { IrError } from "./node";

/**
 * Catalog records out of source text: a root or assembly marker names its record by id and by
 * digest, and the record body lives in the owner's content-addressed record store.
 */
export type CatalogRecordV1 = InstanceRecordV1 | AssemblyRecordV1;

/** Domain separator of the record digest. */
export const CATALOG_RECORD_DOMAIN_V2 = "catalog-record-v2";

/** `r:` plus 32 hex digits. */
export const isCatalogRecordDigestV1 = (value: string): boolean => isCanonicalId("r:", value);

/** The stored bytes of a record, as text: its canonical JSON, `id` included. */
export const catalogRecordTextV1 = (record: CatalogRecordV1): string =>
  canonicalInstanceJsonV1(record as unknown as JsonValue);

/** The digest of a record's stored text. A store recomputes it on every write and read. */
export const catalogRecordDigestOfTextV1 = (text: string): string =>
  hashCanonicalId("r:", new TextEncoder().encode(`${CATALOG_RECORD_DOMAIN_V2}\0${text}`));

export const catalogRecordDigestV1 = (record: CatalogRecordV1): string =>
  catalogRecordDigestOfTextV1(catalogRecordTextV1(record));

/**
 * Digest to record, backed by the owner's record store. Returns the parsed record value, or
 * `undefined` when no stored record has the digest; the lift checks the value's shape and id.
 * Synchronous: callers prefetch the digests a text names (`catalogRecordDigestsInTextV1`).
 */
export type CatalogRecordResolverV1 = (digest: string) => unknown;

/** The resolver of text Karst synthesizes, which names no record: every digest is unknown. */
export const NO_CATALOG_RECORDS_V1: CatalogRecordResolverV1 = () => undefined;

/** A root marker's body (without comment delimiters): `@template-instance i:<key> r:<digest>`. */
export const instanceMarkerBodyV1 = (id: string, digest: string): string =>
  `@template-instance ${id} ${digest}`;

/** An assembly marker's body (without comment delimiters): `@assembly a:<key> r:<digest>`. */
export const assemblyMarkerBodyV1 = (id: string, digest: string): string =>
  `@assembly ${id} ${digest}`;

/** A root marker body on one line, as the printer writes it and the prefetch scan finds it; anything else, the old inline JSON form included, is malformed. */
export const INSTANCE_MARKER_BODY_V1 =
  /^@template-instance[ \t]+(i:[a-z0-9]+)[ \t]+(r:[0-9a-f]{32})$/u;

/** An assembly marker body; anything else, the old inline JSON form included, is malformed. */
export const ASSEMBLY_MARKER_BODY_V1 = /^@assembly[ \t]+(a:[a-z0-9]+)[ \t]+(r:[0-9a-f]{32})$/u;

const markerDigests =
  /@(?:template-instance|assembly)[ \t]+[ai]:[a-z0-9]+[ \t]+(r:[0-9a-f]{32})\b/gu;

/** Every record digest a source text's root and assembly markers name, deduplicated. A prefetch scan, not a parse. */
export function catalogRecordDigestsInTextV1(text: string): readonly string[] {
  if (!text.includes("r:")) return [];
  const digests = new Set<string>();
  for (const match of text.matchAll(markerDigests)) digests.add(match[1]!);
  return [...digests];
}

/**
 * The root and assembly markers of `text` that name record `id`, in text order: each one's offset
 * and digest. A scan, not a parse: a consumer that needs a record's fields reads them by digest.
 */
export function catalogRecordMarkersNamingV1(
  text: string,
  id: string,
): readonly { readonly index: number; readonly digest: string }[] {
  if (!/^[ai]:[a-z0-9]+$/u.test(id) || !text.includes(id)) return [];
  const pattern = new RegExp(
    `@(?:template-instance|assembly)[ \\t]+${id}[ \\t]+(r:[0-9a-f]{32})\\b`,
    "gu",
  );
  return [...text.matchAll(pattern)].map((match) => ({ index: match.index, digest: match[1]! }));
}

/** Every record digest the markers of `texts` name, deduplicated across them: one batched read's keys. */
export function catalogRecordDigestsInTextsV1(texts: Iterable<string>): readonly string[] {
  const digests = new Set<string>();
  for (const text of texts)
    for (const digest of catalogRecordDigestsInTextV1(text)) digests.add(digest);
  return [...digests];
}

/** One record store row: the digest and the stored text it hashes to. */
export interface CatalogRecordRowV1 {
  readonly digest: string;
  readonly text: string;
}

const isCatalogRecordV1 = (value: unknown): value is CatalogRecordV1 =>
  isInstanceRecordV1(value) || isAssemblyRecordV1(value);

/** A store row for a well-formed record; anything else throws, so no store holds a record the lift would refuse. */
export function catalogRecordRowV1(record: CatalogRecordV1): CatalogRecordRowV1 {
  if (!isCatalogRecordV1(record))
    throw new IrError("KST_TEMPLATE_INSTANCE_MARKER_INVALID", "malformed catalog record");
  const text = catalogRecordTextV1(record);
  return { digest: catalogRecordDigestOfTextV1(text), text };
}

/**
 * The record a store row's text holds, or `undefined` unless the text is the canonical JSON of a
 * well-formed instance or assembly record. Stores check it on write, so every stored digest is the
 * one the printer writes for the record.
 */
export function catalogRecordOfTextV1(text: string): CatalogRecordV1 | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  return isCatalogRecordV1(value) && catalogRecordTextV1(value) === text ? value : undefined;
}
