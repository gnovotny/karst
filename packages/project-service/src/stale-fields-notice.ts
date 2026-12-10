/**
 * KST_TEMPLATE_STALE_FIELDS_DROPPED: a saved write updated an assembly or template instance whose
 * recorded field lists still named fields the collection no longer declares, as after a source
 * edit removed them from the declaration. Such an entry names nothing, so leaving it out is the
 * one reading: the write left it out of each list it kept from the record and saved. One notice
 * per entry and collection names the fields and the lists; its repair carries each list's dropped
 * entries as recorded, so a rename can restore their labels and headers.
 *
 * Pure over the entry outcomes the write already holds (`stale`, from `blueprintDeclaredParamsV1`
 * and `libraryRecordedSchemaFillsRefreshedV1`).
 */
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { ApplicationBatchEntryOutcomeV1 } from "./application-write.js";
import type { CatalogRestoredFieldsRowV1, CatalogStaleFieldsV1 } from "./catalog-instance.js";

const englishList = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The lists of one assembly or instance: `parameter fields of assembly a:x`, `askFields of template instance i:x`. */
function listsOf(id: string, addresses: readonly string[]): string {
  const params = addresses.flatMap((address) =>
    address.startsWith("params.") ? [address.slice("params.".length)] : [],
  );
  if (params.length > 0)
    return `${params.length === 1 ? "parameter" : "parameters"} ${englishList(params)} of assembly ${id}`;
  return `${englishList(addresses)} of template instance ${id}`;
}

/** One notice per saved entry of `entries` and collection whose recorded lists it left undeclared fields out of. */
export function staleFieldsNoticesV1(
  entries: readonly ApplicationBatchEntryOutcomeV1[],
): readonly GateDiagnostic[] {
  return entries.flatMap((entry) => {
    const byCollection = new Map<string, CatalogStaleFieldsV1[]>();
    for (const row of entry.stale ?? [])
      byCollection.set(row.collection, [...(byCollection.get(row.collection) ?? []), row]);
    return [...byCollection].map(([collection, rows]): GateDiagnostic => {
      const fields = [...new Set(rows.flatMap((row) => row.fields))];
      const ids = [...new Set(rows.map((row) => row.id))];
      const lists = ids
        .map((id) =>
          listsOf(
            id,
            rows.filter((row) => row.id === id).map((row) => row.address),
          ),
        )
        .join("; ");
      const one = fields.length === 1;
      return {
        code: "KST_TEMPLATE_STALE_FIELDS_DROPPED",
        fault: "user",
        message: [
          `Saved. Collection ${collection} no longer declares ${englishList(fields)}, so this write left ${one ? "it" : "them"} out of the lists that still named ${one ? "it" : "them"}: ${lists}.`,
          `The pages no longer show ${englishList(fields)}; the database keeps ${one ? "its" : "their"} stored values. ${one ? `If ${fields[0]} was renamed, add the new name` : "If one of them was renamed, add its new name"} to each list that should show it.`,
        ].join("\n"),
        repair: { id: "check-dropped-fields", params: { lists: rows } },
      };
    });
  });
}

/**
 * KST_TEMPLATE_REMOVED_FIELDS_RESTORED: one notice per saved entry of `entries` whose update put
 * back fields a source edit had removed from a collection's declaration, which the write lists
 * again (`restored`, from `blueprintDeclaredParamsV1`): the write names them, so that is the one
 * reading, and the declaration's other hand edits stay.
 */
export function restoredFieldsNoticesV1(
  entries: readonly ApplicationBatchEntryOutcomeV1[],
): readonly GateDiagnostic[] {
  return entries.flatMap((entry) => {
    const rows: readonly CatalogRestoredFieldsRowV1[] = entry.restored ?? [];
    if (rows.length === 0) return [];
    const said = rows.map((row) => {
      const one = row.fields.length === 1;
      return `A source edit had removed ${englishList(row.fields)} from the declaration of collection ${row.collection}, and this write lists ${one ? "it" : "them"} again, so the declaration holds ${one ? "it" : "them"} as this write gives ${one ? "it" : "them"}`;
    });
    return [
      {
        code: "KST_TEMPLATE_REMOVED_FIELDS_RESTORED",
        fault: "user",
        message: `Saved. ${said.join(". ")}; the other hand edits stay.`,
        repair: { id: "check-restored-fields", params: { restored: rows as never } },
      },
    ];
  });
}
