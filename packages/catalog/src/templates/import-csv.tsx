import { CsvImportAction } from "karst/catalog";
import { type CollectionName, createMany } from "karst/db";
import { currentUser } from "karst/auth";
import { hole } from "karst/templates";

/**
 * Import up to 500 CSV rows after client parsing, conversion and a preview confirmation.
 * Uses the collection's create-fields table and one transactional createMany invocation.
 */
export function ImportCsvAction() {
  return (
    <CsvImportAction
      label="Import CSV"
      collection={hole<CollectionName>("collection", {
        doc: "The collection receiving the imported records.",
      })}
      fields={hole<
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
        doc: "CSV columns match field names or labels. Defaults to the collection's inputs but a multiple enum's, which a CSV cell does not fill; fixed values apply to every row.",
      })}
      run={(rows) =>
        (async (data: readonly Readonly<Record<string, unknown>>[]) => {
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
            owner === undefined
              ? data
              : data.map((row) => ({ ...row, [owner]: user === null ? null : user.id }));
          return createMany({
            collection: hole<CollectionName>("collection", {
              doc: "The collection receiving the imported records.",
            }),
            data: stamped as never,
          });
        })(rows)
      }
    />
  );
}
