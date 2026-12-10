import { normalizeSource } from "@karst/nf-transform/normalize-source";
import type { NormNode } from "@karst/nf-core";
import { expect, test } from "vitest";

import { decodeDatabaseCall, resolveDatabaseImports } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

async function expression(source: string): Promise<NormNode> {
  const root = await normalizeSource(
    `
import { drizzle } from "karst/db";
import * as schema from "karst/db/schema";
import { eq } from "drizzle-orm";
async function run(args) { "use server"; ${source}; }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const fn = root.children.find((node) => node.kind === "FuncDecl")!;
  const block = fn.children.find((node) => node.kind === "Block")!;
  return block.children.at(-1)!.children[0]!;
}

test("generated schema namespace and quoted names resolve by the export roster", async () => {
  const resolved = resolveDatabaseImports(
    [{ local: "schema", imported: "*", specifier: "karst/db/schema" }],
    [
      { specifier: "karst/db/schema", exported: "tasks", entity: "tasks" },
      { specifier: "karst/db/schema", exported: "audit-logs", entity: "audit-logs" },
    ],
  );
  // Sorted by local then export, whatever the roster order: the host re-derives this order.
  expect(resolved.tables).toEqual([
    { local: "schema", exported: "audit-logs", entity: "audit-logs" },
    { local: "schema", exported: "tasks", entity: "tasks" },
  ]);
  const options = {
    databaseLocals: ["drizzle"],
    tables: resolved.tables,
    operators: [{ local: "eq", operator: "eq" as const }],
    argsRoots: ["args"],
  };
  expect(
    decodeDatabaseCall(await expression("drizzle.select().from(schema.tasks)"), options)?.effects,
  ).toEqual([{ kind: "reads", subject: "tasks", tier: "exact" }]);
  expect(
    decodeDatabaseCall(
      await expression('drizzle.insert(schema["audit-logs"]).values({ message: args.message })'),
      options,
    )?.effects,
  ).toEqual([{ kind: "writes", subject: "audit-logs", tier: "exact", fields: ["message"] }]);
  expect(
    decodeDatabaseCall(
      await expression(
        "drizzle.update(schema.tasks).set({ title: args.title }).where(eq(schema.tasks.id, args.id))",
      ),
      options,
    )?.effects,
  ).toEqual([{ kind: "writes", subject: "tasks", tier: "exact", fields: ["title"] }]);
});
