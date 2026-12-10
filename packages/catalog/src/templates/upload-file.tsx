import { ConfirmedUpload } from "karst/catalog";
import { type CollectionName, update } from "karst/db";
import { Storage } from "karst/storage";
import { hole } from "karst/templates";

/** A row action that confirms an upload and stores its blob value in one blob field of the row. */
export function UploadFileAction() {
  return (
    <ConfirmedUpload
      label="Upload file"
      accept={hole<
        | "image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
        | "application/pdf,text/plain,text/csv,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation"
      >("accept", {
        doc: "Images (PNG, JPEG, GIF, WebP, SVG) or documents (PDF, plain text, CSV, docx, xlsx, pptx).",
      })}
      confirmation={`Store the chosen file in ${hole<string>("field", { kind: "field-path", of: "collection", filter: "blob", doc: "The blob field the file is stored in." })} on this record in ${String(hole<CollectionName>("collection", { doc: "The collection acted on. Inside a RecordList the host supplies the list's collection." }))}. A file already there is replaced.`}
      grant={() =>
        (async () => {
          "use server";
          return await Storage.grantUpload({
            accept: hole<
              | "image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
              | "application/pdf,text/plain,text/csv,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation"
            >("accept", {
              doc: "Images (PNG, JPEG, GIF, WebP, SVG) or documents (PDF, plain text, CSV, docx, xlsx, pptx).",
            }),
          });
        })()
      }
      attach={(value) =>
        (async (id: string, file: { readonly ref: string; readonly name?: string }) => {
          "use server";
          await update({
            collection: hole<CollectionName>("collection", {
              doc: "The collection acted on. Inside a RecordList the host supplies the list's collection.",
            }),
            id,
            data: {
              [hole<string>("field", {
                kind: "field-path",
                of: "collection",
                filter: "blob",
                doc: "The blob field the file is stored in.",
              })]: file,
            } as never,
          });
        })(
          hole<string>("rowId", {
            kind: "scope-binding",
            doc: "The id of the row to act on. Directly in a list's rowActions or rowButtons the host binds it to that row.",
          }),
          value,
        )
      }
    />
  );
}
