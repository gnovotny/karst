import { query } from "@solidjs/router";
import { EventCalendar, recordHref } from "karst/catalog";
import { calendarRangeWhere } from "karst/catalog/logic";
import { type CollectionName, type Where, find } from "karst/db";
import { withLiveRefresh } from "karst/reactive-data";
import { hole, instanceKey } from "karst/templates";

// Rows come from a generated `"use server"` loader keyed per instance, as in RecordList. The
// calendar calls it with the days it shows, and again for the new days after each move.
/**
 * Shows the records of one collection on a calendar, each on the day of a date field: a month
 * grid or a week of seven days, which the person switches between, with previous, next and
 * Today. A month's day lists three records and a "+N more" button for the rest; a week's day lists
 * every record. The calendar reads only the records of the days it shows. Clicking a record
 * selects it when select is bound, such as to the enclosing Selection's select, and otherwise
 * opens its record page. The calendar reloads after a committed write to its collection, from this
 * tab or another.
 */
export function RecordCalendar() {
  const load = withLiveRefresh(
    query(async (range: unknown) => {
      "use server";
      const dateField = hole<string>("dateField", {
        kind: "field-path",
        of: "collection",
        filter: "date",
        doc: "The date field that places each record on its day.",
      });
      return find({
        collection: hole<CollectionName>("collection", {
          doc: "The collection whose records are shown on the calendar.",
        }),
        // range crosses from the client: calendarRangeWhere checks it. The type must not widen
        // collection, which determines the valid sort fields.
        where: {
          and: [
            hole<Where<CollectionName>>("where", {
              of: "collection",
              from: "where",
              required: false,
              doc: "Fixed server filter as JSON, for example { cancelled: { equals: false } }. Defaults to every record.",
            }) ?? {},
            calendarRangeWhere(dateField, range),
          ],
        } as {},
        sort: [{ [dateField]: "asc" as const }],
        limit:
          hole<number>("limit", {
            required: false,
            doc: "Maximum records loaded for the shown days, earliest first, after server filtering. Defaults to every matching record.",
          }) ?? null,
        labels: true,
      });
    }, instanceKey()),
  );
  const collection = hole<CollectionName>("collection", {
    doc: "The collection whose records are shown on the calendar.",
  });
  const select = hole<(id: string) => void>("select", {
    kind: "scope-binding",
    required: false,
    doc: "Selects the clicked record, such as the enclosing Selection's select binding. Omit to open each record's page.",
  });
  const selected: () => string | undefined =
    hole<() => string | undefined>("selectedId", {
      kind: "scope-binding",
      required: false,
      doc: "The selected record's id accessor, such as the enclosing Selection's selectedId binding; that record is marked.",
    }) ?? (() => undefined);
  return (
    <section class="grid gap-3">
      <EventCalendar
        load={async (range: { readonly from: string; readonly to: string }) =>
          (await load(range)) as (Readonly<Record<string, unknown>> & { readonly id: string })[]
        }
        getRowId={(row) => row.id}
        dateKey={hole<string>("dateField", {
          kind: "field-path",
          of: "collection",
          filter: "date",
          doc: "The date field that places each record on its day.",
        })}
        titleKey={hole<string>("titleField", {
          kind: "field-path",
          of: "collection",
          filter: "sortable",
          from: "collection-title",
          doc: "The field shown as each record's title. Defaults to the collection's declared title; required when it declares none.",
        })}
        initialView={hole<"month" | "week">("defaultView", {
          required: false,
          doc: 'The view shown first: "week", seven days from Monday listing every record, such as a class timetable; or "month" (the default), a grid listing three records a day and a "+N more" button for the rest, such as bookings this month. The person switches between Month and Week and steps to the previous or next month or week either way.',
        })}
        onOpen={select}
        eventHref={select === undefined ? (row) => recordHref(collection, row) : undefined}
        selectedId={selected()}
        emptyText={hole<string>("emptyText", {
          required: false,
          doc: "Text shown over a month or week without records. Defaults to No events this month. or No events this week.",
        })}
      />
    </section>
  );
}
