import { action, createMemo } from "solid-js";
import { query } from "@solidjs/router";
import { CreateRecordForm } from "karst/catalog";
import { type CollectionName, create, find, findById, relationshipOptions, update } from "karst/db";
import { asSystem } from "karst/auth";
import { withLiveRefresh } from "karst/reactive-data";
import { hole, instanceKey, optionalMember } from "karst/templates";

// The server function takes the row id as its argument, as RelatedRecordList's New does, and writes
// the link after the form data, so a submitted parentField cannot replace it. With totalField it
// first takes the row's lock through a no-change increment, so a second create for the same row
// waits for this one's commit and then counts it (SQLite and PGlite already run one write at a
// time); the count is a `count: "all"` rollup, every linked record whatever the read rule. A store
// that saves a request's writes at its end (Cloudflare D1, a Durable Object) holds no lock: there
// the recount after the lock must still hold when the writes are saved, or nothing is saved.
/**
 * A button on each list row, such as Book on a class, opening a form that creates a record in
 * relatedCollection linked to that row through parentField, such as a booking of the class. Use it
 * as a RecordList rowAction: it stays a button at the row's end, beside the row's "⋯" menu. With
 * totalField, the button is disabled and reads fullLabel once the records linked to the row reach
 * the row's totalField, and the server refuses a create past it. With confirmation, a dialog shows
 * it after each create.
 */
