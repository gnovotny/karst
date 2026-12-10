import { Show } from "solid-js";
import { ActionButton, recordHref } from "karst/catalog";
import type { CollectionName } from "karst/db";
import { hole } from "karst/templates";

/**
 * A row action link that navigates to this record's page: the route declaring
 * `info: { record: collection }`. Renders nothing when the collection has no record page. Use it as
 * a RecordList rowAction (an item of the row's menu) only when the list's titles do not link, as
 * with titleLinks false; OpenRecordAction instead shows the record in an enclosing Selection's
 * detail without navigating. With several record pages, bind pathname so the one nearest the
 * current URL opens. A record page addressed by a slug (/recipes/:slug) needs the record, its row
 * binding, which the host binds in a list's rowActions or rowButtons and a RecordKanban's
 * cardActions.
 */
export function OpenRecordPageAction() {
  const currentPath: () => string | undefined =
    hole<() => string>("pathname", {
      kind: "scope-binding",
      required: false,
      doc: "The current URL path accessor, such as CollectionPage's pathname binding. With several record pages of the collection, Open goes to the one nearest this path. Omit to open the first in route order.",
    }) ?? (() => undefined);
  return (
    <Show
      when={recordHref(
        hole<CollectionName>("collection", {
          doc: "The collection whose record page opens. Inside a RecordList the host fills it with the list's collection.",
        }),
        hole<Readonly<Record<string, unknown>>>("row", {
          kind: "scope-binding",
          required: false,
          doc: "The record to open: a record page whose URL holds a slug (/recipes/:slug) takes its value from it. Directly in a list's rowActions or rowButtons, or a RecordKanban's cardActions, the host binds it to that row. Without it, rowId reaches only an :id page.",
        }) ??
          hole<string>("rowId", {
            kind: "scope-binding",
            doc: "The id of the row to open. Directly in a list's rowActions or rowButtons the host binds it to that row.",
          }),
        currentPath(),
      )}
    >
      {(href) => <ActionButton href={href()}>Open</ActionButton>}
    </Show>
  );
}
