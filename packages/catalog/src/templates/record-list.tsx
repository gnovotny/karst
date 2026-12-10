import type { JSX } from "@solidjs/web";
import { query, useSearchParams } from "@solidjs/router";
import { RecordListView, recordHref } from "karst/catalog";
import { filterBarWhere } from "karst/catalog/logic";
import { type CollectionName, type Where, count, find, relationshipOptions } from "karst/db";
import { currentUser } from "karst/auth";
import { withLiveRefresh } from "karst/reactive-data";
import { hole, instanceKey, optionalMember } from "karst/templates";

// Rows come from a generated `"use server"` loader over the
// `collection` slot; the server filters and sorts before applying the optional limit. The loader is
// a live Router query keyed per instance, so a committed write to a
// table it reads reloads it.
/**
 * Lists the records of one collection as a table or as cards, with a title column, an optional detail
 * column, an optional server filter, optional filter inputs and named one-click filters, aggregateColumns that
 * count or total each record's linked records, a sort field and an optional limit. Child actions act on this list's collection, and the host binds a row
 * action's `rowId` and `row` to its row; a row's rowActions are the items of its "⋯" menu, and its rowButtons
 * are buttons before that menu. A bulkAction enables
 * table checkboxes
 * and binds selectedIds to act on the selected records after confirmation; it shows in the table's bar
 * while rows are selected. The list reloads after a
 * committed write to its collection or a collection reachable through its relationships, from this tab or
 * another.
 */
