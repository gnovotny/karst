import { ConfirmedAction } from "karst/catalog";
import { type CollectionName, remove } from "karst/db";
import { hole } from "karst/templates";

/**
 * A row action that deletes the row after the person confirms. Use it as a RecordList rowAction,
 * where it is the last item of the row's menu, in danger text; the confirm button is the only filled
 * destructive control. In a RecordDetail's menuActions under a RecordPage, bind after to the page's
 * toList so the page leaves the deleted record for its list.
 */
export function RemoveRecordAction() {
  return (
    <ConfirmedAction
      label={
        hole<string>("label", {
          required: false,
          doc: 'The menu item text, also the confirm dialog\'s title and button. Defaults to "Delete".',
        }) ?? "Delete"
      }
      confirmation={`Delete this record from ${String(hole<CollectionName>("collection", { doc: "The collection acted on. Inside a RecordList the host fills it with the list's collection." }))}`}
      variant="destructive"
      run={() =>
        (async (id: string) => {
          "use server";
          await remove({
            collection: hole<CollectionName>("collection", {
              doc: "The collection acted on. Inside a RecordList the host fills it with the list's collection.",
            }),
            id,
          });
        })(
          hole<string>("rowId", {
            kind: "scope-binding",
            doc: "The id of the row to act on. Directly in a list's rowActions or rowButtons the host binds it to that row.",
          }),
        )
      }
      onDone={hole<() => void>("after", {
        kind: "scope-binding",
        required: false,
        doc: "Called after the delete, such as RecordPage's toList binding. Omit to stay on the page.",
      })}
    />
  );
}
