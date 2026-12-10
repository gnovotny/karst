import type { JSX } from "@solidjs/web";
import { For, untrack } from "solid-js";
import type { CollectionName } from "karst/db";
import { hole } from "karst/templates";

/**
 * Repeats its content once per DataSource row, keyed by id, as a stack or a grid. Each row's content
 * binds record, id and rowId, so FieldValue, InlineEditField and row actions such as SetFieldAction
 * act on that row. Rows keep their DOM across reloads.
 * The layout fill stays a literal attribute (normal form); the class reads it through data variants.
 */
export function RowsEach() {
  return (
    <div
      class="flex flex-col gap-4 data-[layout=grid]:grid data-[layout=grid]:md:grid-cols-2"
      data-layout={hole<"stack" | "grid">("layout", {
        doc: "Show the rows as a vertical stack or as a responsive grid.",
      })}
      data-collection={hole<CollectionName>("collection", {
        doc: "The collection provided by DataSource for field specialization.",
      })}
    >
      <For
        each={
          hole<() => readonly Readonly<Record<string, unknown>>[] | undefined>("rows", {
            kind: "scope-binding",
            doc: "The enclosing DataSource's rows accessor.",
          })() ?? []
        }
        keyed={(row) => row.id}
        fallback={hole<string>("emptyText", { doc: "Text shown when there are no rows." })}
      >
        {(row) => {
          // Rows are keyed by id, so a row's id never changes while its content lives.
          const record: () => Readonly<Record<string, unknown>> | null | undefined = row;
          const id: () => string | undefined = () => row().id as string;
          const rowId: string = untrack(() => row().id as string);
          return (
            <div>
              {hole<JSX.Element[]>("content", {
                provides: "collection",
                doc: "Content repeated for each row, in order, with record, id and rowId bindings for that row. The rows source does not pass into a row.",
              })}
            </div>
          );
        }}
      </For>
    </div>
  );
}
