import { expect, test } from "vitest";

import { printProject, type PrintProjectMetadataV1 } from "../src/print-project";
import ts from "@typescript/typescript6";
import {
  authenticatedAuthoredSourceOccurrencesOf,
  authenticatedSourceMapOccurrencesOf,
  normalizeProjectModules,
  normalizeProjectModulesSync,
} from "../src/project";
import { NormalizeError } from "../src/proto";
import { applyNfOperationsV1 } from "../src/nf-operations";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

test("printProject prints every authored import binding, read or not", async () => {
  const sources = [
    {
      path: "app/card.tsx",
      source: [
        "export function Card(props: { label: string }) {",
        "  return <span>{props.label}</span>;",
        "}",
        "",
      ].join("\n"),
    },
    {
      path: "app/main.tsx",
      source: [
        'import { For, Show } from "solid-js";',
        'import { Card } from "./card";',
        "export function App(props: { rows: string[] }) {",
        "  return <For each={props.rows}>{(row) => <Card label={row} />}</For>;",
        "}",
        "",
      ].join("\n"),
    },
  ] as const;
  const options = { admitsVehicleSpecifier: (specifier: string) => specifier === "solid-js" };
  const project = await normalizeProjectModules(sources, {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...options,
  });

  const printed = printProject(project);
  const main = printed.find((file) => file.path === "app/main.tsx")!.text;
  // Every import statement is an NF node: the unread `Show` binding prints back, as a type binding.
  expect(main).toContain('import { For, type Show } from "solid-js";');
  expect(main).toContain('import { Card } from "./card";');

  const reparsed = await normalizeProjectModules(
    printed.map((file) => ({ path: file.path, source: file.text })),
    { catalogRecords: EMPTY_CATALOG_RECORDS, ...options },
  );
  expect(reparsed.files.map((file) => file.nf.id)).toEqual(project.files.map((file) => file.nf.id));
  expect(printProject(reparsed)).toEqual(printed);
});

test("printed import metadata retains reexports without creating local bindings", async () => {
  const project = await normalizeProjectModules(
    [
      { path: "app/card.tsx", source: "export function Card() { return <span />; }" },
      { path: "app/main.tsx", source: 'export { Card } from "./card";' },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  let metadata: PrintProjectMetadataV1 | undefined;
  const printed = printProject(project, undefined, (file, _text, _spans, row) => {
    if (file.path === "app/main.tsx") metadata = row;
  });
  expect(metadata).toMatchObject({ imports: [] });
  const cold = await normalizeProjectModules(
    printed.map((file) => ({ path: file.path, source: file.text })),
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  expect(cold.files.find((file) => file.path === "app/main.tsx")!.nf).toEqual(
    project.files.find((file) => file.path === "app/main.tsx")!.nf,
  );
});

test("a barrel import statement keeps its one occurrence path after an unrelated NF edit", async () => {
  const sources = [
    { path: "app/a.ts", source: "export interface A { a: number }" },
    { path: "app/b.ts", source: "export interface B { b: number }" },
    {
      path: "app/barrel.ts",
      source: 'export type { A } from "./a"; export type { B } from "./b";',
    },
    {
      path: "app/main.ts",
      source:
        'import type { A, B } from "./barrel"; export type Both = [A, B]; export const answer = 42;',
    },
  ];
  const project = await normalizeProjectModules(sources, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "declaration.create",
        owner: { kind: "module", path: "app/main.ts" },
        placement: {
          kind: "after",
          target: { kind: "declaration", scope: "module", path: "app/main.ts", name: "answer" },
        },
        source: "export const extra = 1;",
      },
    ],
  });
  expect(outcome.kind).toBe("applied");
  if (outcome.kind !== "applied") return;
  const changed = outcome.changed.find((file) => file.path === "app/main.ts")!;
  expect(changed.text).toContain('import type { A, B } from "./barrel";');
  const cold = await normalizeProjectModules(
    sources.map((file) => (file.path === changed.path ? { ...file, source: changed.text } : file)),
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const expected = cold.files.find((file) => file.path === changed.path)!;
  expect(changed.file.nf).toEqual(expected.nf);
  expect(changed.file.imports).toEqual(expected.imports);
  const positions = (file: typeof changed.file, kind: "authored" | "source-map") =>
    (kind === "authored"
      ? authenticatedAuthoredSourceOccurrencesOf(file)
      : authenticatedSourceMapOccurrencesOf(file)
    )?.map((row) => ({
      kind: row.kind,
      occurrencePath: row.occurrencePath,
      start: row.start,
      end: row.end,
    }));
  expect(positions(changed.file, "authored")).toEqual(positions(expected, "authored"));
  expect(positions(changed.file, "source-map")).toEqual(positions(expected, "source-map"));
  // One authored statement is one import node, whatever modules its bindings route to.
  expect(positions(changed.file, "authored")?.filter((row) => row.kind === "ImportDecl")).toEqual([
    { kind: "ImportDecl", occurrencePath: [0], start: 0, end: 37 },
  ]);
});

test.each([
  "export function f() { return 1; } // trail-f",
  "export function App() { return <main />; } /* trail-component */",
  "export const fn = function () { return 1; }; // trail-expression",
  "export interface Item { value: /* type */ number; } // trail-interface",
  "export const value: /* type */ number = 1; // trail-value",
])("printed occurrence spans exclude trailing comments after an edit: %s", async (source) => {
  const path = "app/main.tsx";
  const project = await normalizeProjectModules([{ path, source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "declaration.create",
        owner: { kind: "module", path },
        placement: { kind: "start" },
        source: "const added = 1;",
      },
    ],
  });
  expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
  if (outcome.kind !== "applied") return;
  const changed = outcome.changed[0]!;
  const cold = (
    await normalizeProjectModules([{ path, source: changed.text }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    })
  ).files[0]!;
  expect(changed.file.nf).toEqual(cold.nf);
  expect(changed.file.sourceComments).toEqual(cold.sourceComments);
  expect(authenticatedAuthoredSourceOccurrencesOf(changed.file)).toEqual(
    authenticatedAuthoredSourceOccurrencesOf(cold),
  );
  expect(authenticatedSourceMapOccurrencesOf(changed.file)).toEqual(
    authenticatedSourceMapOccurrencesOf(cold),
  );
});

