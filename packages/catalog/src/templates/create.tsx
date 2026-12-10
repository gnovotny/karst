import type { JSX } from "@solidjs/web";
import { CreateRecordForm } from "karst/catalog";
import { type CollectionName, create, relationshipOptions } from "karst/db";
import { currentUser } from "karst/auth";
import { Storage } from "karst/storage";
import { hole, optionalMember } from "karst/templates";

// The
// submitted values come from the `fields` table; `create` validates them on the server, so `data`
// is not typed against the collection here.
/**
 * A New button that opens a create dialog for the collection; Create in the dialog creates the
 * record and closes it, and Cancel keeps the draft for the next opening. With `dialog` false the
 * form stands on the page and clears after each create; put it in a CollectionPage's actions,
 * where it takes its own row. Use the dialog form as a CollectionPage action (the page's head) or a
 * RecordList toolbarAction. Each
 * `fields` entry is one form input, or a `fixed` value for a field the form does not ask for. A
 * link entry is a picker over the target collection's records, labelled by their title. A file
 * entry takes one file for a blob field; Create uploads it, then creates the record holding it.
 * Every required field without a default needs an input or a fixed value; JSON fields need a fixed
 * value.
 */
export function CreateRecordAction() {
  return (
    <CreateRecordForm
      dialog={
        hole<boolean>("dialog", {
          required: false,
          doc: "False shows the form on the page, its fields above a submit button whose text is label (default Create), such as a one-field add box among a CollectionPage's actions. Defaults to true: a New button that opens the form in a dialog.",
        }) ?? true
      }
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
        of: "collection",
        from: "create-fields",
        doc: 'The form: one entry per field, either { name, label, input, required } (input text, number, boolean or date), { name, label, input: "enum", required, options, colors } (colors gives each option\'s palette hue as { value, color }; a multiple enum, which holds several values, adds multiple: true, which the fill adds when left out), a link { name, label, input: "relationship", required, collection } whose name is the stored key, for example projectId, and whose collection is the link\'s target, or { name, label, fixed } with a literal value. A blob field\'s entry is a file input, { name, label, input: "file", required }: the chosen file uploads when the form is submitted and the record is created holding it; fileAccept sets its types. Defaults to an input for every collection field that has one, links and files included.',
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
      steps={hole<readonly { readonly label: string; readonly fields: readonly string[] }[]>(
        "steps",
        {
          of: "collection",
          from: "form-steps",
          doc: "Splits the form into pages: [{ label, fields: [names] }, ...] with at least two steps that together name every input entry of fields exactly once; fixed entries are never named. Omit for a single-page form.",
        },
      )}
      run={(values) =>
        (async (data: Readonly<Record<string, unknown>>) => {
          "use server";
          const owner = hole<string>("ownerField", {
            kind: "field-path",
            of: "collection",
            filter: "text",
            required: false,
            doc: "Stamps the current user's id in this text field instead of asking for it; signed out or auth off writes null, which a required field may reject. A stamp, not a boundary: the collection's access rule decides who may create a record.",
          });
          const user = owner === undefined ? null : currentUser();
          const stamped =
            owner === undefined ? data : { ...data, [owner]: user === null ? null : user.id };
          await create({
            collection: hole<CollectionName>("collection", {
              doc: "The collection acted on. Inside a RecordList the host fills it with the list's collection.",
            }),
            data: stamped as never,
          });
        })(values)
      }
      label={hole<string>("label", {
        required: false,
        pointer: true,
        doc: "The button text (default New), also the dialog title (default New record); with dialog false, the submit text (default Create).",
      })}
    />
  );
}
