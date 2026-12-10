"use server";

import { sql } from "drizzle-orm";
import { find } from "karst/db";

// Lists people.
export async function listPeople() {
  return find({ collection: "people" });
}

export async function countPeople(): Promise<number> {
  const rows = await listPeople();
  return rows.length;
}

export async function describePeople(limit: number) {
  return sql`select ${limit} from people where n = ${await countPeople()}`;
}