const inlineImportFiles = [
  {
    path: "app/m.tsx",
    source:
      "export type A = { x: number };\nexport const b = 1;\nexport function C() { return <i />; }\n",
  },
  { path: "app/n.ts", source: "export type N = { n: number };\nexport const n1 = 2;\n" },
  {
    path: "app/bar.ts",
    source:
      'export { b } from "./m";\nexport type { A } from "./m";\nexport { n1 } from "./n";\nexport type { N } from "./n";\n',
  },
];
const exactInlineImports = [
  'import { type A, /* inner-x */ b } from "./m";\n\nexport const v: A | number = b;\n',
  'import type { A } /* inner-y */ from "./m";\n\nexport const v: A | null = null;\n',
  'import /* inner-k */ { type A, b } from "./m";\n\nexport const v: A | number = b;\n',
  'import { type A, b } from /* inner-f */ "./m";\n\nexport const v: A | number = b;\n',
  'import { type A, b } from "./m" /* inner-s */ ;\n\nexport const v: A | number = b;\n',
  'import { type A /* inner-c */ , b } from "./m";\n\nexport const v: A | number = b;\n',
  'import { type /* inner-i */ A, b } from "./m";\n\nexport const v: A | number = b;\n',
  'import { type A, b as /* inner-a */ bb } from "./m";\n\nexport const v: A | number = bb;\n',
  'import { type A, /* inner-r */ type N, b } from "./bar";\n\nexport const v: A | N | number = b;\n',
  'import { type JSX, /* inner-e */ createSignal } from "solid-js";\n\nexport const v: JSX.Element | number = createSignal(1)[0]();\n',
];

test.each(exactInlineImports)(
  "a comment inside a retained import prints byte-exact: %s",
  async (source) => {
    const options = { admitsVehicleSpecifier: (specifier: string) => specifier === "solid-js" };
    const project = await normalizeProjectModules(
      [...inlineImportFiles, { path: "app/main.ts", source }],
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...options },
    );
    const main = project.files.find((file) => file.path === "app/main.ts")!;
    expect(main.sourceComments?.rows[0]).toMatchObject({
      placement: "inline",
      ownerKind: "ImportDecl",
      printSupport: "supported",
    });
    expect(printProject(project).find((file) => file.path === "app/main.ts")!.text).toBe(source);
  },
);

