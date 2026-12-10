import { RecordValue, recordHref } from "karst/catalog";
import type { CollectionName } from "karst/db";
import { hole } from "karst/templates";

/**
 * Shows one field of a bound record, such as RowsEach's or RecordDetail's record, with an optional label.
 * A relationship field read with labels shows the related record's title, linked to its record page.
 */
export function FieldValue() {
  return (
    <div class="grid min-w-0 gap-0.5 text-sm">
      <div class="text-xs font-medium text-muted-foreground">
        {hole<string>("label", {
          required: false,
          doc: "Text shown above the value. Omit to show only the value.",
        })}
      </div>
      <RecordValue
        value={
          (hole<() => Readonly<Record<string, unknown>> | null | undefined>("record", {
            kind: "scope-binding",
            doc: "The record accessor, such as RowsEach's or RecordDetail's record binding.",
          })() ?? {})[
            hole<string>("field", {
              kind: "field-path",
              of: "collection",
              filter: "any",
              doc: "The field shown.",
            })
          ]
        }
        label={
          (
            (
              hole<() => Readonly<Record<string, unknown>> | null | undefined>("record", {
                kind: "scope-binding",
                doc: "The record accessor, such as RowsEach's or RecordDetail's record binding.",
              })() ?? {}
            )._labels as
              | Readonly<Record<string, { readonly label: unknown; readonly collection: string }>>
              | undefined
          )?.[
            hole<string>("field", {
              kind: "field-path",
              of: "collection",
              filter: "any",
              doc: "The field shown.",
            })
          ]?.label
        }
        href={
          (
            (
              hole<() => Readonly<Record<string, unknown>> | null | undefined>("record", {
                kind: "scope-binding",
                doc: "The record accessor, such as RowsEach's or RecordDetail's record binding.",
              })() ?? {}
            )._labels as
              | Readonly<Record<string, { readonly label: unknown; readonly collection: string }>>
              | undefined
          )?.[
            hole<string>("field", {
              kind: "field-path",
              of: "collection",
              filter: "any",
              doc: "The field shown.",
            })
          ] === undefined
            ? undefined
            : recordHref(
                ((
                  hole<() => Readonly<Record<string, unknown>> | null | undefined>("record", {
                    kind: "scope-binding",
                    doc: "The record accessor, such as RowsEach's or RecordDetail's record binding.",
                  })() ?? {}
                )._labels as
                  | Readonly<
                      Record<
                        string,
                        {
                          readonly label: unknown;
                          readonly collection: string;
                          readonly field?: string;
                        }
                      >
                    >
                  | undefined)![
                  hole<string>("field", {
                    kind: "field-path",
                    of: "collection",
                    filter: "any",
                    doc: "The field shown.",
                  })
                ]!.collection,
                // The related record by id and, when the label is its title, by that title.
                {
                  [((
                    hole<() => Readonly<Record<string, unknown>> | null | undefined>("record", {
                      kind: "scope-binding",
                      doc: "The record accessor, such as RowsEach's or RecordDetail's record binding.",
                    })() ?? {}
                  )._labels as
                    | Readonly<
                        Record<
                          string,
                          {
                            readonly label: unknown;
                            readonly collection: string;
                            readonly field?: string;
                          }
                        >
                      >
                    | undefined)![
                    hole<string>("field", {
                      kind: "field-path",
                      of: "collection",
                      filter: "any",
                      doc: "The field shown.",
                    })
                  ]!.field ?? "id"]: ((
                    hole<() => Readonly<Record<string, unknown>> | null | undefined>("record", {
                      kind: "scope-binding",
                      doc: "The record accessor, such as RowsEach's or RecordDetail's record binding.",
                    })() ?? {}
                  )._labels as
                    | Readonly<
                        Record<
                          string,
                          {
                            readonly label: unknown;
                            readonly collection: string;
                            readonly field?: string;
                          }
                        >
                      >
                    | undefined)![
                    hole<string>("field", {
                      kind: "field-path",
                      of: "collection",
                      filter: "any",
                      doc: "The field shown.",
                    })
                  ]!.label,
                  id: String(
                    (hole<() => Readonly<Record<string, unknown>> | null | undefined>("record", {
                      kind: "scope-binding",
                      doc: "The record accessor, such as RowsEach's or RecordDetail's record binding.",
                    })() ?? {})[
                      hole<string>("field", {
                        kind: "field-path",
                        of: "collection",
                        filter: "any",
                        doc: "The field shown.",
                      })
                    ],
                  ),
                },
              )
        }
        data-collection={hole<CollectionName>("collection", {
          doc: "The collection provided by the parent for field specialization.",
        })}
      />
    </div>
  );
}
