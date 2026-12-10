import { GET } from "@solidjs/web/server-functions";
import { create, find, findById, remove } from "karst/db";

export type Row = { id: string; title: string; note?: string | null; by: string; mode?: string | null };
export const listItems = GET(async (): Promise<Row[]> => {
  "use server";
  return find({ collection: "item" });
});
export const getItem = GET(async (id: string): Promise<Row | null> => {
  "use server";
  return findById({ collection: "item", id });
});
export async function addItem(title: string) {
  "use server";
  const row = await create({ collection: "item", data: { title } });
  return { ...row, runtime: typeof navigator === "undefined" ? "none" : navigator.userAgent };
}
export async function removeItem(id: string) {
  "use server";
  "use autocommit";
  await remove({ collection: "item", id });
  return true;
}
