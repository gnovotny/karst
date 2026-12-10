/**
 * Write before naming (catalog records design 3.3): every async path that returns printed text
 * naming catalog records stores them first, in the text's owner's store, whatever its mode. The
 * records come from the NF of the modules the path printed; the synchronous record builders never
 * write.
 */
import {
  catalogRecordTextV1,
  type CatalogRecordRowV1,
  type CatalogRecordV1,
  type NormNode,
} from "@karst/nf-core";
import { catalogRecordsOfModulesV1 } from "@karst/nf-transform";
import type { AcceptedProjectHistory } from "@karst/authoring/project-session";

import type { ProgramMaterialV1 } from "./program-assembly.js";
import type { ProgramStore } from "./program-store.js";

/** The NF of each module an applied NF batch printed: the modules whose text it returns. */
export const changedModulesV1 = (outcome: {
  readonly changed: readonly { readonly file: { readonly nf: NormNode } }[];
}): readonly NormNode[] => outcome.changed.map((module) => module.file.nf);

function rowsOf(
  records: ReadonlyMap<string, CatalogRecordV1>,
  stored: ReadonlyMap<string, unknown> = new Map(),
): CatalogRecordRowV1[] {
  const rows: CatalogRecordRowV1[] = [];
  for (const [digest, record] of records)
    if (!stored.has(digest)) rows.push({ digest, text: catalogRecordTextV1(record) });
  return rows;
}

/** Store the records `modules` name that the project history lacks, in one write. */
export async function writeProjectCatalogRecordsV1(
  history: Pick<AcceptedProjectHistory, "readCatalogRecords" | "writeCatalogRecords">,
  modules: Iterable<NormNode>,
): Promise<void> {
  const records = catalogRecordsOfModulesV1(modules);
  if (records.size === 0) return;
  const rows = rowsOf(records, history.readCatalogRecords([...records.keys()]));
  if (rows.length > 0) await history.writeCatalogRecords(rows);
}

/** Store the records `modules` name in a program's store, which skips the digests it holds. */
export async function writeProgramCatalogRecordsV1(
  store: Pick<ProgramStore<ProgramMaterialV1>, "writeCatalogRecords">,
  modules: Iterable<NormNode>,
): Promise<void> {
  const rows = rowsOf(catalogRecordsOfModulesV1(modules));
  if (rows.length > 0) await store.writeCatalogRecords(rows);
}
