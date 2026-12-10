import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";

import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { GROUPS } from "./fixtures/groups";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

// Conformance family: normalization goldens · hash stability across
// formatting/comments.

const GOLDEN_PATH = join(dirname(fileURLToPath(import.meta.url)), "goldens", "normalize.json");
const UPDATE = process.env["UPDATE_GOLDENS"] === "1";

interface Golden {
  id: string;
  print: string;
}

function loadGoldens(): Record<string, Golden> {
  return JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as Record<string, Golden>;
}

describe("hash stability: every variant in a group shares one root id", () => {
  for (const group of GROUPS) {
    test(group.name, async () => {
      const roots = await Promise.all(
        group.variants.map((src) =>
          normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }),
        ),
      );
      const ids = roots.map((r) => r.id);
      for (const id of ids) {
        expect(id, `variant diverged in group ${group.name}`).toBe(ids[0]);
        expect(id).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      }
      const prints = roots.map((r) =>
        printModule(r, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      );
      for (const p of prints) expect(p).toBe(prints[0]);
    });
  }
});

describe("structural changes diverge (near-miss controls)", () => {
  for (const group of GROUPS.filter((g) => g.differs?.length)) {
    test(group.name, async () => {
      const base = (
        await normalizeSource(group.variants[0]!, { catalogRecords: EMPTY_CATALOG_RECORDS })
      ).id;
      for (const src of group.differs!) {
        const other = (await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS })).id;
        expect(other, `must differ from ${group.name}: ${src}`).not.toBe(base);
      }
    });
  }
});

test("tagged templates preserve their call form across canonical print", async () => {
  const source = `async function run(args) {
  "use server";
  return sql\`select * from app.task where id = \${args.id}\`;
}`;
  const first = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const printed = printModule(first, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  const second = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });

  expect(printed).toContain("sql`select * from app.task where id = ${args.id}`");
  expect(second.id).toBe(first.id);
  expect(second).toEqual(first);
});

test("tagged templates cannot reach the interpreted or client tier", async () => {
  await expect(
    normalizeSource("function run() { return sql`select 1`; }", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }),
  ).rejects.toMatchObject({
    code: "KST_UNSUPPORTED_SOURCE_FORM",
  });

  const typed = await normalizeSource(
    `export async function run(id: string): Promise<string> {
  "use server";
  return sql\`select \${id}\`;
}`,
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  expect(typed.children.some((node) => node.kind === "InlineServerCallableDecl")).toBe(false);
  expect(typed.children.find((node) => node.kind === "FuncDecl")?.atoms).toEqual([
    "run",
    "server",
    "async",
  ]);
});

test.each([
  ['async function run() { "use server"; return sql`line\\n`; }'],
  ['async function run() { "use server"; return sql`invalid\\xZ`; }'],
])("tagged templates refuse raw/cooked spellings the NF cannot preserve", async (source) => {
  await expect(
    normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
  ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
});

describe("normalization goldens (frozen root id + canonical print)", () => {
  test("goldens are current", async () => {
    const actual: Record<string, Golden> = {};
    for (const group of GROUPS) {
      const root = await normalizeSource(group.variants[0]!, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      actual[group.name] = {
        id: root.id,
        print: printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      };
    }
    if (UPDATE) {
      mkdirSync(dirname(GOLDEN_PATH), { recursive: true });
      writeFileSync(GOLDEN_PATH, `${JSON.stringify(actual, null, 2)}\n`);
      return;
    }
    const retained = loadGoldens();
    const expected = Object.fromEntries(GROUPS.map((group) => [group.name, retained[group.name]]));
    expect(actual).toEqual(expected);
  });
});
