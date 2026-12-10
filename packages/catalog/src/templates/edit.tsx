import type { JSX } from "@solidjs/web";
import { CreateRecordForm } from "karst/catalog";
import { type CollectionName, findById, relationshipOptions, update } from "karst/db";
import { Storage } from "karst/storage";
import { hole, optionalMember } from "karst/templates";

/**
 * A row action that loads the current record in a dialog and on save updates only the form fields.
 * Its Edit button is small and secondary; in a RecordList row it is an item of the row's menu. The
 * dialog's title names the record, as in Edit Alex Rivera, when its collection has a title.
 * A link entry of `fields` is a picker over the target collection's records, labelled by their
 * title, for example to move a task to another project. A file entry shows the current file; a
 * file chosen in its place uploads on Save, before the update.
 */
export function EditRecordAction() {
  return (
    <CreateRecordForm
      fields={hole<
        readonly (
          | {
              readonly name: string;
              readonly label: string;
              readonly input: "text" | "number" | "boolean" | "date" | "file";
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
        )[]
      >("fields", {
        of: "collection",
        from: "edit-fields",
        doc: 'The form: one entry per field, either { name, label, input, required } (input text, number, boolean or date), { name, label, input: "enum", required, options, colors } (colors gives each option\'s palette hue as { value, color }; a multiple enum, which holds several values, adds multiple: true, which the fill adds when left out), or a link { name, label, input: "relationship", required, collection } whose name is the stored key, for example projectId, and whose collection is the link\'s target. A blob field\'s entry is a file input, { name, label, input: "file", required }: a file chosen in place of the current one uploads when the form is saved, and Remove clears it; fileAccept sets its types. Defaults to every text, number, boolean, date, enum, link and blob field; JSON fields have no entry. Supply a subset to edit fewer fields.',
      })}
      loadOptions={optionalMember(
        hole<boolean>("relationshipInputs", {
          of: "collection",
          from: "relationship-filters",
          required: false,
          doc: "Set from fields: true when it holds a relationship input.",
        }),
        (field: string) =>
          (async (name: string) => {
            "use server";
            // The client names only the entry; the server's schema check confines the read to the
            // target of one of this collection's stored links.
            return relationshipOptions({
              collection: hole<CollectionName>("collection", {
                doc: "The collection acted on. Inside a RecordList the host fills it with the list's collection.",
              }),
              field: name as never,
            });
          })(field),
      )}
      fileAccept={hole<
        Readonly<
          Record<
            string,
            | "image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
            | "application/pdf,text/plain,text/csv,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation"
          >
        >
      >("fileAccept", {
        of: "collection",
        from: "file-accept",
        required: false,
        doc: 'Each file entry\'s accepted types, by field name: "images" (PNG, JPEG, GIF, WebP, SVG) or "documents" (PDF, plain text, CSV, docx, xlsx, pptx), such as { receipt: "documents" }. A file entry left out accepts images.',
      })}
      grantUpload={optionalMember(
        hole<boolean>("fileInputs", {
          of: "collection",
          from: "file-inputs",
          required: false,
          doc: "Set from fields: true when it holds a file input.",
        }),
        (field: string) =>
          (async (name: string) => {
            "use server";
            // The client names only the entry; the accept list is the fill's, the size cap the host's.
            const accept = hole<
              Readonly<
                Record<
                  string,
                  | "image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
                  | "application/pdf,text/plain,text/csv,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation"
                >
              >
            >("fileAccept", {
              of: "collection",
              from: "file-accept",
              required: false,
              doc: 'Each file entry\'s accepted types, by field name: "images" (PNG, JPEG, GIF, WebP, SVG) or "documents" (PDF, plain text, CSV, docx, xlsx, pptx), such as { receipt: "documents" }. A file entry left out accepts images.',
            })[name];
            // An inherited member such as toString is no list: only a file entry's name grants.
            if (typeof accept !== "string") throw new Error(`${name} has no file input.`);
            return await Storage.grantUpload({ accept });
          })(field),
      )}
      decimals={hole<Readonly<Record<string, number>>>("decimals", {
        of: "collection",
        from: "field-decimals",
        required: false,
        doc: "Filled from the field's decimals; set them on the field.",
      })}
      multiline={hole<readonly string[]>("multiline", {
        of: "collection",
        from: "text-fields",
        doc: "Names of text fields the form shows as a multi-line text area, such as a description. Omit for single-line inputs.",
      })}
      pickerField={hole<string>("pickerField", {
        kind: "field-path",
        of: "collection",
        filter: "relationship",
        required: false,
        doc: "A link entry of fields, by its stored key such as projectId, that picker renders. Give it with picker; omit both for the default option select.",
      })}
      picker={hole<
        (props: {
          readonly label: string;
          readonly required: boolean;
          readonly value: string | undefined;
          readonly onChange: (value: string | undefined) => void;
          readonly loadOptions: () => Promise<
            readonly { readonly value: string; readonly label: string }[]
          >;
        }) => JSX.Element
      >("picker", {
        kind: "external-reference",
        required: false,
        doc: "An exported component, { module, export }, that renders pickerField in place of its option select. It receives label, required, value (the picked row id, or undefined), onChange (picks an id, or clears with undefined) and loadOptions (the target's rows as { value, label }). Give it with pickerField.",
      })}
      loadInitialValues={() =>
        (async (id: string) => {
          "use server";
          const record = await findById({
            collection: hole<CollectionName>("collection", {
              doc: "The collection acted on. Inside a RecordList the host fills it with the list's collection.",
            }),
            id,
            // The record's own title, as _label, heads the dialog.
            labels: true,
          });
          if (record === null) throw new Error("The record no longer exists.");
          return record;
        })(
          hole<string>("rowId", {
            kind: "scope-binding",
            doc: "The id of the row to act on. Directly in a list's rowActions or rowButtons the host binds it to that row.",
          }),
        )
      }
      run={(values) =>
        (async (id: string, data: Readonly<Record<string, unknown>>) => {
          "use server";
          await update({
            collection: hole<CollectionName>("collection", {
              doc: "The collection acted on. Inside a RecordList the host fills it with the list's collection.",
            }),
            id,
            data: data as never,
          });
        })(
          hole<string>("rowId", {
            kind: "scope-binding",
            doc: "The id of the row to act on. Directly in a list's rowActions or rowButtons the host binds it to that row.",
          }),
          values,
        )
      }
      label={hole<string>("label", {
        required: false,
        doc: "The Edit button text and the dialog title. Defaults to Edit.",
      })}
    />
  );
}
