import { ChoiceAction, readableLabel } from "karst/catalog";
import { type CollectionName, update } from "karst/db";
import { hole } from "karst/templates";

// The server function takes the row id and the picked value as arguments: a `"use server"`
// function cannot capture the client's bindings. The record update checks the value against the
// field's values.
/**
 * A row action that changes one enum field of the row in place, such as status: in the row's "⋯"
 * menu it is a submenu named after the field (Status ▸) whose radio items are the field's values in
 * schema order, the row's current value checked; picking another value updates the record at
 * once, with no dialog, as a board card's Move to does. Use it as a RecordList rowAction; it is a
 * button opening the same items elsewhere. For a button that sets one fixed value, use
 * SetFieldAction.
 */
export function ChangeFieldAction() {
  const field = hole<string>("field", {
    kind: "field-path",
    of: "collection",
    filter: "enum",
    doc: "The enum field the menu changes.",
  });
  const row = hole<Readonly<Record<string, unknown>>>("row", {
    kind: "scope-binding",
    doc: "The row's record, whose value is checked. Directly in a list's rowActions or rowButtons the host binds it to that row.",
  });
  return (
    <ChoiceAction
      label={
        hole<string>("label", {
          of: "field",
          from: "field-label",
          required: false,
          doc: "The submenu's text. Defaults to the field's label: the page's label for it, else one from its name, such as Status.",
        }) ?? readableLabel(field)
      }
      options={hole<readonly string[]>("values", {
        of: "field",
        from: "group-order",
        doc: "The field's values in schema order, filled from the schema.",
      }).map((option) => ({ value: option, label: readableLabel(option) }))}
      // Read in the prop, so a refetched row checks its new value.
      value={row[field] as string | null | undefined}
      run={(picked: string) =>
        (async (id: string, picked: string) => {
          "use server";
          await update({
            collection: hole<CollectionName>("collection", {
              doc: "The collection acted on. Inside a RecordList the host fills it with the list's collection.",
            }),
            id,
            data: {
              [hole<string>("field", {
                kind: "field-path",
                of: "collection",
                filter: "enum",
                doc: "The enum field the menu changes.",
              })]: picked,
            } as never,
          });
        })(
          hole<string>("rowId", {
            kind: "scope-binding",
            doc: "The id of the row to change. Directly in a list's rowActions or rowButtons the host binds it to that row.",
          }),
          picked,
        )
      }
    />
  );
}
