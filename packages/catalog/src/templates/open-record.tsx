import { ActionButton } from "karst/catalog";
import { hole } from "karst/templates";

/**
 * A row action that opens this record in the enclosing Selection's detail; in a RecordList row it
 * is an item of the row's menu.
 */
export function OpenRecordAction() {
  return (
    <ActionButton
      onClick={() =>
        hole<(id: string) => void>("select", {
          kind: "scope-binding",
          doc: "The enclosing Selection's select binding.",
        })(
          hole<string>("rowId", {
            kind: "scope-binding",
            doc: "The id of the row to open. Directly in a list's rowActions or rowButtons the host binds it to that row.",
          }),
        )
      }
    >
      Open
    </ActionButton>
  );
}
