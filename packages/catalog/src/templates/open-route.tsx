import { ActionButton } from "karst/catalog";
import { hole } from "karst/templates";

/**
 * A row action link to another page of the app whose route has one parameter, such as /cook/:id:
 * the row's id fills that parameter. Use it as a RecordList rowAction to open a page other than the
 * collection's record page; OpenRecordPageAction opens the record page itself. In a RecordList row
 * it is an item of the row's menu.
 */
export function OpenRouteAction() {
  return (
    <ActionButton
      href={hole<string>("route", {
        from: "param-routes",
        doc: "The full path of an existing page with exactly one parameter, such as /cook/:id.",
      })
        .split("/")
        .map((segment) =>
          segment.startsWith(":")
            ? encodeURIComponent(
                hole<string>("rowId", {
                  kind: "scope-binding",
                  doc: "The id of the row to open. Directly in a list's rowActions or rowButtons the host binds it to that row.",
                }),
              )
            : segment,
        )
        .join("/")}
    >
      {hole<string>("label", { doc: "The link text, such as Cook." })}
    </ActionButton>
  );
}
