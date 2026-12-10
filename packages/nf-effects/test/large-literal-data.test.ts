/**
 * Large data in server-reached modules (BUGS #6610). Analysis follows literal data exactly. When
 * that exceeds a bound, it reruns with each large top-level `const` written as literal data kept as
 * its outer container, so a 64 KB table reached from a server function admits. A value still too
 * large to analyze refuses only the analyses that reach its module, and names where it was found.
 */
import type { EntityStatement } from "@karst/nf-core";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { describe, expect, test } from "vitest";

import {
  analyzeModule,
  analyzeProjectCallables,
  type EffectsRejectError,
  isAnalysisBudgetRefusal,
  type ProjectCallableFile,
} from "../src/index";

const collections: readonly EntityStatement[] = [
  { stmt: "entity", name: "tasks", fields: { title: { type: { kind: "string" } } } },
];
const CREATE = { collectionOperationImports: [{ local: "create", operation: "create" as const }] };

const normalize = (source: string) =>
  normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });

/** A record as an app's seed data writes one: strings, numbers, booleans and nested arrays. */
function record(i: number): string {
  const text = (word: string, n: number) => JSON.stringify(`${word} ${i} `.repeat(n));
  return `{ id: "r${i}", name: ${text("name", 2)}, age: ${i}, likes: ${i % 2 === 0}, bio: ${text("bio", 12)}, tags: ["a${i}", "b${i}"], prompts: [{ q: ${text("q", 3)}, a: ${text("a", 4)} }], replies: SHARED }`;
}

/** A data module of `count` records plus the helpers a real one carries next to its table. */
function dataModule(count: number): string {
  return [
    'const SHARED = ["one", "two"];',
    `export const ROWS = [${Array.from({ length: count }, (_, i) => record(i)).join(",\n")}];`,
    'export const ALL = [{ id: "first", name: "First", replies: SHARED }, ...ROWS];',
    "export const IDS = ROWS.filter((row) => row.likes).map((row) => row.id);",
    "export function rowById(id: string) { return ALL.find((row) => row.id === id); }",
    "export function shuffled(): string[] {",
    "  const rest = ROWS.map((row) => row.id);",
    "  for (let i = rest.length - 1; i > 0; i--) {",
    "    const j = Math.floor(Math.random() * (i + 1));",
    "    const t = rest[i]!;",
    "    rest[i] = rest[j]!;",
    "    rest[j] = t;",
    "  }",
    "  return rest;",
    "}",
    "",
  ].join("\n");
}

const ROUTES = [
  'import { create } from "karst/db";',
  'import { rowById } from "./data";',
  "export async function like(id: string) {",
  '  "use server";',
  "  const row = rowById(id);",
  "  if (!row) return false;",
  '  await create({ collection: "tasks", data: { title: row.replies[0] ?? row.name } });',
  "  return true;",
  "}",
  "",
].join("\n");

async function projectFiles(data: string): Promise<ProjectCallableFile[]> {
  return [
    { path: "src/data.ts", module: await normalize(data), imports: [], authority: {} },
    {
      path: "src/routes.ts",
      module: await normalize(ROUTES),
      imports: [{ local: "rowById", imported: "rowById", specifier: "./data" }],
      authority: CREATE,
    },
  ];
}

