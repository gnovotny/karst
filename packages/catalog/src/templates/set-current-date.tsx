import { ConfirmedAction } from "karst/catalog";
import { type CollectionName, update } from "karst/db";
import { hole } from "karst/templates";

// The press reads the viewer's clock: a day is the viewer's calendar day, which the server's clock
// cannot tell, stored as that day's UTC midnight as a date input stores a date-only value. The
// server function takes the row id and that instant in milliseconds and stores a `Date`.
/**
 * A row action button that sets one date field of the row to the day of the press, such as Contacted
 * today setting lastContacted to today; with withTime, to the date and time of the press. Use it as
 * a RecordList rowButton or rowAction. Today is the viewer's calendar day, stored as that day's UTC
 * midnight. It runs on a press; with confirm it first asks the person.
 */
export function SetCurrentDateAction() {
  return (
    <ConfirmedAction
      label={
        hole<string>("label", {
          required: false,
          doc: "Button text, such as Contacted today. Defaults to Set <field> to today, or to now with withTime.",
        }) ??
        `Set ${hole<string>("field", { kind: "field-path", of: "collection", filter: "date", doc: "The date field to set." })} to ${
          (hole<boolean>("withTime", {
            required: false,
            doc: "True sets the field to the date and time of the press, for a field that holds a time, such as checkedInAt. Defaults to false: the day of the press.",
          }) ?? false)
            ? "now"
            : "today"
        }`
      }
      confirm={
        hole<boolean>("confirm", {
          required: false,
          doc: "Ask the person to confirm before setting the field. Defaults to false.",
        }) ?? false
      }
      confirmation={`Set ${hole<string>("field", { kind: "field-path", of: "collection", filter: "date", doc: "The date field to set." })} to ${
        (hole<boolean>("withTime", {
          required: false,
          doc: "True sets the field to the date and time of the press, for a field that holds a time, such as checkedInAt. Defaults to false: the day of the press.",
        }) ?? false)
          ? "the current date and time"
          : "today"
      } on this record in ${hole<CollectionName>("collection", { doc: "The collection acted on. Inside a RecordList the host fills it with the list's collection." })}`}
      run={() => {
        const now = new Date();
        const stamp =
          (hole<boolean>("withTime", {
            required: false,
            doc: "True sets the field to the date and time of the press, for a field that holds a time, such as checkedInAt. Defaults to false: the day of the press.",
          }) ?? false)
            ? now.getTime()
            : Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
        return (async (id: string, at: number) => {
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
                filter: "date",
                doc: "The date field to set.",
              })]: new Date(at),
            } as never,
          });
        })(
          hole<string>("rowId", {
            kind: "scope-binding",
            doc: "The id of the row to act on. Directly in a list's rowActions or rowButtons the host binds it to that row.",
          }),
          stamp,
        );
      }}
    />
  );
}