export function CreateLinkedRecordAction() {
  // Each row's totalField less its linked records, one read for every row of the list. Without
  // totalField a fill writes none of the capacity code, here or below.
  const left = withLiveRefresh(
    query(async () => {
      "use server";
      const total = hole<string>("totalField", {
        kind: "field-path",
        of: "collection",
        filter: "number",
        required: false,
        doc: "A number field of the row's collection, such as capacity: once the records linked to a row reach it, the button is disabled and reads fullLabel, and the server refuses a create. A row whose totalField is empty has no limit. Omit for no limit.",
      });
      if (total !== undefined) {
        const rows = await find({
          collection: hole<CollectionName>("collection", {
            doc: "The row's collection. Inside a RecordList the host fills it with the list's collection.",
          }),
          select: { id: true, [total]: true } as never,
          rollups: {
            taken: {
              from: hole<CollectionName>("relatedCollection", {
                of: "collection",
                from: "related-collections",
                doc: "The collection the new record goes in, one with a relationship to the row's collection, such as bookings.",
              }),
              on: hole<string>("parentField", {
                kind: "field-path",
                of: "relatedCollection",
                filter: "relationship-to",
                doc: "relatedCollection's relationship to the row's collection, such as class (its stored key classId also works). The new record links to the row through it.",
              }),
              count: "all",
            },
          } as never,
          limit: null,
        });
        return (
          rows as readonly (Readonly<Record<string, unknown>> & {
            readonly id: string;
            readonly _rollups: { readonly taken: number };
          })[]
        ).map((row) => {
          const capacity = row[total];
          return {
            id: row.id,
            left: typeof capacity === "number" ? capacity - row._rollups.taken : null,
          };
        });
      }
      return [];
    }, instanceKey()),
  );
  const rowId = hole<string>("rowId", {
    kind: "scope-binding",
    doc: "The id of the row the new record links to. Directly in a list's rowActions or rowButtons the host binds it to that row.",
  });
  const full = createMemo(async () => {
    if (
      hole<string>("totalField", {
        kind: "field-path",
        of: "collection",
        filter: "number",
        required: false,
        doc: "A number field of the row's collection, such as capacity: once the records linked to a row reach it, the button is disabled and reads fullLabel, and the server refuses a create. A row whose totalField is empty has no limit. Omit for no limit.",
      }) !== undefined
    ) {
      const row = (await left()).find((entry) => entry.id === rowId);
      return row !== undefined && row.left !== null && row.left <= 0;
    }
    return false;
  });
  // One try of the create. It is declared here, not in the action below: a program refuses an
  // inline server function inside a core action.
  const save = (values: Readonly<Record<string, unknown>>) =>
    (async (parent: string, data: Readonly<Record<string, unknown>>) => {
      "use server";
      const collection = hole<CollectionName>("collection", {
        doc: "The row's collection. Inside a RecordList the host fills it with the list's collection.",
      });
      const total = hole<string>("totalField", {
        kind: "field-path",
        of: "collection",
        filter: "number",
        required: false,
        doc: "A number field of the row's collection, such as capacity: once the records linked to a row reach it, the button is disabled and reads fullLabel, and the server refuses a create. A row whose totalField is empty has no limit. Omit for no limit.",
      });
      if (total !== undefined) {
        // The row's total and how many records link to it, read under the caller's rules.
        const counted = async () =>
          (await findById({
            collection,
            id: parent,
            select: { [total]: true } as never,
            rollups: {
              taken: {
                from: hole<CollectionName>("relatedCollection", {
                  of: "collection",
                  from: "related-collections",
                  doc: "The collection the new record goes in, one with a relationship to the row's collection, such as bookings.",
                }),
                on: hole<string>("parentField", {
                  kind: "field-path",
                  of: "relatedCollection",
                  filter: "relationship-to",
                  doc: "relatedCollection's relationship to the row's collection, such as class (its stored key classId also works). The new record links to the row through it.",
                }),
                count: "all",
              },
            } as never,
          })) as
            | (Readonly<Record<string, unknown>> & {
                readonly _rollups: { readonly taken: number };
              })
            | null;
        const before = await counted();
        // A row the caller cannot read takes no record.
        if (before === null) return false;
        const capacity = before[total];
        if (typeof capacity === "number") {
          if (before._rollups.taken >= capacity) return false;
          // The row's lock: a create for the same row waits here until this one commits.
          // Where writes are saved at the end, the recount below is checked again then.
          await asSystem(() =>
            update({
              collection,
              id: parent,
              where: { [total]: { equals: capacity } } as never,
              data: { [total]: { $inc: 0 } } as never,
            }),
          );
          const after = await counted();
          if (after === null || after._rollups.taken >= capacity) return false;
        }
      }
      await create({
        collection: hole<CollectionName>("relatedCollection", {
          of: "collection",
          from: "related-collections",
          doc: "The collection the new record goes in, one with a relationship to the row's collection, such as bookings.",
        }),
        data: {
          ...data,
          [hole<string>("parentField", {
            kind: "field-path",
            of: "relatedCollection",
            filter: "relationship-to",
            doc: "relatedCollection's relationship to the row's collection, such as class (its stored key classId also works). The new record links to the row through it.",
          })]: parent,
        } as never,
      });
      return true;
    })(rowId, values);
  // The create runs in one core action, every try of it: each try's server call starts inside the
  // action, so an exported app's Router refreshes from the answer of a retry too.
  const book = action(function* (values: Readonly<Record<string, unknown>>) {
    // Where writes are saved at the end, of two overlapping creates for the row the later
    // save refuses KST_WRITE_TARGET_STALE and saves nothing; the next try counts the first.
    let saved = false;
    for (let attempt = 1; ; attempt += 1) {
      try {
        saved = (yield save(values)) as boolean;
        break;
      } catch (error) {
        const code = (error as { readonly code?: unknown } | null)?.code;
        if (code !== "KST_WRITE_TARGET_STALE" || attempt === 3) throw error;
      }
    }
    if (!saved) throw new Error("It's full, so nothing was saved.");
  });
  return (
    <CreateRecordForm
      dialog
      menuItem={false}
      label={hole<string>("label", {
        required: false,
        pointer: true,
        doc: "The button text, also the form dialog's title and its submit button's text, such as Book. Defaults to New, the dialog's title to New record and its submit to Create.",
      })}
      submitLabel={hole<string>("label", {
        required: false,
        pointer: true,
        doc: "The button text, also the form dialog's title and its submit button's text, such as Book. Defaults to New, the dialog's title to New record and its submit to Create.",
      })}
      unavailable={
        full()
          ? (hole<string>("fullLabel", {
              required: false,
              doc: "The disabled button's text once the row is full. Defaults to Full.",
            }) ?? "Full")
          : undefined
      }
      confirmation={hole<string>("confirmation", {
        required: false,
        doc: "Text a dialog shows after each create, such as You're booked. See you in class.",
      })}
      fields={
        hole<
          readonly (
            | {
                readonly name: string;
                readonly label: string;
                readonly input: "text" | "number" | "boolean" | "date";
                readonly required: boolean;
              }
            | {
                readonly name: string;
                readonly label: string;
                readonly input: "enum";
                readonly required: boolean;
                readonly multiple?: true;
                readonly options: readonly string[];
                readonly colors: readonly {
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
              }
            | {
                readonly name: string;
                readonly label: string;
                readonly input: "relationship";
                readonly required: boolean;
                readonly collection: string;
              }
            | {
                readonly name: string;
                readonly label: string;
                readonly fixed:
                  | null
                  | boolean
                  | number
                  | string
                  | readonly (null | boolean | number | string)[]
                  | { readonly [key: string]: null | boolean | number | string };
              }
          )[]
        >("fields", {
          of: "relatedCollection",
          from: "create-fields",
          required: false,
          doc: "The form, entries as CreateRecordAction's fields. The link to the row is set from the row and is no entry. Defaults to an input for every other field that has one.",
        }) ?? []
      }
      decimals={hole<Readonly<Record<string, number>>>("decimals", {
        of: "relatedCollection",
        from: "field-decimals",
        required: false,
        doc: "Filled from the field's decimals; set them on the field.",
      })}
      loadOptions={optionalMember(
        hole<boolean>("relationshipInputs", {
          of: "relatedCollection",
          from: "relationship-filters",
          required: false,
          doc: "Set from fields: true when it holds a relationship input.",
        }),
        (field: string) =>
          (async (name: string) => {
            "use server";
            // The server's schema check confines the read to the target of one of the related
            // collection's stored links.
            return relationshipOptions({
              collection: hole<CollectionName>("relatedCollection", {
                of: "collection",
                from: "related-collections",
                doc: "The collection the new record goes in, one with a relationship to the row's collection, such as bookings.",
              }),
              field: name as never,
            });
          })(field),
      )}
      run={(values) => book(values)}
    />
  );
}
