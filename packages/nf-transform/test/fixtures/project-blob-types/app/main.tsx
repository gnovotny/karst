import { collection } from "karst/db";

export const Doc = collection("doc", {
  title: { type: "text" },
  file: { type: "blob" },
  preview: { type: "blob" },
});