test.each([
  [
    'import { b /* inner-w */, type A } from "./m";',
    'import { type A, b /* inner-w */ } from "./m";',
  ],
  [
    'import { type A, b, /* inner-t */ } from "./m";',
    'import { type A, b /* inner-t */ } from "./m";',
  ],
  [
    'import { b, // inner-z\n  type A } from "./m";',
    'import { // inner-z\ntype A, b } from "./m";',
  ],
])(
  "a comment inside a reordered import keeps its binding slot: %s",
  async (statement, printedStatement) => {
    const source = `${statement}\nexport const v: A | number = b;\n`;
    const project = await normalizeProjectModules(
      [...inlineImportFiles, { path: "app/main.ts", source }],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const text = printProject(project).find((file) => file.path === "app/main.ts")!.text;
    expect(text).toBe(`${printedStatement}\n\nexport const v: A | number = b;\n`);
    const cold = await normalizeProjectModules(
      [...inlineImportFiles, { path: "app/main.ts", source: text }],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const slots = (
      rows:
        | readonly {
            readonly printInlineAnchor?: string;
            readonly printImportBinding?: string;
            readonly printImportSlot?: number;
          }[]
        | undefined,
    ) =>
      rows?.map(({ printInlineAnchor, printImportBinding, printImportSlot }) => ({
        printInlineAnchor,
        printImportBinding,
        printImportSlot,
      }));
    expect(
      slots(cold.files.find((file) => file.path === "app/main.ts")!.sourceComments?.rows),
    ).toEqual(
      slots(project.files.find((file) => file.path === "app/main.ts")!.sourceComments?.rows),
    );
  },
);

test("a comment inside an import with an unused type binding keeps its slot", async () => {
  const source = 'import { type A, /* inner-x */ b } from "./m";\nexport const v = b;\n';
  const project = await normalizeProjectModules(
    [...inlineImportFiles, { path: "app/main.ts", source }],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const text = printProject(project).find((file) => file.path === "app/main.ts")!.text;
  expect(text).toBe('import { type A, /* inner-x */ b } from "./m";\n\nexport const v = b;\n');
  const cold = await normalizeProjectModules(
    [...inlineImportFiles, { path: "app/main.ts", source: text }],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  expect(printProject(cold).find((file) => file.path === "app/main.ts")!.text).toBe(text);
});

test.each([
  ['import /* in-x */ { b } from "./m"; // tr-x', 'import /* in-x */ { b } from "./m"; // tr-x'],
  ['import { /* in-x */ b } from "./m";', 'import { /* in-x */ b } from "./m";'],
  ['import { b /* in-x */ } from "./m";', 'import { b /* in-x */ } from "./m";'],
  ['import { b as /* in-x */ bb } from "./m";', 'import { b as /* in-x */ bb } from "./m";'],
  ['import { b } /* in-x */ from "./m";', 'import { b } /* in-x */ from "./m";'],
  ['import { b } from /* in-x */ "./m";', 'import { b } from /* in-x */ "./m";'],
  ['import { b } from "./m" /* in-x */;', 'import { b } from "./m" /* in-x */ ;'],
  ['import {\n  b, // in-x\n  n1,\n} from "./bar";', 'import { b, // in-x\nn1 } from "./bar";'],
  [
    'import { createSignal /* in-x */ } from "solid-js";',
    'import { createSignal /* in-x */ } from "solid-js";',
  ],
])(
  "an inline comment in a value-only import prints at its slot: %s",
  async (statement, printedStatement) => {
    const options = { admitsVehicleSpecifier: (specifier: string) => specifier === "solid-js" };
    const local = statement.includes(" bb ")
      ? "bb"
      : statement.includes("createSignal")
        ? "createSignal(1)[0]()"
        : statement.includes("n1")
          ? "b + n1"
          : "b";
    const body = `export const v = ${local};\n`;
    const project = await normalizeProjectModules(
      [...inlineImportFiles, { path: "app/main.ts", source: `${statement}\n${body}` }],
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...options },
    );
    const rows = project.files.find((file) => file.path === "app/main.ts")!.sourceComments!.rows;
    // The import statement node owns its comments.
    expect(rows.find((row) => row.text.includes("in-x"))).toMatchObject({
      placement: "inline",
      association: "direct",
      ownerOccurrencePath: "root.0",
      ownerKind: "ImportDecl",
      printSupport: "supported",
    });
    const text = printProject(project).find((file) => file.path === "app/main.ts")!.text;
    expect(text).toBe(`${printedStatement}\n\n${body}`);
    // Nothing moves: the printed text reads the same comment table, in source order.
    const cold = await normalizeProjectModules(
      [...inlineImportFiles, { path: "app/main.ts", source: text }],
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...options },
    );
    const withoutOffsets = (table: typeof rows) =>
      table.map(({ start: _start, end: _end, noteStart: _noteStart, ...row }) => row);
    expect(
      withoutOffsets(cold.files.find((file) => file.path === "app/main.ts")!.sourceComments!.rows),
    ).toEqual(withoutOffsets(rows));
    expect(printProject(cold).find((file) => file.path === "app/main.ts")!.text).toBe(text);
  },
);

test("an import written after code prints in place with its inline comment at its slot", async () => {
  const source = 'export const v = b;\nimport { /* in-x */ b } from "./m";\n';
  const project = await normalizeProjectModules(
    [...inlineImportFiles, { path: "app/main.ts", source }],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  expect(printProject(project).find((file) => file.path === "app/main.ts")!.text).toBe(source);
});

test.each([
  [
    'import { createMemo /* in-x */, createSignal } from "solid-js";\nexport const v = createSignal(1)[0]();\n',
    'import { type createMemo /* in-x */ , createSignal } from "solid-js";\n\nexport const v = createSignal(1)[0]();\n',
  ],
  [
    'import { createMemo /* in-x */ } from "solid-js";\nexport const v = 1;\n',
    'import { type createMemo /* in-x */ } from "solid-js";\n\nexport const v = 1;\n',
  ],
])(
  "an unused package binding prints back as a type binding with its comment at its slot: %j",
  async (source, printed) => {
    const options = { admitsVehicleSpecifier: (specifier: string) => specifier === "solid-js" };
    const project = await normalizeProjectModules([{ path: "app/main.ts", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...options,
    });
    const text = printProject(project).find((file) => file.path === "app/main.ts")!.text;
    expect(text).toBe(printed);
    expect(
      printProject(
        await normalizeProjectModules([{ path: "app/main.ts", source: text }], {
          catalogRecords: EMPTY_CATALOG_RECORDS,
          ...options,
        }),
      )[0]!.text,
    ).toBe(text);
  },
);

test("an inline comment in a namespace import prints at its slot", async () => {
  const options = { admitsVehicleSpecifier: (specifier: string) => specifier === "solid-js" };
  const project = await normalizeProjectModules(
    [
      ...inlineImportFiles,
      {
        path: "app/main.ts",
        source:
          'import /* in-x */ * as solid from "solid-js";\nexport const v = solid.createSignal(1)[0]();\n',
      },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS, ...options },
  );
  expect(printProject(project).find((file) => file.path === "app/main.ts")!.text).toBe(
    'import /* in-x */ * as solid from "solid-js";\n\nexport const v = solid.createSignal(1)[0]();\n',
  );
});

test.each([
  // A trailing comment prints before a note anchored after the same import.
  'import type { A } from "./m"; /* in-x */\n\n// gap-x\n\nexport const v: A | null = null;\n',
  'import { b } from "./m"; // tr-x\n\n// gap-x\n\nexport const v = b;\n',
  // A note before an import prints before the import's leading comment.
  '// gap-x\n\n// lead-x\nimport type { A } from "./m";\n\nexport const v: A | null = null;\n',
  '// gap-x\n\n// lead-x\nimport { b } from "./m";\n\nexport const v = b;\n',
])("notes and direct comments around an import print in source order: %j", async (source) => {
  const project = await normalizeProjectModules(
    [...inlineImportFiles, { path: "app/main.ts", source }],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  expect(printProject(project).find((file) => file.path === "app/main.ts")!.text).toBe(source);
});

const corpusFiles = [
  {
    path: "app/m.tsx",
    source:
      "export type A = { x: number };\nexport type B = { y: number };\nexport const b = 1;\n" +
      "export const c = 2;\nexport function C() { return <i />; }\n",
  },
  { path: "app/bar.ts", source: 'export { b, C } from "./m";\nexport type { A, B } from "./m";\n' },
];
const corpusShapes: readonly (readonly [statement: string, rest: string, body: string])[] = [
  ['import { b } from "./m";', "", "export const v = b;"],
  ['import { b as bb } from "./m";', "", "export const v = bb;"],
  ['import type { A, B as BB } from "./m";', "", "export const v: A | BB | null = null;"],
  ['import { type A, b } from "./m";', "", "export const v: A | number = b;"],
  ['import { type A, b } from "./m";', "", "export const v = b;"],
  [
    'import { C, b } from "./m";',
    "",
    "export const v = b;\nexport function App() { return <C />; }",
  ],
  ['import { type A, b } from "./bar";', "", "export const v: A | number = b;"],
  ['import { b } from "./m";', '\nimport { c } from "./m";', "export const v = b + c;"],
  // Prints as `import "./m";`, so the corpus covers both side-effect spellings.
  ['import {} from "./m";', "", "export const v = 1;"],
];
/** Each token end of one statement: the slots a comment can take inside it. */
const tokenEnds = (statement: string): number[] => {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    statement,
  );
  const ends = new Set<number>([0]);
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan())
    ends.add(scanner.getTokenEnd());
  return [...ends];
};
const insertAt = (statement: string, at: number, comment: string, separator: string): string =>
  `${statement.slice(0, at)}${at > 0 ? " " : ""}${comment}${separator}${statement.slice(at).replace(/^ /u, "")}`;
/** One shape's corpus: a comment at each token end, in five placements. */
const importCommentCorpus = ([statement, rest, body]: (typeof corpusShapes)[number]): string[] =>
  tokenEnds(statement).flatMap((at) => {
    const inside = insertAt(statement, at, "/* in-x */", " ");
    return [
      `${inside}${rest}\n${body}\n`,
      `${insertAt(statement, at, "// in-x", "\n")}${rest}\n${body}\n`,
      `${inside} // tr-x${rest}\n${body}\n`,
      `// ld-x\n${inside}${rest}\n${body}\n`,
      `${inside}${rest}\n\n// gap-x\n\n${body}\n`,
    ];
  });

test.each(corpusShapes)(
  "printing comments in and around import shape %#, %s, is idempotent and reads back the same table",
  (...shape) => {
    const module = (source: string) => {
      const project = normalizeProjectModulesSync(
        [...corpusFiles, { path: "app/main.tsx", source }],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const file = project.files.find((entry) => entry.path === "app/main.tsx")!;
      return {
        file,
        text: printProject(project).find((entry) => entry.path === "app/main.tsx")!.text,
      };
    };
    const anchors = (rows: readonly object[] | undefined) =>
      (rows ?? [])
        .map(
          ({
            start: _start,
            end: _end,
            noteStart: _noteStart,
            ...row
          }: {
            start?: number;
            end?: number;
            noteStart?: number;
          }) => JSON.stringify(row),
        )
        .sort();
    const corpus = importCommentCorpus(shape);
    let printed = 0;
    for (const source of corpus) {
      let first: ReturnType<typeof module>;
      try {
        first = module(source);
      } catch (error) {
        if (error instanceof NormalizeError) continue;
        throw error;
      }
      printed += 1;
      const second = module(first.text);
      expect(second.text, source).toBe(first.text);
      for (const [comment] of source.matchAll(/\/\/ [a-z]+-x|\/\* [a-z]+-x \*\//gu)) {
        expect(first.text.split(comment).length - 1, `${source}: ${comment}`).toBe(1);
      }
      expect(second.file.nf.id, source).toBe(first.file.nf.id);
      // Print can move a comment out of its statement; its anchor reads back unchanged.
      expect(anchors(second.file.sourceComments?.rows), source).toEqual(
        anchors(first.file.sourceComments?.rows),
      );
    }
    expect(printed).toBeGreaterThan(corpus.length / 2);
  },
);
