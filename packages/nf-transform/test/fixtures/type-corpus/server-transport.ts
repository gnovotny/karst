import { sql } from "drizzle-orm";

// Inline server function transport types: type nodes like every other annotation (S04).
export async function echo() {
  return (async (value: { a: number; b: string[] }, count: number): Promise<{ a: number; tags: readonly string[] }> => {
    "use server";
    return { a: value.a + count, tags: value.b };
  })({ a: 1, b: [] }, 2);
}
// Tagged-template type arguments (admitted in server bodies) are TaggedTemplate atoms today.
export async function count(): Promise<readonly { n: number }[]> {
  "use server";
  return sql<{ n: number }, readonly { n: number }[]>`select 1 as n`;
}
