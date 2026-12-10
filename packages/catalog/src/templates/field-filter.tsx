import type { JSX } from "@solidjs/web";
import { createMemo, createSignal } from "solid-js";
import { useSearchParams } from "@solidjs/router";
import { FilterBar, filterBarQueryWhere } from "karst/catalog";
import { type CollectionName, relationshipOptions } from "karst/db";
import { hole, optionalMember } from "karst/templates";

/** Per-field filter inputs sharing a filters accessor with a DataSource child. A RecordList takes its own (filterFields). */
export function FieldFilter() {
  const collection = hole<CollectionName>("collection", {
    doc: "The collection filtered by the child.",
  });
  const fields = [
    ...hole<
      readonly {
        readonly name: string;
        readonly label: string;
        readonly kind: "enum" | "boolean" | "date" | "number";
        readonly options?: readonly string[];
        readonly multiple?: true;
        readonly colors?: readonly {
          readonly value: string;
          readonly color:
            | "blue"
            | "green"
            | "amber"
            | "purple"
            | "teal"
            | "orange"
            | "pink"
            | "red"
            | "gray";
        }[];
      }[]
    >("fields", {
      of: "collection",
      from: "filter-fields",
      doc: "Filter inputs: stored enum, boolean, date and number fields as { name, label, kind }. An enum's options and colors, [{ value, color }], default to the schema values and their palette hues, and a multiple enum's multiple: true to the schema's. Defaults to every such field.",
    }),
    ...[
      optionalMember(
        hole<boolean>("relationship", {
          required: false,
          doc: "Add one relationship filter. Defaults to false.",
        }),
        {
          name: hole<string>("relationshipField", {
            kind: "field-path",
            of: "collection",
            filter: "relationship",
            doc: "The relationship field to filter, for example projectId.",
          }),
          label: hole<string>("relationshipField", {
            kind: "field-path",
            of: "collection",
            filter: "relationship",
            doc: "The relationship field to filter, for example projectId.",
          }).slice(0, -2),
          kind: "relationship" as const,
          loadOptions: () =>
            (async () => {
              "use server";
              return relationshipOptions({
                collection: hole<CollectionName>("collection", {
                  doc: "The collection filtered by the child.",
                }),
                field: hole<string>("relationshipField", {
                  kind: "field-path",
                  of: "collection",
                  filter: "relationship",
                  doc: "The relationship field to filter, for example projectId.",
                }) as never,
              });
            })(),
        },
      ),
    ].filter((field) => field !== undefined),
  ];
  const dateTime = hole<readonly string[]>("dateTime", {
    of: "collection",
    from: "filter-date-time",
    required: false,
    doc: "Names of date entries in fields whose values carry a time, such as createdAt: their From and To pick the viewer's local days. Other date fields hold date-only values and filter by the stored day.",
  });
  // The picks live in the URL's query, one key per field, unless urlFilters is false.
  const inUrl =
    hole<boolean>("urlFilters", {
      required: false,
      doc: "False keeps this bar's picks out of the URL. Defaults to true: the URL's query holds them, one key per field (status=open&status=blocked, done=true, dueDate=2026-11-01..2026-11-30, points=3..10), so a link or a reload shows the same rows and Back and Forward step through picks. Set false on all but one when a page shows two lists with filters: they would read and write the same keys.",
    }) ?? true;
  const [searchParams, setSearchParams] = useSearchParams();
  const [where, setWhere] = createSignal<Readonly<Record<string, unknown>>>({});
  // One where object while the picks stay the same, as another key of the URL changes.
  const filters: () => Readonly<Record<string, unknown>> = createMemo(
    () => (inUrl ? filterBarQueryWhere(fields, searchParams, dateTime) : where()),
    { equals: (previous, next) => JSON.stringify(previous) === JSON.stringify(next) },
  );
  return (
    <section class="space-y-4">
      <FilterBar
        fields={fields}
        dateTime={dateTime}
        query={inUrl ? searchParams : undefined}
        onChange={(next, change, history) =>
          inUrl ? setSearchParams(change, history) : setWhere(next)
        }
      />
      {hole<JSX.Element>("content", {
        provides: "collection",
        doc: "The DataSource filtered by this bar. Bind its filters slot to filters.",
      })}
    </section>
  );
}
