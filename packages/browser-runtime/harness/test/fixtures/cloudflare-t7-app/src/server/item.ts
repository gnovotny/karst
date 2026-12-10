import { collection } from "karst/db";
export const Item = collection("item", { title: { type: "text", required: true }, note: { type: "text" } });
