/** Catalog records as NF holds them: an `Instance` or `Assembly` node's atoms, named in text by digest. */
import {
  assemblyRecordFromNodeV1,
  assemblyRecordNodeV1,
  catalogRecordDigestV1,
  instanceMetadataV1,
  instanceRecordFromNodeV1,
  moduleStatements,
  type CatalogRecordV1,
  type NormNode,
  type NormNodeOf,
} from "@karst/nf-core";
import { Instance } from "@karst/nf-core/nodes";

export type CatalogRecordNodeV1 = NormNodeOf<"Instance" | "Assembly">;

/**
 * The record a node's atoms hold. Lifting a record and converting its atoms back yields the same
 * canonical JSON, so an unchanged node prints the digest its marker named.
 */
export const catalogRecordOfNodeV1 = (node: CatalogRecordNodeV1): CatalogRecordV1 =>
  Instance.is(node)
    ? instanceRecordFromNodeV1(node)
    : assemblyRecordFromNodeV1(node as NormNodeOf<"Assembly">);

/**
 * Digests by NF content id. An `Instance` or `Assembly` node's id hashes its atoms, which hold the
 * whole record, so equal ids mean equal records. Keying by id rather than by node object lets a
 * reparse of an unchanged module (every code edit) print its markers without re-canonicalizing and
 * rehashing the records. Records are immutable; one short entry per distinct record seen.
 */
const digests = new Map<string, string>();

export function catalogRecordDigestOfNodeV1(node: CatalogRecordNodeV1): string {
  let digest = digests.get(node.id);
  if (digest === undefined) {
    digest = catalogRecordDigestV1(catalogRecordOfNodeV1(node));
    digests.set(node.id, digest);
  }
  return digest;
}

/** Every record the modules' root and assembly markers would name, by digest. */
export function catalogRecordsOfModulesV1(
  modules: Iterable<NormNode>,
): ReadonlyMap<string, CatalogRecordV1> {
  const records = new Map<string, CatalogRecordV1>();
  const add = (node: CatalogRecordNodeV1): void => {
    const digest = catalogRecordDigestOfNodeV1(node);
    if (!records.has(digest)) records.set(digest, catalogRecordOfNodeV1(node));
  };
  for (const module of modules) {
    for (const statement of moduleStatements(module)) {
      const marker = instanceMetadataV1(statement);
      if (marker !== undefined && Instance.is(marker)) add(marker);
    }
    const assembly = assemblyRecordNodeV1(module);
    if (assembly !== undefined) add(assembly as CatalogRecordNodeV1);
  }
  return records;
}
