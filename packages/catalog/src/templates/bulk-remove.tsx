import { ConfirmedAction } from "karst/catalog";
import { type CollectionName, removeMany } from "karst/db";
import { hole } from "karst/templates";

/** Deletes selected rows after confirming their count. */
export function BulkRemoveAction() {
  return (
    <ConfirmedAction
      label="Delete selected"
      confirmation={`Delete ${hole<() => readonly string[]>("selectedIds", { kind: "scope-binding", doc: "The list's selectedIds accessor." })().length} records from ${hole<CollectionName>("collection", { doc: "The collection provided by RecordList." })}`}
      variant="destructive"
      run={() =>
        (async (ids: readonly string[]) => {
          "use server";
          await removeMany({
            collection: hole<CollectionName>("collection", {
              doc: "The collection provided by RecordList.",
            }),
            where: { id: { in: ids } } as unknown as Parameters<typeof removeMany>[0]["where"],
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
