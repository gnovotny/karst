import { createMemo, Errored, Loading, Show } from "solid-js";
import { query } from "@solidjs/router";
import { CreateRecordForm, DataTable, ErrorState, LoadingState, pluralLabel } from "karst/catalog";
import { type CollectionName, create, find, relationshipOptions } from "karst/db";
import { withLiveRefresh } from "karst/reactive-data";
import { hole, instanceKey, optionalMember } from "karst/templates";

// New's server function takes the parent id as its argument, as RecordComments' add does, and
// writes the link after the form data, so a submitted parentField cannot replace it. The related
// collection's create rule decides the write.
/**
 * Lists records whose relationship field targets the selected parent, with an optional New that
 * creates one linked to it, under a heading with their count. Use as a RecordDetail section.
 */
export function RelatedRecordList() {
  const collection = hole<CollectionName>("collection", {
    doc: "The parent collection provided by RecordDetail.",
  });
  const load = withLiveRefresh(
    query(async (id: string) => {
      "use server";
      return find({
        collection: hole<CollectionName>("relatedCollection", {
          of: "collection",
          from: "related-collections",
          doc: "A collection with a relationship targeting the parent collection.",
        }),
        where: {
          [hole<string>("parentField", {
            kind: "field-path",
            of: "relatedCollection",
            filter: "relationship-to",
            doc: "The related record's relationship field targeting the parent.",
          })]: { equals: id },
        } as unknown as Parameters<typeof find>[0]["where"],
        limit: null,
        labels: true,
      });
    }, instanceKey()),
  );
  const selected = hole<() => string | undefined>("id", {
    kind: "scope-binding",
    doc: "RecordDetail's selected id accessor.",
  });
  const rows = createMemo(async () => {
    const current = selected();
    if (current === undefined) return [];
    return (await load(current)) as (Readonly<Record<string, unknown>> & { readonly id: string })[];
  });
  const groupField = hole<string>("groupField", {
    kind: "field-path",
    of: "relatedCollection",
    filter: "groupable",
    required: false,
    doc: "Group records by this enum, boolean or date field. Omit for an ungrouped list.",
  });
  // The annotation keeps the union: a fill prints one literal, which `grouping` would widen to string.
  const bucket: "day" | "week" | "month" | undefined = hole<"day" | "week" | "month">("bucket", {
    of: "groupField",
    from: "date-bucket",
    required: false,
    doc: "Date groups in the viewer's time zone: day, Monday week or month. Defaults to day.",
  });
  const groupOrder = hole<readonly string[]>("groupOrder", {
    of: "groupField",
    from: "group-order",
    required: false,
    doc: "Enum group order, filled from the schema. Omit for boolean or date groups.",
  });
  const grouping =
    groupField === undefined ? undefined : { key: groupField, bucket, order: groupOrder };
  // The annotation keeps string: a fill prints one literal, which `title !== ""` below would refuse.
  const title: string =
    hole<string>("title", {
      required: false,
      pointer: true,
      doc: 'The heading over the list, followed by the row count. Defaults to the related collection\'s plural label, such as Orders; "" shows none.',
    }) ??
    pluralLabel(
      hole<CollectionName>("relatedCollection", {
        of: "collection",
        from: "related-collections",
        doc: "A collection with a relationship targeting the parent collection.",
      }),
    );
  // The heading: 14 px semibold, with the count in normal weight and muted.
  return (
    <section class="grid gap-2">
      {/* A section heading with its count; it stays while the rows load, and only its count waits
          for them. New ends the heading row, or sits above the table without a title. */}
      <Show
        when={
          title !== "" ||
          (hole<boolean>("withCreate", {
            required: false,
            doc: "True adds a New button whose create form links the new record to the selected parent. Defaults to false.",
          }) ??
            false)
        }
      >
        <div class="flex items-center gap-2">
          <Show when={title}>
            <h3 class="text-sm font-semibold">
              {title}{" "}
              {/* A failed read shows no count; the table below shows the failure and Try again. */}
              <Errored fallback={null}>
                <Loading fallback={null}>
                  <span class="font-normal text-muted-foreground tabular-nums">
                    ({rows().length})
                  </span>
                </Loading>
              </Errored>
            </h3>
          </Show>
          {[
            optionalMember(
              hole<boolean>("withCreate", {
                required: false,
                doc: "True adds a New button whose create form links the new record to the selected parent. Defaults to false.",
              }),
              <div class="ml-auto">
                <CreateRecordForm
                  dialog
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
                    >("createFields", {
                      of: "relatedCollection",
                      from: "create-fields",
                      required: false,
                      when: "withCreate=true",
                      doc: "New's form, entries as CreateRecordAction's fields. The link to the parent is set from the page and is no entry. Defaults to an input for every other field that has one.",
                    }) ?? []
                  }
                  loadOptions={optionalMember(
                    hole<boolean>("relationshipInputs", {
                      of: "relatedCollection",
                      from: "relationship-filters",
                      required: false,
                      doc: "Set from createFields: true when it holds a relationship input.",
                    }),
                    (field: string) =>
                      (async (name: string) => {
                        "use server";
                        // The server's schema check confines the read to the target of one of the
                        // related collection's stored links.
                        return relationshipOptions({
                          collection: hole<CollectionName>("relatedCollection", {
                            of: "collection",
                            from: "related-collections",
                            doc: "A collection with a relationship targeting the parent collection.",
                          }),
                          field: name as never,
                        });
                      })(field),
                  )}
                  label={hole<string>("createLabel", {
                    required: false,
                    pointer: true,
                    doc: "New's button text, such as Add order, also its dialog title. Defaults to New, its dialog to New record.",
                  })}
                  run={async (values) => {
                    const current = selected();
                    if (current === undefined) throw new Error("No record selected.");
                    await (async (parent: string, data: Readonly<Record<string, unknown>>) => {
                      "use server";
                      await create({
                        collection: hole<CollectionName>("relatedCollection", {
                          of: "collection",
                          from: "related-collections",
                          doc: "A collection with a relationship targeting the parent collection.",
                        }),
                        data: {
                          ...data,
                          [hole<string>("parentField", {
                            kind: "field-path",
                            of: "relatedCollection",
                            filter: "relationship-to",
                            doc: "The related record's relationship field targeting the parent.",
                          })]: parent,
                        } as never,
                      });
                    })(current, values);
                  }}
                />
              </div>,
            ),
          ]}
        </div>
      </Show>
      <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
        <Loading fallback={<LoadingState shape="rows" label="Loading related records..." />}>
          <DataTable
            data={rows()}
            getRowId={(row) => row.id}
            groupBy={grouping}
            decimals={hole<Readonly<Record<string, number>>>("decimals", {
              of: "relatedCollection",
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
              of: "relatedCollection",
              from: "field-colors",
              required: false,
              doc: "Each enum value's palette color as { key, value, color }, filled from the schema.",
            })}
            tones={hole<
              readonly {
                readonly key: string;
                readonly value: string;
                readonly tone:
                  | "default"
                  | "secondary"
                  | "outline"
                  | "success"
                  | "warning"
                  | "error";
              }[]
            >("tones", {
              of: "relatedCollection",
              from: "field-tones",
              required: false,
              doc: "Badge tones for enum or boolean values: key, value and tone. Boolean values are true or false as strings. Omit for plain values.",
            })}
            columns={hole<readonly { key: string; header: string }[]>("columns", {
              of: "relatedCollection",
              from: "row-keys",
              doc: "Columns from the related collection. Defaults to its stored fields.",
            })}
          />
        </Loading>
      </Errored>
    </section>
  );
}
