import { ConfirmedAction } from "karst/catalog";
import { type CollectionName, updateMany } from "karst/db";
import { hole } from "karst/templates";

/** Sets one writable field on selected rows after confirming their count. */
export function BulkSetFieldAction() {
  return (
    <ConfirmedAction
      label={`Set selected ${hole<string>("field", { kind: "field-path", of: "collection", filter: "writable", doc: "The field to set on every selected record." })} to ${JSON.stringify(hole<never>("value", { of: "field", doc: "The fixed value, checked against the selected field's type." }))}`}
      confirmation={`Set ${hole<string>("field", { kind: "field-path", of: "collection", filter: "writable", doc: "The field to set on every selected record." })} to ${JSON.stringify(hole<never>("value", { of: "field", doc: "The fixed value, checked against the selected field's type." }))} on ${hole<() => readonly string[]>("selectedIds", { kind: "scope-binding", doc: "The list's selectedIds accessor." })().length} records in ${hole<CollectionName>("collection", { doc: "The collection provided by RecordList." })}`}
      run={() =>
        (async (ids: readonly string[]) => {
          "use server";
          await updateMany({
            collection: hole<CollectionName>("collection", {
              doc: "The collection provided by RecordList.",
            }),
            where: { id: { in: ids } } as unknown as Parameters<typeof updateMany>[0]["where"],
            data: {
              [hole<string>("field", {
                kind: "field-path",
                of: "collection",
                filter: "writable",
                doc: "The field to set on every selected record.",
              })]: hole<never>("value", {
                of: "field",
                doc: "The fixed value, checked against the selected field's type.",
              }),
            },
          });
        })(
          hole<() => readonly string[]>("selectedIds", {
            kind: "scope-binding",
            doc: "The list's selectedIds accessor.",
          })(),
        )
      }
    />
  );
}
