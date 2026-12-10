import { ConfirmedAction } from "karst/catalog";
import { type CollectionName, update } from "karst/db";
import { hole } from "karst/templates";

// The server function takes the row id as its argument: a
// `"use server"` function cannot capture the client's bindings. `value` is spelled `never` only so
// the template type-checks without a collection registry; schema specialization supplies its type
// per collection and field.
/**
 * A row action button that sets one writable field of the row to a fixed value, such as Mark done
 * setting status to done. Use it as a RecordList rowButton or rowAction. The value is a literal of
 * the field's type: a core value, a JSON literal, or a row id for a relationship field; for a date
 * set to the day or time of the press, use SetCurrentDateAction. It runs on a press; with
 * confirm it first asks the person, in text that names the field and value.
 */
export function SetFieldAction() {
  return (
    <ConfirmedAction
      label={
        hole<string>("label", {
          required: false,
          doc: "Button text, such as Mark done. Defaults to Set <field> to <value>.",
        }) ??
        `Set ${hole<string>("field", { kind: "field-path", of: "collection", filter: "writable", doc: "The field to set." })} to ${JSON.stringify(hole<never>("value", { of: "field", doc: "The value the field is set to, a literal of the field's type." }))}`
      }
      confirm={
        hole<boolean>("confirm", {
          required: false,
          doc: "Ask the person to confirm before setting the field. Defaults to false.",
        }) ?? false
      }
      confirmation={`Set ${hole<string>("field", { kind: "field-path", of: "collection", filter: "writable", doc: "The field to set." })} to ${JSON.stringify(hole<never>("value", { of: "field", doc: "The value the field is set to, a literal of the field's type." }))} on this record in ${hole<CollectionName>("collection", { doc: "The collection acted on. Inside a RecordList the host fills it with the list's collection." })}`}
      run={() =>
        (async (id: string) => {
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
                filter: "writable",
                doc: "The field to set.",
              })]: hole<never>("value", {
                of: "field",
                doc: "The value the field is set to, a literal of the field's type.",
              }),
            },
          });
        })(
          hole<string>("rowId", {
            kind: "scope-binding",
            doc: "The id of the row to act on. Directly in a list's rowActions or rowButtons the host binds it to that row.",
          }),
        )
      }
    />
  );
}