export function RecordList() {
  const load = withLiveRefresh(
    query(async (search: string, filters: Readonly<Record<string, unknown>>) => {
      "use server";
      // filters crosses from the client: only FilterBar's shape reaches find.
      const barWhere = filterBarWhere(filters);
      const owner = hole<string>("ownerField", {
        kind: "field-path",
        of: "collection",
        filter: "text",
        required: false,
        doc: "Shows only the current user's records, matched on this text field (\"my rows\"); signed out or auth off shows every record. A view filter, not a boundary: the collection's access rule decides who may read a record.",
      });
      const user = owner === undefined ? null : currentUser();
      const searchField = hole<string>("searchField", {
        kind: "field-path",
        of: "collection",
        filter: "text",
        required: false,
        doc: "The text field the list searches on the server, ignoring case (ASCII letters only on SQLite): with the query binding, such as a Filter's, by its text; else a table shows a search box (placeholder Search unless searchPlaceholder) that searches by its text, which the URL's q holds unless urlFilters is false, and cards do not search. Omit for no search.",
      });
      const sortField =
        hole<string>("sortField", {
          kind: "field-path",
          of: "collection",
          filter: "sortable",
          required: false,
          doc: "The field records are sorted by. Defaults to titleField.",
        }) ??
        hole<string>("titleField", {
          kind: "field-path",
          of: "collection",
          filter: "sortable",
          from: "collection-title",
          doc: "The field shown as each record's title (first column or card title). Defaults to the collection's declared title; required when it declares none.",
        });
      const direction: "asc" | "desc" =
        (hole<boolean>("sortDescending", {
          required: false,
          doc: "True sorts from the largest value down. Defaults to ascending.",
        }) ?? false)
          ? "desc"
          : "asc";
      // The list's own predicates; the bar's filters narrow them.
      const scoped = [
        hole<Where<CollectionName>>("where", {
          of: "collection",
          from: "where",
          required: false,
          doc: 'Fixed server filter, such as { status: { equals: "active" } }.',
        }) ?? {},
        searchField === undefined || search === "" ? {} : { [searchField]: { contains: search } },
        owner === undefined || user === null ? {} : { [owner]: { equals: user.id } },
      ];
      const rows = await find({
        collection: hole<CollectionName>("collection", {
          doc: "The collection whose records are listed.",
        }),
        // Dynamic predicates are checked above and by find. Their type must not widen collection,
        // which determines the valid sort fields.
        where: { and: [...scoped, barWhere] } as {},
        sort: [{ [sortField]: direction }],
        limit:
          hole<number>("limit", {
            required: false,
            doc: "Maximum records loaded after server filtering and sorting. Defaults to every matching record.",
          }) ?? null,
        labels: true,
        // Each aggregate column's measure over the records linking to each row, in the same read.
        // A literal the fill computes from aggregateColumns, so each `from` is a reads edge. Typed
        // `object`: the fill prints a verified literal of a named type with `as` that type, which a
        // project cannot import from karst/db; bare, `find` checks each rollup against the schema.
        rollups: optionalMember(
          hole<boolean>("aggregated", {
            of: "collection",
            from: "has-rollups",
            required: false,
            doc: "Set from aggregateColumns: true when it has entries.",
          }),
          hole<object>("rollups", {
            of: "collection",
            from: "rollups",
            required: false,
            doc: "Set from aggregateColumns: one rollup per column, by its key.",
          }),
        ),
      });
      // While the bar filters, the count without its filters, for the toolbar's "3 of 12".
      const total =
        Object.keys(barWhere).length === 0
          ? undefined
          : await count({
              collection: hole<CollectionName>("collection", {
                doc: "The collection whose records are listed.",
              }),
              where: { and: scoped } as never,
            });
      return { rows, total };
    }, instanceKey()),
  );
  // The URL's query, where the list keeps its filters and search.
  const [searchParams, setSearchParams] = useSearchParams();
  const currentPath: () => string | undefined =
    hole<() => string>("pathname", {
      kind: "scope-binding",
      required: false,
      doc: "The current URL path accessor, such as CollectionPage's pathname binding. With several record pages of the collection, links open the one nearest this path. Omit to link the first in route order.",
    }) ?? (() => undefined);
  return (
    <RecordListView
      page={(filters: Readonly<Record<string, unknown>>, search: string) => load(search, filters)}
      searchParams={searchParams}
      onSearchParamsChange={setSearchParams}
      urlFilters={hole<boolean>("urlFilters", {
        required: false,
        doc: "False keeps this list's filters and search out of the URL. Defaults to true: the URL holds them, so a link or reload shows the same list and Back steps through changes. Keys: enum or relationship status=open&status=blocked; boolean done=true; date dueDate=2026-11-01..2026-11-30, either end optional, one day dueDate=2026-11-05; number points=3..10, likewise; preset=<label> per pressed preset; q=<search>. Invalid values are ignored. On a page with two lists that filter or search, set false on all but one.",
      })}
      query={hole<() => string>("query", {
        kind: "scope-binding",
        required: false,
        doc: "A search text accessor, such as Filter's query binding.",
      })}
      searchKey={hole<string>("searchField", {
        kind: "field-path",
        of: "collection",
        filter: "text",
        required: false,
        doc: "The text field the list searches on the server, ignoring case (ASCII letters only on SQLite): with the query binding, such as a Filter's, by its text; else a table shows a search box (placeholder Search unless searchPlaceholder) that searches by its text, which the URL's q holds unless urlFilters is false, and cards do not search. Omit for no search.",
      })}
      titleKey={hole<string>("titleField", {
        kind: "field-path",
        of: "collection",
        filter: "sortable",
        from: "collection-title",
        doc: "The field shown as each record's title (first column or card title). Defaults to the collection's declared title; required when it declares none.",
      })}
      descriptionKey={hole<string>("detailField", {
        kind: "field-path",
        of: "collection",
        required: false,
        doc: "The field shown as each record's detail (second column or card description). Omit for a title-only list.",
      })}
      badges={hole<readonly { readonly field: string; readonly label: string }[]>("badges", {
        of: "collection",
        from: "badge-fields",
        required: false,
        doc: 'Small labels beside each row\'s title, table or cards, each { field, label } with a boolean field: the label shows while that field is true, such as [{ field: "vegan", label: "Plant-based" }]. Each field once; several show their labels in order. The field keeps its own column unless columns leave it out; a card shows it only as the label. A field add of a boolean adds a column only; add its entry here to show it as a label. Omit for none.',
      })}
      columns={hole<readonly { readonly key: string; readonly header: string }[]>("columns", {
        of: "collection",
        from: "row-keys",
        required: false,
        pointer: true,
        doc: "Table columns, or card lines, with stored field keys and displayed headers. On a card, each column is a line under the title and detail, its header then its value, except titleField, detailField, badges' fields, a non-date groupField and an empty value. On a table, it replaces the default title and detail columns, so list them too to keep them. Row actions remain available.",
      })}
      aggregateColumns={hole<
        readonly {
          readonly key: string;
          readonly header: string;
          readonly relatedCollection: string;
          readonly parentField: string;
          readonly aggregate:
            | "count"
            | "sum"
            | "average"
            | "min"
            | "max"
            | "latest"
            | "earliest"
            | "remaining";
          readonly valueField?: string;
          readonly orderField?: string;
          readonly totalField?: string;
          readonly where?: Readonly<Record<string, unknown>>;
          readonly emptyText?: string;
        }[]
      >("aggregateColumns", {
        of: "collection",
        from: "aggregate-columns",
        required: false,
        pointer: true,
        doc: 'Columns after columns, each computed from the records that link to each row: a count or total, a field of the latest or earliest linked record (such as the due date of each customer\'s newest invoice), or with aggregate "remaining" a number field of the row (totalField) less their count, such as spots left of a capacity. For example [{ key: "paidToDate", header: "Paid to date", relatedCollection: "orders", parentField: "customerId", aggregate: "sum", valueField: "total", where: { status: { equals: "paid" } } }]. relatedCollection links to this collection through its relationship stored at parentField; aggregate is count, sum or average (number valueField), min or max (number or date valueField), latest or earliest (text, number, boolean, date or enum valueField, with orderField), or remaining; count and remaining take no valueField. latest shows valueField of the linked record with the greatest orderField, a number or date field, earliest of the one with the least; a record whose orderField is empty is skipped; valueField may be orderField itself, such as the latest placedAt; for example [{ key: "lastOrderStatus", header: "Last order", relatedCollection: "orders", parentField: "customerId", aggregate: "latest", valueField: "status", orderField: "placedAt" }]. valueField, orderField and where take stored fields of relatedCollection only. key is a new name, no field of this collection. A sum or count over no records is 0, an average, min, max, latest or earliest empty. count, sum, average, min, max, latest and earliest cover only the linked records the viewer may read. remaining shows totalField, a number field of this collection, less the count of every linked record that matches where, including those the access rule hides from the viewer, such as [{ key: "spotsLeft", header: "Spots left", relatedCollection: "bookings", parentField: "classId", aggregate: "remaining", totalField: "capacity" }]; it is empty while totalField is, and below 0 when overbooked. emptyText, such as "Available", shows in place of an empty value, such as for a tool with no loan; 0 is a value. Not an edit of the list\'s loader.',
      })}
      sortKey={hole<string>("sortField", {
        kind: "field-path",
        of: "collection",
        filter: "sortable",
        required: false,
        doc: "The field records are sorted by. Defaults to titleField.",
      })}
      sortDescending={hole<boolean>("sortDescending", {
        required: false,
        doc: "True sorts from the largest value down. Defaults to ascending.",
      })}
      bulkActions={(selectedIds: () => readonly string[]) => (
        <>
          {hole<JSX.Element>("bulkAction", {
            required: false,
            provides: "collection",
            doc: "An action over selected table rows, such as BulkSetFieldAction or BulkRemoveAction, shown in the table's selection bar. Bind selectedIds.",
          })}
        </>
      )}
      filterFields={hole<
        readonly {
          readonly name: string;
          readonly label: string;
          readonly kind: "enum" | "boolean" | "date" | "number" | "relationship";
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
      >("filterFields", {
        of: "collection",
        from: "filter-fields",
        required: false,
        pointer: true,
        doc: "Filter inputs at the start of the list's toolbar: stored enum, boolean, date, number and relationship fields as { name, label, kind }, a relationship by its stored key such as projectId. An enum's options and colors, [{ value, color }], default to the schema values and their palette hues, and a multiple enum's multiple: true to the schema's. Omit for no filters.",
      })}
      filterPresets={hole<
        readonly {
          readonly label: string;
          readonly conditions: readonly Readonly<
            Record<
              string,
              | { readonly in: readonly string[] }
              | { readonly includes_any: readonly string[] }
              | { readonly equals: boolean }
              | { readonly greater_than_equal?: number; readonly less_than_equal?: number }
              | { readonly days: { readonly from?: number; readonly to?: number } }
              | { readonly exists: boolean }
            >
          >[];
        }[]
      >("filterPresets", {
        of: "collection",
        from: "filter-presets",
        required: false,
        pointer: true,
        doc: 'Named one-click filters, toggle pills after the filter inputs, such as [{ label: "Overdue only", conditions: [{ dueDate: { days: { to: -1 } } }, { status: { in: ["todo", "doing"] } }] }]. Each condition names one stored field: enum { in: [values] }, multiple enum { includes_any: [values] } for records holding any of them, boolean { equals }, number { greater_than_equal?, less_than_equal? }, date { days: { from?, to? } }, whole days from the viewer\'s today, both inclusive ("due this week" is { from: 0, to: 6 }); relationship, by name (owner) or stored key (ownerId): { exists: false } for no linked record, { exists: true } for a linked record, so "Unassigned only" is { owner: { exists: false } }. A pressed preset adds all its conditions. Shows the bar without filterFields too.',
      })}
      dateTime={hole<readonly string[]>("dateTime", {
        of: "collection",
        from: "filter-date-time",
        required: false,
        doc: "Names of date fields in filterFields entries or filterPresets conditions whose values carry a time, such as createdAt: their From and To, and preset days, pick the viewer's local days. Other date fields hold date-only values and filter by the stored day.",
      })}
      // A relationship entry loads its options on the server, which reads only the target of one
      // of the collection's stored links, so the client names just the field.
      loadFilterOptions={optionalMember(
        hole<boolean>("relationshipFilters", {
          of: "collection",
          from: "relationship-filters",
          required: false,
          doc: "Set from filterFields: true when it holds a relationship entry.",
        }),
        (field: string) =>
          (async (name: string) => {
            "use server";
            return relationshipOptions({
              collection: hole<CollectionName>("collection", {
                doc: "The collection whose records are listed.",
              }),
              field: name as never,
            });
          })(field),
      )}
      // titleHref is left out while titleLinks is false, so plain titles print no link.
      titleHref={optionalMember(
        hole<boolean>("titleLinked", {
          of: "collection",
          from: "title-links",
          required: false,
          doc: "Set from titleLinks: true unless titleLinks is false.",
        }),
        (row: Readonly<Record<string, unknown>> & { readonly id: string }) =>
          recordHref(
            hole<CollectionName>("collection", {
              doc: "The collection whose records are listed.",
            }),
            row,
            currentPath(),
          ),
      )}
      rowButtons={(rowId: string, row: Readonly<Record<string, unknown>>) => (
        <>
          {hole<JSX.Element[]>("rowButtons", {
            required: false,
            pointer: true,
            provides: "collection",
            doc: 'Child templates shown as buttons on each row, in order, before the row\'s "⋯" menu, for example SetFieldAction as Mark done or SetCurrentDateAction as Contacted today. Use it for an action the person sees without opening the menu.',
          })}
        </>
      )}
      rowActions={(rowId: string, row: Readonly<Record<string, unknown>>) => (
        <>
          {hole<JSX.Element[]>("rowActions", {
            required: false,
            pointer: true,
            provides: "collection",
            doc: 'Child templates that act on each row, shown in order as the items of the row\'s "⋯" menu, for example EditRecordAction or RemoveRecordAction; a destructive one sits last. For a button visible on the row, use rowButtons.',
          })}
        </>
      )}
      emptyText={hole<string>("emptyText", {
        required: false,
        doc: "Text shown when the collection has no records. Defaults to No records yet.",
      })}
      groupKey={hole<string>("groupField", {
        kind: "field-path",
        of: "collection",
        filter: "groupable",
        required: false,
        doc: "Group records by this enum, boolean or date field. Omit for an ungrouped list.",
      })}
      groupBucket={hole<"day" | "week" | "month">("bucket", {
        of: "groupField",
        from: "date-bucket",
        required: false,
        doc: "Date groups in the viewer's time zone: day, Monday week or month. Defaults to day.",
      })}
      groupOrder={hole<readonly string[]>("groupOrder", {
        of: "groupField",
        from: "group-order",
        required: false,
        doc: "Enum group order, filled from the schema. Omit for boolean or date groups.",
      })}
      tones={hole<
        readonly {
          readonly key: string;
          readonly value: string;
          readonly tone: "default" | "secondary" | "outline" | "success" | "warning" | "error";
        }[]
      >("tones", {
        of: "collection",
        from: "field-tones",
        required: false,
        doc: "Badge tones for enum or boolean values: key, value and tone. Boolean values are true or false as strings. Omit for plain values.",
      })}
      decimals={hole<Readonly<Record<string, number>>>("decimals", {
        of: "collection",
        from: "field-decimals",
        required: false,
        doc: "Filled from the field's decimals; set them on the field.",
      })}
      colors={hole<
        readonly {
          readonly key: string;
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
        }[]
      >("colors", {
        of: "collection",
        from: "field-colors",
        required: false,
        doc: "Each enum value's palette color as { key, value, color }, filled from the schema.",
      })}
      titleLinks={hole<boolean>("titleLinks", {
        required: false,
        doc: "False shows titles as plain text. Defaults to true: each title links to its record page when the collection has one.",
      })}
      toolbarActions={
        <>
          {hole<JSX.Element[]>("toolbarActions", {
            required: false,
            pointer: true,
            provides: "collection",
            doc: "Child templates at the end of the list's toolbar row, in order. On a CollectionPage, put CreateRecordAction in the page's actions instead.",
          })}
        </>
      }
      where={hole<Where<CollectionName>>("where", {
        of: "collection",
        from: "where",
        required: false,
        doc: 'Fixed server filter, such as { status: { equals: "active" } }.',
      })}
      newHint={hole<boolean>("newHint", {
        required: false,
        doc: 'True when a CreateRecordAction that opens a dialog sits beside the list, such as in the CollectionPage\'s actions: the empty list then reads "Use <createLabel> to add one."',
      })}
      createLabel={hole<string>("createLabel", {
        required: false,
        doc: "That CreateRecordAction's label, such as Add customer, for the newHint text. Defaults to New.",
      })}
      searchPlaceholder={hole<string>("searchPlaceholder", {
        required: false,
        doc: "Show a table search box with this placeholder. With searchField and no query binding the box searches that field on the server; else it filters the loaded rows by every shown column.",
      })}
      pageSize={hole<number>("pageSize", {
        required: false,
        doc: "Table rows per page. Defaults to 10.",
      })}
      presentation={hole<"table" | "cards">("presentation", {
        doc: "Show the records as a table or as cards.",
      })}
    />
  );
}
