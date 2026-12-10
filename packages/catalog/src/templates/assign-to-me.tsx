import { ConfirmedAction } from "karst/catalog";
import { type CollectionName, update } from "karst/db";
import { currentUser } from "karst/auth";
import { hole } from "karst/templates";

/**
 * Assigns a record's text field to the signed-in user's id after confirmation. Use as a RecordList row action. With auth disabled or no signed-in user it refuses without changing the assignee.
 */
export function AssignToMeAction() {
  const label =
    hole<string>("label", { required: false, doc: "Button text. Defaults to Assign to me." }) ??
    "Assign to me";
  const confirmation = `Assign this record's ${hole<string>("field", { kind: "field-path", of: "collection", filter: "text", doc: "Text field that stores the assignee's user id." })} to you`;
  return (
    <ConfirmedAction
      label={label}
      confirmation={confirmation}
      run={() =>
        (async (id: string) => {
          "use server";
          const field = hole<string>("field", {
            kind: "field-path",
            of: "collection",
            filter: "text",
            doc: "Text field that stores the assignee's user id.",
          });
          const user = currentUser();
          if (user === null) {
            throw Object.assign(
              new Error(
                "KST_NO_SIGNED_IN_USER: No signed-in user to assign. Turn on auth.enabled in karst.config.json and restart, or sign in if auth is already enabled; or set the field another way.",
              ),
              {
                code: "KST_NO_SIGNED_IN_USER",
                fault: "user",
                repair: { id: "enable-auth", params: { field } },
              },
            );
          }
          await update({
            collection: hole<CollectionName>("collection", {
              doc: "The collection acted on. Inside a RecordList the host fills it with the list's collection.",
            }),
            id,
            data: { [field]: user.id } as never,
          });
        })(
          hole<string>("rowId", {
            kind: "scope-binding",
            doc: "The id of the row to assign. Directly in a list's rowActions or rowButtons the host binds it to that row.",
          }),
        )
      }
    />
  );
}
