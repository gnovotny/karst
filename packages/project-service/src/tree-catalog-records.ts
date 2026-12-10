/**
 * The records file of a tree read without history (catalog records design 3.7): a folder opened
 * with no history splits it into the fresh store, and `karst types` and portable-eject admission
 * resolve the tree's markers against it.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CATALOG_RECORDS_FILE_NAME_V1,
  IrError,
  splitCatalogRecordsFileV1,
  type CatalogRecordRowV1,
  type CatalogRecordV1,
} from "@karst/nf-core";

/**
 * The store rows of the tree's `karst.records.json`; none when it has no such file, so every
 * marker then refuses `unknown-record`. A file `split` refuses throws KST_TEMPLATE_INSTANCE_MARKER_INVALID (`malformed`).
 */
export async function readTreeCatalogRecordRowsV1(
  root: string,
): Promise<readonly CatalogRecordRowV1[]> {
  let text: string;
  try {
    text = await readFile(join(root, CATALOG_RECORDS_FILE_NAME_V1), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const split = splitCatalogRecordsFileV1(text);
  if (!split.ok)
    throw new IrError(
      "KST_TEMPLATE_INSTANCE_MARKER_INVALID",
      `${CATALOG_RECORDS_FILE_NAME_V1} is malformed (${split.fault}): ${split.detail}`,
    );
  return split.rows;
}

/** The records of the tree's `karst.records.json`, by digest (`readTreeCatalogRecordRowsV1`). */
export async function readTreeCatalogRecordsV1(
  root: string,
): Promise<ReadonlyMap<string, CatalogRecordV1>> {
  return new Map(
    (await readTreeCatalogRecordRowsV1(root)).map(
      (row) => [row.digest, JSON.parse(row.text) as CatalogRecordV1] as const,
    ),
  );
}
