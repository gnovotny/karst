import { RecordTimeline } from "karst/catalog";
import type { CollectionName } from "karst/db";
import { hole } from "karst/templates";

/** DataSource's rows as a dated timeline, with schema-checked date, title and description fields. */
export function RowsTimeline() {
  return (
    <RecordTimeline
      data={
        hole<() => readonly Readonly<Record<string, unknown>>[] | undefined>("rows", {
          kind: "scope-binding",
          doc: "The enclosing DataSource's rows accessor.",
        })() ?? []
      }
      getRowId={(row) => row.id as string}
      dateKey={hole<string>("dateField", {
        kind: "field-path",
        of: "collection",
        filter: "date",
        doc: "The date field that orders and dates each item. Rows without a date are listed last.",
      })}
      titleKey={hole<string>("titleField", {
        kind: "field-path",
        of: "collection",
        filter: "sortable",
        doc: "Each item's title field.",
      })}
      descriptionKey={hole<string>("descriptionField", {
        kind: "field-path",
        of: "collection",
        required: false,
        doc: "The field shown under each title. Omit for titles only.",
      })}
      order={hole<"newest" | "oldest">("order", {
        required: false,
        doc: "Newest or oldest first. Defaults to newest.",
      })}
      emptyText={hole<string>("emptyText", {
        required: false,
        doc: "Text shown when there are no rows. Defaults to No entries.",
      })}
      data-collection={hole<CollectionName>("collection", {
        doc: "The collection provided by DataSource for field specialization.",
      })}
    />
  );
}