describe("a large literal-data module a server function reaches", () => {
  test("admits a server function whose analysis reads a 64 KB+ table", async () => {
    const data = dataModule(240);
    expect(data.length).toBeGreaterThan(64 * 1024);
    const files = await projectFiles(data);
    const analysis = analyzeProjectCallables({
      files,
      collections,
      roots: [{ modulePath: "src/routes.ts", localName: "like" }],
    });
    const effects = analysis.closures[0]!.effects;
    expect([...effects.direct, ...effects.transitive]).toContain("writes tasks.title (exact)");
    // Preview impact's ordinary analysis of the data module itself.
    expect(analyzeModule(files[0]!.module).functions.rowById).toBeDefined();
  });

  /** Thirty records: past the summary size, well within the exact bounds. */
  const P30 = `export const P = [${Array.from({ length: 30 }, (_, i) => `{ id: "p${i}", name: "n${i}", tags: ["a"] }`).join(", ")}];`;
  const WRITE = "const p = P.find((r) => r.id === id); if (p) p.name = `seen ${p.name}`;";

  test("a literal within the exact bounds stays exact: a server function writes into its records", async () => {
    const module = await normalize(
      `${P30}\nexport async function run(id: string) { "use server"; ${WRITE} }\n`,
    );
    expect(
      analyzeProjectCallables({
        files: [{ path: "src/p.ts", module, imports: [], authority: {} }],
        roots: [{ modulePath: "src/p.ts", localName: "run" }],
      }).closures,
    ).toHaveLength(1);
  });

  test("ordinary analysis admits a write into its records in a function no server function reaches", async () => {
    const module = await normalize(`${P30}\nexport function markSeen(id: string) { ${WRITE} }\n`);
    expect(analyzeModule(module).functions.markSeen).toBeDefined();
  });

  test("a write into a large literal analyzed as plain data names the literal and the fix", async () => {
    const files = await projectFiles(
      `${dataModule(240)}\nexport async function mark(id: string) { "use server"; const row = ROWS.find((r) => r.id === id); if (row) row.name = "seen"; }\n`,
    );
    let refusal: unknown;
    try {
      analyzeProjectCallables({ files, roots: [{ modulePath: "src/data.ts", localName: "mark" }] });
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({
      code: "KST_ANALYZED_VALUE_TOO_LARGE",
      repair: { id: "write-large-value-as-literal-data" },
      message: expect.stringMatching(
        /in src\/data\.ts reads or builds a value too large to analyze: .*; analyzed with the large literal data [^:]*ROWS[^:]* as plain data, it refuses: .*Copy a record before changing it/,
      ),
    });
    // The same refusal in ordinary analysis is a budget refusal, which preview impact skips.
    expect(() => analyzeModule(files[0]!.module)).toThrow(
      expect.objectContaining({ code: "KST_ANALYZED_VALUE_TOO_LARGE" }),
    );
  });

  test("a summarized literal's members are plain data to built-in calls; storing a function there refuses", async () => {
    // Each route in its own module: one module's function store refuses every read of ROWS there.
    const outcome = async (route: string) => {
      const source = [
        'import { create } from "karst/db";',
        dataModule(240),
        'async function g() { "use server"; await create({ collection: "tasks", data: { title: "x" } }); }',
        `export async function route() { "use server"; ${route} }`,
        "",
      ].join("\n");
      const files: ProjectCallableFile[] = [
        { path: "src/data.ts", module: await normalize(source), imports: [], authority: CREATE },
      ];
      try {
        analyzeProjectCallables({
          files,
          roots: [{ modulePath: "src/data.ts", localName: "route" }],
        });
        return "admitted";
      } catch (error) {
        return (error as { code?: string }).code;
      }
    };
    expect(await outcome('const tags = ROWS[0]!.tags; tags.push("z"); return tags.length;')).toBe(
      "admitted",
    );
    expect(await outcome("(ROWS[0]!.tags as unknown[]).push(g);")).toBe(
      "KST_VALUE_HELD_IN_MODULE_STATE",
    );
  });

  test.each([
    ["a function member", "const C = { a: g, FILL };", "C.a()"],
    ["a spread of a non-literal const", "const C = { ...H, FILL };", "C.h()"],
    ["a non-literal const in an array", "const C = { x: [H], FILL };", "C.x[0]!.h()"],
  ])("a large const with %s stays exact and keeps its effect", async (_name, decl, call) => {
    const filler = Array.from({ length: 70 }, (_, i) => `k${i}: ["v"]`).join(", ");
    const source = [
      dataModule(240),
      "let hits = 0;",
      "function g() { hits += 1; }",
      "const H = { h: g };",
      decl.replace("FILL", filler),
      `export async function act() { "use server"; ${call}; return 1; }`,
      'export async function mark() { "use server"; ROWS[0]!.name = "seen"; }',
      "",
    ].join("\n");
    const module = await normalize(source);
    const files: ProjectCallableFile[] = [
      { path: "src/data.ts", module, imports: [], authority: {} },
    ];
    // The module is analyzed with ROWS as plain data: a write into it refuses.
    expect(() =>
      analyzeProjectCallables({ files, roots: [{ modulePath: "src/data.ts", localName: "mark" }] }),
    ).toThrow(expect.objectContaining({ code: "KST_ANALYZED_VALUE_TOO_LARGE" }));
    const effects = analyzeProjectCallables({
      files,
      roots: [{ modulePath: "src/data.ts", localName: "act" }],
    }).closures[0]!.effects;
    expect([...effects.direct, ...effects.transitive]).toContain("writes module:hits (exact)");
  });

  test("an exact literal's long strings do not count against the analysis bounds", async () => {
    const strings = Array.from({ length: 20 }, (_, i) => JSON.stringify(`${i} `.repeat(2000)));
    const source = [
      `export const TEXTS = [${strings.join(", ")}];`,
      'export async function longest() { "use server"; return TEXTS.find((text) => text.length > 3000) ?? ""; }',
      "",
    ].join("\n");
    expect(source.length).toBeGreaterThan(64 * 1024);
    const module = await normalize(source);
    expect(() =>
      analyzeProjectCallables({
        files: [{ path: "src/texts.ts", module, imports: [], authority: {} }],
        roots: [{ modulePath: "src/texts.ts", localName: "longest" }],
      }),
    ).not.toThrow();
  });
});

describe("a module analyzed with its large literal data as plain data", () => {
  /** The refusal `route` gets in a module holding `rows` literal records, as code and message. */
  const refusalWith = async (rows: number, route: string) => {
    const source = [
      dataModule(rows),
      `export async function route() { "use server"; ${route} }`,
      "",
    ];
    const files: ProjectCallableFile[] = [
      {
        path: "src/data.ts",
        module: await normalize(source.join("\n")),
        imports: [],
        authority: {},
      },
    ];
    try {
      analyzeProjectCallables({
        files,
        roots: [{ modulePath: "src/data.ts", localName: "route" }],
      });
    } catch (error) {
      const { code, message, repair } = error as EffectsRejectError;
      return { code, message, repair, budget: isAnalysisBudgetRefusal(error) };
    }
    throw new Error("route admitted");
  };

  test.each([
    ["an unmodelled built-in member", "const m = new Map<string, number>(); m.clear(); return 1;"],
    [
      "an assignment into a value not from the literal",
      "const o = 1 as unknown as { x: number }; o.x = 2;",
    ],
  ])("refuses %s with its own code and repair, as a small module does", async (_name, route) => {
    const small = await refusalWith(3, route);
    expect(small.budget).toBe(false);
    expect(await refusalWith(240, route)).toEqual(small);
  });
});

describe("a value too large to analyze", () => {
  /** Records built by calls are followed exactly, so enough of them exceed the bounds. */
  const rowsModule = (built: boolean) =>
    [
      `export const ROWS = [${Array.from(
        { length: 200 },
        (_, i) =>
          `{ id: ${built ? `String(${i})` : `"${i}"`}, name: "${"n".repeat(i % 40)}", tags: ["${"t".repeat(i % 7)}"], meta: { k: "${"v".repeat(i % 13)}" } }`,
      ).join(", ")}];`,
      'export async function count(id: string) { "use server"; return ROWS.filter((row) => row.id === id).length; }',
      "",
    ].join("\n");
  const HELLO = 'export async function hello() { "use server"; return 1; }\n';

  test("refuses only the analyses that reach its module, naming the module and declaration", async () => {
    const files: ProjectCallableFile[] = [
      {
        path: "src/rows.ts",
        module: await normalize(rowsModule(true)),
        imports: [],
        authority: {},
      },
      { path: "src/hello.ts", module: await normalize(HELLO), imports: [], authority: {} },
    ];
    expect(
      analyzeProjectCallables({
        files,
        roots: [{ modulePath: "src/hello.ts", localName: "hello" }],
      }).closures,
    ).toHaveLength(1);
    let refusal: unknown;
    try {
      analyzeProjectCallables({
        files,
        roots: [{ modulePath: "src/rows.ts", localName: "count" }],
      });
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({
      code: "KST_ANALYZED_VALUE_TOO_LARGE",
      fault: "user",
      message: expect.stringContaining(
        "count in src/rows.ts reads or builds a value too large to analyze",
      ),
      repair: {
        id: "write-large-value-as-literal-data",
        params: { localName: "count", modulePath: "src/rows.ts" },
      },
    });
  });

  test("refuses as the exact analysis when the summarizing one also exceeds a bound", async () => {
    // Exact: `COPY` exceeds a bound. Summarizing `TABLE` admits `COPY`, but `count` exceeds one.
    const source = [
      'const SHARED = ["one", "two"];',
      `export const TABLE = [${Array.from({ length: 240 }, (_, i) => record(i)).join(",\n")}];`,
      "export const COPY = TABLE.map((row) => ({ ...row }));",
      rowsModule(true),
    ].join("\n");
    const module = await normalize(source);
    expect(() => analyzeModule(module)).toThrow(
      /^KST_ANALYZED_VALUE_TOO_LARGE: COPY reads or builds a value too large to analyze/,
    );
  });

  test("admits once the data is written as literal data, as the repair says", async () => {
    const module = await normalize(rowsModule(false));
    expect(
      analyzeProjectCallables({
        files: [{ path: "src/rows.ts", module, imports: [], authority: {} }],
        roots: [{ modulePath: "src/rows.ts", localName: "count" }],
      }).closures,
    ).toHaveLength(1);
  });
});
