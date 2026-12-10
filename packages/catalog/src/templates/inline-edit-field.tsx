import { InlineField } from "karst/catalog";
import { type CollectionName, update } from "karst/db";
import { hole } from "karst/templates";

/** Edits one writable scalar field in place, using RecordDetail's loaded record. */
export function InlineEditField() {
  return (
    <InlineField
      id={hole<() => string | undefined>("id", {
        kind: "scope-binding",
        doc: "RecordDetail's selected id accessor.",
      })()}
      record={hole<() => Readonly<Record<string, unknown>> | null | undefined>("record", {
        kind: "scope-binding",
        doc: "RecordDetail's loaded record accessor.",
      })()}
      field={hole<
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
      >("input", {
        of: "field",
        from: "edit-fields",
        doc: "The chosen field's schema-derived input, options with their colors, multiple for a multiple enum, and requiredness.",
      })}
      run={(id, value) =>
        (async (id: string, value: unknown) => {
          "use server";
          await update({
            collection: hole<CollectionName>("collection", {
              doc: "The parent collection provided by RecordDetail.",
            }),
            id,
            data: {
              [hole<string>("field", {
                kind: "field-path",
                of: "collection",
                filter: "editable-scalar",
                doc: "A writable text, number, boolean, date or enum field, a multiple enum too.",
              })]: value,
            } as never,
          });
        })(id, value)
      }
    />
  );
}
