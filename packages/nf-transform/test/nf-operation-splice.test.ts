/**
 * NF operations splice an authored module at its changed units:
 * bytes outside the units are kept, a failed guard passes the change
 * to the enclosing unit and past the module to a whole print, and every outcome has cold parity.
 */
import { describe, expect, test } from "vitest";
import { nodeAtPath, type NormNode } from "@karst/nf-core";

import {
  NF_MODULE_TEXT_BOUND_V1,
  applyNfOperationsV1,
  nfLineDiffHunksV1,
  nfModuleChangesV1,
  nfModuleTextV1,
  nfStatementLinesV1,
  renderNfModuleHunksV1,
  renderNfSpliceHunksV1,
  type NfAreaRecordV1,
  type NfChangedModuleV1,
  type NfNodeHandleV1,
  type NfOperationV1,
} from "../src/nf-operations";
import { areaBlocksOfV1, areaJsdocLinesV1 } from "../src";
import { printProject } from "../src/print-project";
import {
  authenticatedAuthoredSourceTextOf,
  authenticatedSourceMapOccurrencesOf,
  issuedNormalizationOfV1,
  issuedSpansOfV1,
  normalizationSidecarOfV1,
  normalizeProjectModulesSync,
  restoreNormalizedFileV1,
  restoreNormalizedProjectFilesV1,
  sourceCommentFingerprintV1,
  type NormFile,
  type ProjectSource,
} from "../src/project";
import { spliceChangedModuleV1 } from "../src/nf-operations/splice";
import { expectOutcomeColdParity } from "./support/operation-parity";
import {
  assemblyMarker,
  assemblyRecordFixture,
  instanceMarker,
  instanceRecordFixture,
} from "./support/assembly-record";
import { FIXTURE_CATALOG_RECORDS } from "./support/catalog-records";

const OPTIONS = { admitsVehicleSpecifier: () => true };
const MAIN_PATH = "app/main.tsx";
const APP = { kind: "component", path: MAIN_PATH, name: "App" } as const;
const declaration = (name: string) =>
  ({ kind: "declaration", scope: "module", path: MAIN_PATH, name }) as const;

const BASE: ProjectSource = [
  {
    path: "app/card.tsx",
    source:
      "export function Card(props: { title: string }) {\n  return <h1>{props.title}</h1>;\n}\n",
  },
  {
    path: "app/util.ts",
    source:
      "export function helper(n: number): string {\n  return String(n);\n}\n\nexport type Item = {\n  id: string;\n};\n",
  },
];

/** Hand-formatted: single quotes, a multi-line import, an element on one line, a multi-line and a one-line array. */
const MAIN = `import { createSignal } from 'solid-js';
import {
  Card,
} from "./card";
import { helper } from "./util";

const items = [
  { label: "Home", href: "/" },
  { label: "About", href: "/about" },
];

const flags = [1, 2];

function tally() {
  const first = helper(1)
  const gone = 9;
  [first].forEach(String);
  return items.length + flags.length;
}

export default function App() {
  const [count, setCount] = createSignal(0);
  const label = helper(count());
  if (count() > 1) {
    setCount(0);
  }
  return (
    <div class="x">
      <Card title={label} />
      <span>{count() + 1}</span>
      {tally()}
    </div>
  );
}
`;

function fixture(main: string) {
  const sources = [...BASE, { path: MAIN_PATH, source: main }];
  return {
    sources,
    project: normalizeProjectModulesSync(sources, {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...OPTIONS,
    }),
  };
}

/** The top-level statement lines of `main` as normalization issued its file. */
const statementLines = (main: string) =>
  nfStatementLinesV1(fixture(main).project.files.find((entry) => entry.path === MAIN_PATH)!);

function handle(main: string, pick: (node: NormNode) => boolean): NfNodeHandleV1 {
  const file = fixture(main).project.files.find((entry) => entry.path === MAIN_PATH)!;
  const found: NormNode[] = [];
  const visit = (node: NormNode): void => {
    if (pick(node)) found.push(node);
    node.children.forEach(visit);
  };
  visit(file.nf);
  if (found.length !== 1) throw new Error(`expected one node, found ${found.length}`);
  return { kind: "node", path: MAIN_PATH, id: found[0]!.id };
}
const element = (tag: string) => (node: NormNode) =>
  node.kind === "Element" && node.atoms[0] === tag;
const literal = (kind: string, value: string) => (node: NormNode) =>
  node.kind === kind && node.atoms[0] === value;

/** Applies `operations` to `main`: cold parity of the outcome, and the changed main module with its hunks applied. */
function edit(
  operations: readonly NfOperationV1[],
  main = MAIN,
  reprint = false,
): NfChangedModuleV1 {
  const { sources, project } = fixture(main);
  const outcome = applyNfOperationsV1({
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    files: project.files,
    operations,
    reprint,
  });
  if (outcome.kind !== "applied") throw new Error(`refused: ${JSON.stringify(outcome.diagnostic)}`);
  expectOutcomeColdParity(outcome, sources, {
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    ...OPTIONS,
  });
  const changed = outcome.changed.find((entry) => entry.path === MAIN_PATH)!;
  if (changed.hunks !== undefined) {
    let applied = "";
    let cursor = 0;
    for (const hunk of changed.hunks) {
      applied += main.slice(cursor, hunk.start) + hunk.text;
      cursor = hunk.end;
    }
    expect(applied + main.slice(cursor)).toBe(changed.text);
    expect(changed.reprinted).toBeUndefined();
    // The same module with CRLF line endings splices to the same text with CRLF line endings.
    if (!main.includes("\r")) {
      const crlf = (text: string) => text.replaceAll("\n", "\r\n");
      const other = fixture(crlf(main));
      const again = applyNfOperationsV1({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        files: other.project.files,
        operations,
        reprint,
      });
      if (again.kind !== "applied")
        throw new Error(`refused with CRLF: ${JSON.stringify(again.diagnostic)}`);
      expectOutcomeColdParity(again, other.sources, {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      });
      const twin = again.changed.find((entry) => entry.path === MAIN_PATH)!;
      expect(twin.reprinted).toBeUndefined();
      expect(twin.text).toBe(crlf(changed.text));
    }
  }
  return changed;
}

/**
 * `diff`'s `@@` blocks applied in order to `source` the way `apply_patch` (ordered) applies them:
 * a block's anchor is searched from the cursor, then its old lines from the line after the anchor.
 */
function applyHunkText(source: string, diff: string): string {
  const lines = source.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const blocks: { anchor?: string; rows: string[] }[] = [];
  for (const row of diff.split("\n")) {
    if (row.startsWith("@@"))
      blocks.push({ ...(row.length > 2 ? { anchor: row.slice(3) } : {}), rows: [] });
    else blocks.at(-1)!.rows.push(row);
  }
  const seek = (pattern: readonly string[], from: number): number => {
    for (let at = from; at + pattern.length <= lines.length; at += 1)
      if (pattern.every((line, offset) => lines[at + offset] === line)) return at;
    throw new Error(`no match for ${JSON.stringify(pattern)} from ${from}`);
  };
  let cursor = 0;
  for (const block of blocks) {
    if (block.anchor !== undefined) cursor = seek([block.anchor], cursor) + 1;
    const olds = block.rows.filter((row) => !row.startsWith("+")).map((row) => row.slice(1));
    const news = block.rows.filter((row) => !row.startsWith("-")).map((row) => row.slice(1));
    const start = olds.length === 0 ? lines.length : seek(olds, cursor);
    lines.splice(start, olds.length, ...news);
    cursor = start + news.length;
  }
  return `${lines.join("\n")}\n`;
}

/** `main` with each `[from, to]` replaced once. */
function rewritten(main: string, ...changes: readonly (readonly [string, string])[]): string {
  let text = main;
  for (const [from, to] of changes) {
    expect(text.split(from).length - 1, from).toBe(1);
    text = text.replace(from, to);
  }
  return text;
}

describe("spliced units", () => {
  test("an inserted element and statement add two lines; every other byte is kept", () => {
    const changed = edit([
      { kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<hr />" },
      {
        kind: "declaration.create",
        owner: APP,
        placement: { kind: "start" },
        source: "const extra = helper(2);",
      },
    ]);
    expect(changed.text).toBe(
      rewritten(
        MAIN,
        ["  const [count, setCount]", "  const extra = helper(2);\n  const [count, setCount]"],
        ["      {tally()}\n", "      {tally()}\n      <hr />\n"],
      ),
    );
    expect(changed.hunks).toHaveLength(2);
    expect(renderNfSpliceHunksV1(MAIN, changed.hunks!, statementLines(MAIN))).toBe(
      [
        "@@",
        " ",
        " export default function App() {",
        "+  const extra = helper(2);",
        "   const [count, setCount] = createSignal(0);",
        "   const label = helper(count());",
        "@@",
        "       <span>{count() + 1}</span>",
        "       {tally()}",
        "+      <hr />",
        "     </div>",
        "   );",
      ].join("\n"),
    );
  });

  test("rendered hunks hold every changed line; near changes share one block", () => {
    const changed = edit([
      { kind: "jsx.remove", target: handle(MAIN, element("Card")) },
      { kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<hr />" },
    ]);
    expect(renderNfSpliceHunksV1(MAIN, changed.hunks!, statementLines(MAIN), 1)).toBe(
      [
        "@@",
        " import { createSignal } from 'solid-js';",
        "-import {",
        "-  Card,",
        '-} from "./card";',
        ' import { helper } from "./util";',
        "@@ export default function App() {",
        '     <div class="x">',
        "-      <Card title={label} />",
        "       <span>{count() + 1}</span>",
        "       {tally()}",
        "+      <hr />",
        "     </div>",
      ].join("\n"),
    );
    const last = edit(
      [
        {
          kind: "declaration.create",
          owner: { kind: "module", path: MAIN_PATH },
          placement: { kind: "after", target: APP },
          source: "const last = 1;",
        },
      ],
      MAIN.trimEnd(),
    );
    // A lone `}` closes several declarations, so the block widens until its lines occur once.
    expect(
      renderNfSpliceHunksV1(MAIN.trimEnd(), last.hunks!, statementLines(MAIN.trimEnd()), 1),
    ).toBe(["@@", "   );", " }", "+const last = 1;"].join("\n"));
    expect(nfModuleChangesV1(fixture(MAIN.trimEnd()).project.files, [last])).toEqual([
      {
        path: MAIN_PATH,
        change: "spliced",
        lineCount: 35,
        changedLines: [[35, 35]],
        diff: ["@@", "   );", " }", "+const last = 1;"].join("\n"),
      },
    ]);
  });

  test("hunks that share a line render as one change of that line", () => {
    const source = "const a = 1;\nexport const x = <><Card /><Card /></>;\nconst b = 2;\n";
    const at = source.indexOf("Card");
    const second = source.indexOf("Card", at + 4);
    const hunks = [
      { start: at, end: at + 4, text: "Tile" },
      { start: second, end: second + 4, text: "Tile" },
    ];
    expect(renderNfSpliceHunksV1(source, hunks, [], 1)).toBe(
      [
        "@@",
        " const a = 1;",
        "-export const x = <><Card /><Card /></>;",
        "+export const x = <><Tile /><Tile /></>;",
        " const b = 2;",
      ].join("\n"),
    );
  });

  // A rewritten instance declaration whose marker and one line changed (sweep17 physio field add).
  test("a hunk that rewrites a whole statement shows only its changed lines", () => {
    const body = (marker: string, w: string) =>
      `/** @marker ${marker} */\nexport function Page() {\n  const x = 1;\n  const y = 2;\n` +
      `  const z = 3;\n  const w = ${w};\n  return x;\n}\n`;
    const old = body("r:1", "4");
    const source = `const a = 1;\n${old}const b = 2;\n`;
    const start = source.indexOf(old);
    const hunks = [{ start, end: start + old.length, text: body("r:2", "5") }];
    expect(renderNfModuleHunksV1(source, hunks, [], 1)).toEqual({
      diff: [
        "@@",
        " const a = 1;",
        "-/** @marker r:1 */",
        "+/** @marker r:2 */",
        " export function Page() {",
        "@@",
        "   const z = 3;",
        "-  const w = 4;",
        "+  const w = 5;",
        "   return x;",
      ].join("\n"),
      changedLines: [
        [2, 2],
        [7, 7],
      ],
    });
  });

  test("an import binding rewrites its import statement only", () => {
    const changed = edit([
      {
        kind: "module.import.ensure",
        module: { kind: "module", path: MAIN_PATH },
        binding: {
          kind: "project",
          declaration: { kind: "declaration", scope: "module", path: "app/util.ts", name: "Item" },
        },
      },
      {
        kind: "declaration.create",
        owner: { kind: "module", path: MAIN_PATH },
        placement: { kind: "after", target: declaration("flags") },
        source: "const picked: Item | null = null;",
      },
    ]);
    expect(changed.text).toBe(
      rewritten(
        MAIN,
        ['import { helper } from "./util";', 'import { type Item, helper } from "./util";'],
        ["const flags = [1, 2];\n", "const flags = [1, 2];\nconst picked: Item | null = null;\n"],
      ),
    );
  });

  test("a new import above a changed component leaves the component to its own diff", () => {
    const main =
      'import { helper } from "./util";\n\nexport default function App() {\n  const a   =   helper(1);\n  return (\n' +
      '    <div>\n      <b>{a}</b>\n      {" "}\n    </div>\n  );\n}\n';
    const changed = edit(
      [
        {
          kind: "module.import.ensure",
          module: { kind: "module", path: MAIN_PATH },
          binding: {
            kind: "project",
            declaration: { kind: "component", path: "app/card.tsx", name: "Card" },
          },
        },
        {
          kind: "jsx.insert",
          parent: handle(main, element("div")),
          placement: { kind: "first" },
          source: '<Card title="x" />',
        },
      ],
      main,
    );
    expect(changed.text).toBe(
      rewritten(
        main,
        ['"./util";\n', '"./util";\nimport { Card } from "./card";\n'],
        ["    <div>\n", '    <div>\n      <Card title="x" />\n'],
      ),
    );
    // The component printed as a unit: a string-literal child keeps its source-map row.
    expect(
      edit(
        [
          {
            kind: "declaration.replace",
            target: handle(main, (node) => node.kind === "VarDecl"),
            source: "const a = helper(2);",
          },
          { kind: "jsx.replace", target: handle(main, element("b")), source: "<i />" },
        ],
        main,
      ).text,
    ).toContain('{" "}');
  });

  test("removing the last use of an import removes its statement's lines", () => {
    const changed = edit([{ kind: "jsx.remove", target: handle(MAIN, element("Card")) }]);
    expect(changed.text).toBe(
      rewritten(
        MAIN,
        ['import {\n  Card,\n} from "./card";\n', ""],
        ["      <Card title={label} />\n", ""],
      ),
    );
  });

  test("a change inside a unit rewrites that unit: an element on one line, an array element on its own line", () => {
    const changed = edit([
      {
        kind: "expression.replace",
        target: handle(MAIN, literal("StrLit", "About")),
        source: '"Info"',
      },
      {
        kind: "expression.replace",
        target: handle(
          MAIN,
          (node) =>
            node.kind === "Binary" && node.atoms[0] === "+" && node.children[1]!.kind === "NumLit",
        ),
        source: "count() * 2",
      },
    ]);
    expect(changed.text).toBe(
      rewritten(
        MAIN,
        ['  { label: "About", href: "/about" },', '  { label: "Info", href: "/about" },'],
        ["      <span>{count() + 1}</span>", "      <span>\n        {count() * 2}\n      </span>"],
      ),
    );
  });

  test("a change inside an object member on its own line rewrites that line; the object's last comma is neither added nor dropped", () => {
    const object = (close: string) =>
      `const flags = [1, 2];\n\nconst settings = {\n  title:   "Front",\n  retries: 3${close}\n};`;
    for (const close of ["", ","]) {
      const main = rewritten(MAIN, ["const flags = [1, 2];", object(close)]);
      const changed = edit(
        [
          {
            kind: "expression.replace",
            target: handle(main, literal("StrLit", "Front")),
            source: '"Start"',
          },
          { kind: "expression.replace", target: handle(main, literal("NumLit", "3")), source: "4" },
        ],
        main,
      );
      expect(changed.text).toBe(
        rewritten(
          main,
          ['  title:   "Front",', '  title: "Start",'],
          [`  retries: 3${close}\n`, `  retries: 4${close}\n`],
        ),
      );
    }
  });

  test.each<{ label: string; operations: readonly NfOperationV1[]; text: string }>([
    {
      label: "insert, then replace the inserted element",
      operations: [
        {
          kind: "jsx.insert",
          parent: APP,
          placement: { kind: "first" },
          source: "<p>one</p>",
          as: "added",
        },
        { kind: "jsx.replace", target: { kind: "alias", name: "added" }, source: "<b />" },
      ],
      text: rewritten(MAIN, ['    <div class="x">\n', '    <div class="x">\n      <b />\n']),
    },
    {
      label: "insert, then remove the inserted element",
      operations: [
        {
          kind: "jsx.insert",
          parent: APP,
          placement: { kind: "first" },
          source: "<p>one</p>",
          as: "added",
        },
        {
          kind: "declaration.create",
          owner: APP,
          placement: { kind: "start" },
          source: "const extra = 1;",
        },
        { kind: "jsx.remove", target: { kind: "alias", name: "added" } },
      ],
      text: rewritten(MAIN, [
        "  const [count, setCount]",
        "  const extra = 1;\n  const [count, setCount]",
      ]),
    },
    {
      label: "repeated sibling inserts and a removal under one element",
      operations: [
        { kind: "jsx.insert", parent: APP, placement: { kind: "first" }, source: "<i />" },
        { kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<b />" },
        { kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<u />" },
        { kind: "jsx.remove", target: handle(MAIN, element("span")) },
      ],
      text: rewritten(
        MAIN,
        ['    <div class="x">\n', '    <div class="x">\n      <i />\n'],
        ["      <span>{count() + 1}</span>\n", ""],
        ["      {tally()}\n", "      {tally()}\n      <b />\n      <u />\n"],
      ),
    },
    {
      label: "a statement and an element below it under one component",
      operations: [
        {
          kind: "declaration.replace",
          target: handle(
            MAIN,
            (node) =>
              node.kind === "VarDecl" &&
              node.children[0]!.kind === "Ident" &&
              node.children[0]!.atoms[0] === "label",
          ),
          source: "const label = helper(count() + 1);",
        },
        {
          kind: "jsx.insert",
          parent: handle(MAIN, element("span")),
          placement: { kind: "last" },
          source: "<i />",
        },
      ],
      text: rewritten(
        MAIN,
        ["  const label = helper(count());", "  const label = helper(count() + 1);"],
        ["<span>{count() + 1}</span>", "<span>{count() + 1}<i /></span>"],
      ),
    },
  ])("a batch splices each changed unit once: $label", ({ operations, text }) => {
    expect(edit(operations).text).toBe(text);
  });

  test("a property set on a child element on its own lines rewrites that element only; a text set, its text", () => {
    const main = rewritten(MAIN, ["      {tally()}\n", "      {tally()}\n      <p>Hello</p>\n"]);
    const card = handle(main, element("Card"));
    const p = handle(main, element("p"));
    const property = edit(
      [{ kind: "jsx.property.set", target: card, name: "title", valueExpression: '"Hi"' }],
      main,
    );
    expect(property.text).toBe(
      rewritten(main, ["      <Card title={label} />", '      <Card title="Hi" />']),
    );
    expect(property.hunks).toEqual([
      {
        start: main.indexOf("      <Card"),
        end: main.indexOf("      <span>"),
        text: '      <Card title="Hi" />\n',
      },
    ]);
    const text = edit(
      [{ kind: "jsx.content.set", target: p, content: { kind: "text", text: "Welcome home!" } }],
      main,
    );
    expect(text.text).toBe(rewritten(main, ["<p>Hello</p>", "<p>Welcome home!</p>"]));
    expect(text.hunks).toEqual([
      { start: main.indexOf("Hello"), end: main.indexOf("Hello") + 5, text: "Welcome home!" },
    ]);
    // An appended property and a new text of one element are one unit.
    const both = edit(
      [
        { kind: "jsx.property.set", target: p, name: "class", valueExpression: '"text-2xl"' },
        { kind: "jsx.content.set", target: p, content: { kind: "text", text: " Welcome " } },
      ],
      main,
    );
    expect(both.text).toBe(
      rewritten(main, ["      <p>Hello</p>", '      <p class="text-2xl"> Welcome </p>']),
    );
    expect(both.hunks).toHaveLength(1);
  });

  test("a text set rewrites only the text's characters, on a shared line and between layout line breaks", () => {
    const main = rewritten(MAIN, [
      "      {tally()}\n",
      "      {tally()}\n      <b>x</b><p>Hello</p>\n      <i>\n        Note\n      </i>\n",
    ]);
    const set = (tag: string, text: string) =>
      edit(
        [
          {
            kind: "jsx.content.set",
            target: handle(main, element(tag)),
            content: { kind: "text", text },
          },
        ],
        main,
      );
    expect(set("p", "Hi <b> & {x}").text).toBe(
      rewritten(main, ["<p>Hello</p>", "<p>Hi &lt;b&gt; &amp; &#123;x&#125;</p>"]),
    );
    expect(set("i", "Later").text).toBe(rewritten(main, ["        Note\n", "        Later\n"]));
    // A leading space after a line break would be dropped: the element is printed instead.
    const spaced = set("i", " Later");
    expect(spaced.text).toBe(rewritten(main, ["<i>\n        Note\n", "<i> Later\n"]));
    expect(spaced.hunks).toHaveLength(1);
    // A trailing space would sit at a line end, which editors strip: the element is printed instead.
    const trailing = set("i", "Later ");
    expect(trailing.text).not.toContain("Later \n");
    expect(trailing.text).toContain("Later </i>");
  });

  describe("an insert into a parent written on one line splices the child in on that line", () => {
    const main = rewritten(MAIN, [
      "      {tally()}\n",
      "      {tally()}\n      <section><em /></section>\n      <p>Hello <b>x</b></p>\n" +
        "      <nav></nav>\n      <aside />\n",
    ]);
    type Placement = Extract<NfOperationV1, { kind: "jsx.insert" }>["placement"];
    const insert = (parent: string, placement: Placement, source = "<hr />") =>
      edit(
        [{ kind: "jsx.insert", parent: handle(main, element(parent)), placement, source }],
        main,
      );
    const sibling = (tag: string) => handle(main, element(tag));

    test.each<{ label: string; parent: string; placement: Placement; line: string }>([
      { label: "first", parent: "section", placement: { kind: "first" }, line: "<hr /><em />" },
      { label: "last", parent: "section", placement: { kind: "last" }, line: "<em /><hr />" },
      {
        label: "before a sibling",
        parent: "section",
        placement: { kind: "before", sibling: sibling("em") },
        line: "<hr /><em />",
      },
      {
        label: "after a sibling",
        parent: "section",
        placement: { kind: "after", sibling: sibling("em") },
        line: "<em /><hr />",
      },
      {
        label: "first, before a text",
        parent: "p",
        placement: { kind: "first" },
        line: "<hr />Hello <b>x</b>",
      },
      {
        label: "last, after an element after a text",
        parent: "p",
        placement: { kind: "last" },
        line: "Hello <b>x</b><hr />",
      },
      {
        label: "before an element after a text",
        parent: "p",
        placement: { kind: "before", sibling: sibling("b") },
        line: "Hello <hr /><b>x</b>",
      },
      {
        label: "after the last element",
        parent: "p",
        placement: { kind: "after", sibling: sibling("b") },
        line: "Hello <b>x</b><hr />",
      },
    ])("$parent, $label", ({ parent, placement, line }) => {
      const changed = insert(parent, placement);
      const open = `<${parent}>`;
      const close = `</${parent}>`;
      const written = main.slice(main.indexOf(open), main.indexOf(close) + close.length);
      expect(changed.text).toBe(rewritten(main, [written, `${open}${line}${close}`]));
      expect(changed.hunks).toEqual([
        expect.objectContaining({ start: changed.hunks![0]!.end, text: "<hr />" }),
      ]);
    });

    test("an expression child keeps its line; a child that prints on several lines indents from it", () => {
      const span = edit(
        [
          {
            kind: "jsx.insert",
            parent: handle(MAIN, element("span")),
            placement: { kind: "last" },
            source: "<i />",
          },
        ],
        MAIN,
      );
      expect(span.text).toBe(
        rewritten(MAIN, ["<span>{count() + 1}</span>", "<span>{count() + 1}<i /></span>"]),
      );
      expect(insert("section", { kind: "last" }, "<button>Go</button>").text).toBe(
        rewritten(main, [
          "<section><em /></section>",
          "<section><em /><button>\n        Go\n      </button></section>",
        ]),
      );
    });

    test("in a parent on several lines, a child that shares its line takes the insert on that line", () => {
      const mixed = rewritten(MAIN, [
        "      {tally()}\n",
        "      {tally()}\n      <p>\n        Hello <b>x</b>\n      </p>\n",
      ]);
      const changed = edit(
        [
          {
            kind: "jsx.insert",
            parent: handle(mixed, element("p")),
            placement: { kind: "last" },
            source: "<hr />",
          },
        ],
        mixed,
      );
      expect(changed.text).toBe(rewritten(mixed, ["<b>x</b>\n", "<b>x</b><hr />\n"]));
    });

    test("a fragment on one line takes the insert on that line; a text before a layout line break or a JSX comment prints the parent", () => {
      const fragment = rewritten(MAIN, [
        "      {tally()}\n",
        "      {tally()}\n      <><em /></>\n      <p>\n        Hello\n      </p>\n" +
          "      <nav><b />{/* why */}</nav>\n",
      ]);
      const insert = (parent: NfNodeHandleV1) =>
        edit(
          [{ kind: "jsx.insert", parent, placement: { kind: "last" }, source: "<hr />" }],
          fragment,
        );
      expect(
        insert(handle(fragment, (node) => node.kind === "Fragment" && node.children.length === 1))
          .text,
      ).toBe(rewritten(fragment, ["<><em /></>", "<><em /><hr /></>"]));
      expect(insert(handle(fragment, element("p"))).text).toBe(
        rewritten(fragment, ["        Hello\n", "        Hello\n        <hr />\n"]),
      );
      const commented = insert(handle(fragment, element("nav")));
      expect(commented.reprinted).toBe("guard:comment");
      expect(commented.text).toContain("{/* why */}");
    });

    test("an empty element on one line takes a one-line child there; a multi-line child or a self-closing element opens new lines", () => {
      expect(insert("nav", { kind: "last" }).text).toBe(
        rewritten(main, ["<nav></nav>", "<nav><hr /></nav>"]),
      );
      expect(insert("nav", { kind: "first" }, "<button>Go</button>").text).toBe(
        rewritten(main, [
          "      <nav></nav>\n",
          "      <nav>\n        <button>\n          Go\n        </button>\n      </nav>\n",
        ]),
      );
      expect(insert("aside", { kind: "last" }).text).toBe(
        rewritten(main, ["      <aside />\n", "      <aside>\n        <hr />\n      </aside>\n"]),
      );
    });
  });

  test("a property set on a component's root element rewrites its return statement", () => {
    const changed = edit([
      {
        kind: "jsx.property.set",
        target: handle(MAIN, element("div")),
        name: "class",
        valueExpression: '"y"',
      },
    ]);
    const statement = MAIN.slice(
      MAIN.indexOf("  return (\n    <div"),
      MAIN.indexOf("  );\n}\n", MAIN.indexOf("    <div")) + "  );\n".length,
    );
    expect(changed.hunks).toHaveLength(1);
    const [hunk] = changed.hunks!;
    expect(MAIN.slice(hunk!.start, hunk!.end)).toBe(statement);
    // The statement is printed: its unchanged children take the canonical layout.
    expect(hunk!.text).toBe(
      '  return (\n    <div class="y">\n      <Card title={label} />\n      <span>\n        {count() + 1}\n      </span>\n' +
        "      {tally()}\n    </div>\n  );\n",
    );
  });

  test("an insert at the end of a text without a final line break starts a new line", () => {
    const main = MAIN.trimEnd();
    const changed = edit(
      [
        {
          kind: "declaration.create",
          owner: { kind: "module", path: MAIN_PATH },
          placement: { kind: "after", target: APP },
          source: "const last = 1;",
        },
      ],
      main,
    );
    expect(changed.text).toBe(`${main}\nconst last = 1;`);
  });
});

describe("moved units", () => {
  const PANEL = `import { Card } from "./card";

export function Panel() {
  return (
    <section>
      <aside>
        <Card
          title="stats"
        />
        <i />
      </aside>
      <main>
        <div>
          <b />
        </div>
      </main>
    </section>
  );
}
`;
  const CARD = '        <Card\n          title="stats"\n        />\n';
  const move = (
    main: string,
    parent: NfOperationV1 extends infer _
      ? Extract<NfOperationV1, { kind: "jsx.move" }>["parent"]
      : never,
    placement: Extract<NfOperationV1, { kind: "jsx.move" }>["placement"],
    target = handle(main, element("Card")),
  ): NfOperationV1 => ({ kind: "jsx.move", target, parent, placement });

  test("a multi-line element keeps its line breaks, re-indented to its new depth", () => {
    const deeper = edit([move(PANEL, handle(PANEL, element("div")), { kind: "first" })], PANEL);
    expect(deeper.text).toBe(
      rewritten(
        PANEL,
        [CARD, ""],
        [
          "        <div>\n",
          '        <div>\n          <Card\n            title="stats"\n          />\n',
        ],
      ),
    );
    expect(deeper.hunks).toHaveLength(2);
    const shallower = edit(
      [move(PANEL, handle(PANEL, element("section")), { kind: "last" })],
      PANEL,
    );
    expect(shallower.text).toBe(
      rewritten(
        PANEL,
        [CARD, ""],
        ["      </main>\n", '      </main>\n      <Card\n        title="stats"\n      />\n'],
      ),
    );
  });

  test("an element holding an inline server function moves with its parameters' name rows", () => {
    const main = `import { action } from "@solidjs/router";

export function Form(props: {}) {
  return (
    <section>
      <form action={action(async (data: FormData) => {
        "use server";
        console.log(data.get("x"));
      })}>
        x
      </form>
      <div>
        <b />
      </div>
    </section>
  );
}
`;
    const changed = edit(
      [move(main, handle(main, element("div")), { kind: "first" }, handle(main, element("form")))],
      main,
    );
    expect(changed.text).toContain("        <form action={action(async (data: FormData) => {\n");
    const rows = normalizationSidecarOfV1(changed.file)!.nameRows;
    // The parameter's row; `data.get` is a use, which has a source-use row instead.
    expect(
      rows
        .filter((row) => changed.text.slice(row.start, row.end) === "data")
        .map((row) => row.start),
    ).toEqual([changed.text.indexOf("data: FormData")]);
  });

  test("a reorder among siblings moves the element's lines and keeps every other byte", () => {
    const changed = edit(
      [
        move(PANEL, handle(PANEL, element("aside")), {
          kind: "after",
          sibling: handle(PANEL, element("i")),
        }),
      ],
      PANEL,
    );
    expect(changed.text).toBe(
      rewritten(PANEL, [`${CARD}        <i />\n`, `        <i />\n${CARD}`]),
    );
    expect(changed.hunks).toHaveLength(2);
  });

  test("a literal that spans lines prints the moved element; the module is still spliced", () => {
    // A line continuation keeps the next line's indent in the value.
    const main = rewritten(PANEL, ['title="stats"', 'title={"two \\\n          lines"}']);
    const changed = edit([move(main, handle(main, element("div")), { kind: "first" })], main);
    expect(changed.hunks).toHaveLength(2);
    expect(changed.text).toContain(
      '        <div>\n          <Card title="two           lines" />\n          <b />\n',
    );
  });

  test("a template literal that spans lines prints the moved element", () => {
    const main = rewritten(PANEL, [
      CARD,
      "        <span>\n          {String(`two\n          lines`)}\n        </span>\n",
    ]);
    const changed = edit(
      [move(main, handle(main, element("div")), { kind: "first" }, handle(main, element("span")))],
      main,
    );
    expect(changed.hunks).toHaveLength(2);
    expect(changed.text).toContain(
      '        <div>\n          <span>\n            {String("two\\n          lines")}\n          </span>\n',
    );
  });

  test("a line indented less than the element's first line prints the moved element", () => {
    const main = rewritten(PANEL, [CARD, '        <Card\n  title="stats"\n        />\n']);
    const changed = edit([move(main, handle(main, element("div")), { kind: "first" })], main);
    expect(changed.hunks).toHaveLength(2);
    expect(changed.text).toContain('        <div>\n          <Card title="stats" />\n');
  });

  test("tab indents moved among space indents print the moved element", () => {
    const main = rewritten(PANEL, [CARD, '\t\t\t\t<Card\n\t\t\t\t\ttitle="stats"\n\t\t\t\t/>\n']);
    const changed = edit([move(main, handle(main, element("div")), { kind: "first" })], main);
    expect(changed.hunks).toHaveLength(2);
    expect(changed.text).toContain('        <div>\n          <Card title="stats" />\n');
    expect(changed.text).not.toContain("\t");
  });

  test.each([
    { label: "with a closing tag", empty: "<div></div>" },
    { label: "self-closing", empty: "<div />" },
  ])(
    "an element moved into an empty element $label keeps its text between new tags",
    ({ empty }) => {
      const main = rewritten(PANEL, [
        "        <div>\n          <b />\n        </div>\n",
        `        ${empty}\n`,
      ]);
      const changed = edit([move(main, handle(main, element("div")), { kind: "first" })], main);
      expect(changed.text).toBe(
        rewritten(
          main,
          [CARD, ""],
          [
            `        ${empty}\n`,
            '        <div>\n          <Card\n            title="stats"\n          />\n        </div>\n',
          ],
        ),
      );
      expect(changed.hunks).toHaveLength(2);
    },
  );

  test("an element inserted into an empty element on one line splices it on that line", () => {
    const main = rewritten(PANEL, [
      "        <div>\n          <b />\n        </div>\n",
      "        <div></div>\n",
    ]);
    const changed = edit(
      [
        {
          kind: "jsx.insert",
          parent: handle(main, element("div")),
          placement: { kind: "last" },
          source: "<em />",
        },
      ],
      main,
    );
    expect(changed.text).toBe(rewritten(main, ["<div></div>", "<div><em /></div>"]));
  });

  test("an element moved into a parent on one line keeps its text on that line", () => {
    const main = rewritten(PANEL, [
      "        <div>\n          <b />\n        </div>\n",
      "        <div><b /></div>\n",
    ]);
    const one = edit(
      [move(main, handle(main, element("div")), { kind: "last" }, handle(main, element("i")))],
      main,
    );
    expect(one.text).toBe(
      rewritten(main, ["        <i />\n", ""], ["<div><b /></div>", "<div><b /><i /></div>"]),
    );
    const several = edit([move(main, handle(main, element("div")), { kind: "first" })], main);
    expect(several.text).toBe(
      rewritten(
        main,
        [CARD, ""],
        ["<div><b /></div>", '<div><Card\n          title="stats"\n        /><b /></div>'],
      ),
    );
  });

  /** Hand-formatted: a canonical print of any line here would change its bytes. */
  const HAND = `import { Card } from "./card";

export function Panel() {
  return (
    <section   class='hand'>
      <header   id='h'><u>one</u><s>two</s><Card title='x' /></header>
      <aside   id='a'>
        <b   id='b'>kept</b>
        <i   id='i' />
      </aside>
      <p   id='p'>Hello <em>there</em></p>
      <nav   id='n'><hr   id='r' /></nav>
      <footer   id='f'>end</footer>
    </section>
  );
}
`;
  const at = (tag: string) => handle(HAND, element(tag));
  const after = (tag: string) => ({ kind: "after", sibling: at(tag) }) as const;

  test("a reorder inside a parent on one line writes only the element's old and new places", () => {
    const later = edit([move(HAND, at("header"), after("s"), at("u"))], HAND);
    expect(later.text).toBe(rewritten(HAND, ["<u>one</u><s>two</s>", "<s>two</s><u>one</u>"]));
    const start = HAND.indexOf("<u>one</u>");
    expect(later.hunks).toEqual([
      { start, end: start + "<u>one</u>".length, text: "" },
      {
        start: HAND.indexOf("<Card title='x' />"),
        end: HAND.indexOf("<Card title='x' />"),
        text: "<u>one</u>",
      },
    ]);
    const first = edit([move(HAND, at("header"), { kind: "first" }, at("Card"))], HAND);
    expect(first.text).toBe(
      rewritten(HAND, [
        "<u>one</u><s>two</s><Card title='x' />",
        "<Card title='x' /><u>one</u><s>two</s>",
      ]),
    );
    expect(first.hunks).toHaveLength(2);
  });

  test("two moves in one batch trade places in a parent on one line", () => {
    const swapped = edit(
      [
        move(HAND, at("header"), { kind: "first" }, at("Card")),
        move(HAND, at("header"), { kind: "last" }, at("u")),
      ],
      HAND,
    );
    expect(swapped.text).toBe(
      rewritten(HAND, [
        "<u>one</u><s>two</s><Card title='x' />",
        "<Card title='x' /><s>two</s><u>one</u>",
      ]),
    );
  });

  test("a move between parents on several lines leaves every other line byte-identical", () => {
    const out = edit([move(HAND, at("aside"), { kind: "last" }, at("u"))], HAND);
    expect(out.text).toBe(
      rewritten(
        HAND,
        ["<u>one</u>", ""],
        ["        <i   id='i' />\n", "        <i   id='i' />\n        <u>one</u>\n"],
      ),
    );
    const before = HAND.split("\n");
    const lines = out.text.split("\n");
    expect(lines.filter((line) => !before.includes(line))).toEqual([
      "      <header   id='h'><s>two</s><Card title='x' /></header>",
      "        <u>one</u>",
    ]);
    expect(before.filter((line) => !lines.includes(line))).toEqual([
      "      <header   id='h'><u>one</u><s>two</s><Card title='x' /></header>",
    ]);
    // The evidence #1269 reads is the batch's kept nodes, whatever the bytes.
    const printed = edit([move(HAND, at("aside"), { kind: "last" }, at("u"))], HAND, true);
    expect(printed.reprinted).toBe("auto-reprint");
    expect(out.kept).toBeDefined();
    expect(out.kept).toEqual(printed.kept);

    const into = edit([move(HAND, at("header"), { kind: "first" }, at("b"))], HAND);
    expect(into.text).toBe(
      rewritten(
        HAND,
        ["        <b   id='b'>kept</b>\n", ""],
        ["<header   id='h'><u>", "<header   id='h'><b   id='b'>kept</b><u>"],
      ),
    );
  });

  test("the only child leaves its parent's tags as written, and a text its characters", () => {
    const only = edit([move(HAND, at("aside"), { kind: "last" }, at("hr"))], HAND);
    expect(only.text).toBe(
      rewritten(
        HAND,
        ["<hr   id='r' />", ""],
        ["        <i   id='i' />\n", "        <i   id='i' />\n        <hr   id='r' />\n"],
      ),
    );
    const text = edit([move(HAND, at("aside"), { kind: "first" }, at("em"))], HAND);
    expect(text.text).toBe(
      rewritten(
        HAND,
        ["<em>there</em>", ""],
        ["      <aside   id='a'>\n", "      <aside   id='a'>\n        <em>there</em>\n"],
      ),
    );
  });

  test("a move next to a text on its own lines takes a line and keeps the text's lines", () => {
    const main = rewritten(HAND, [
      "<p   id='p'>Hello <em>there</em></p>",
      "<p   id='p'>\n        Hello\n        <em   id='e'>there</em>\n      </p>",
    ]);
    const p = handle(main, element("p"));
    const em = handle(main, element("em"));
    const i = handle(main, element("i"));
    const first = edit([move(main, p, { kind: "first" }, i)], main);
    expect(first.text).toBe(
      rewritten(
        main,
        ["        <i   id='i' />\n", ""],
        ["      <p   id='p'>\n", "      <p   id='p'>\n        <i   id='i' />\n"],
      ),
    );
    const before = edit([move(main, p, { kind: "before", sibling: em }, i)], main);
    expect(before.text).toBe(
      rewritten(
        main,
        ["        <i   id='i' />\n", ""],
        ["        <em   id='e'>", "        <i   id='i' />\n        <em   id='e'>"],
      ),
    );
    const trailing = rewritten(main, [
      "        Hello\n        <em   id='e'>there</em>\n",
      "        <em   id='e'>there</em>\n        Hello\n",
    ]);
    const last = edit(
      [
        move(
          trailing,
          handle(trailing, element("p")),
          { kind: "last" },
          handle(trailing, element("i")),
        ),
      ],
      trailing,
    );
    expect(last.text).toBe(
      rewritten(
        trailing,
        ["        <i   id='i' />\n", ""],
        ["        Hello\n", "        Hello\n        <i   id='i' />\n"],
      ),
    );
    // Leaving takes the element's lines; the text stays.
    const out = edit([move(main, handle(main, element("aside")), { kind: "first" }, em)], main);
    expect(out.text).toBe(
      rewritten(
        main,
        ["        <em   id='e'>there</em>\n", ""],
        ["      <aside   id='a'>\n", "      <aside   id='a'>\n        <em   id='e'>there</em>\n"],
      ),
    );
  });

  test("a removal whose white space would change a neighbouring text rewrites the parent; one that reads back does not", () => {
    // The space after the element stays text: the line start is not layout.
    const kept = rewritten(HAND, [
      "<p   id='p'>Hello <em>there</em></p>",
      "<p   id='p'><em>there</em> Hello</p>",
    ]);
    const written = edit(
      [move(kept, handle(kept, element("aside")), { kind: "first" }, handle(kept, element("em")))],
      kept,
    );
    expect(written.text).toContain("<p   id='p'> Hello</p>");
    // After a line break the same space would be layout, dropped: the parent is printed.
    const layout = rewritten(HAND, [
      "<p   id='p'>Hello <em>there</em></p>",
      "<p   id='p'>\n        <em>there</em> Hello\n      </p>",
    ]);
    const printed = edit(
      [
        move(
          layout,
          handle(layout, element("aside")),
          { kind: "first" },
          handle(layout, element("em")),
        ),
      ],
      layout,
    );
    expect(printed.text).toContain('<p id="p"> Hello\n      </p>');
    expect(printed.text).toContain(
      "<header   id='h'><u>one</u><s>two</s><Card title='x' /></header>",
    );
  });

  test("an element that shares its line keeps its text at the new place, re-indented", () => {
    const main = rewritten(HAND, ["<Card title='x' />", "<Card\n         title='x'\n       />"]);
    const changed = edit(
      [move(main, handle(main, element("aside")), { kind: "last" }, handle(main, element("Card")))],
      main,
    );
    expect(changed.text).toBe(
      rewritten(
        main,
        ["<Card\n         title='x'\n       />", ""],
        [
          "        <i   id='i' />\n",
          "        <i   id='i' />\n        <Card\n           title='x'\n         />\n",
        ],
      ),
    );
    // A child in braces leaves with them, and keeps only its own text.
    const braces = rewritten(HAND, ["<u>one</u><s>two</s>", "{<u>one</u>}{<s>two</s>}"]);
    expect(
      edit(
        [
          move(
            braces,
            handle(braces, element("header")),
            { kind: "last" },
            handle(braces, element("u")),
          ),
        ],
        braces,
      ).text,
    ).toBe(
      rewritten(
        braces,
        ["{<u>one</u>}", ""],
        ["<Card title='x' />", "<Card title='x' /><u>one</u>"],
      ),
    );
  });

  test("an element on one line keeps its text between tab and space indents", () => {
    const main = rewritten(HAND, ["        <i   id='i' />\n", "\t\t\t\t<i   id='i' />\n"]);
    const changed = edit(
      [move(main, handle(main, element("nav")), { kind: "last" }, handle(main, element("i")))],
      main,
    );
    expect(changed.text).toBe(
      rewritten(
        main,
        ["\t\t\t\t<i   id='i' />\n", ""],
        ["<hr   id='r' />", "<hr   id='r' /><i   id='i' />"],
      ),
    );
  });

  test("an element leaving for another module takes only its characters from a parent on one line", () => {
    const other = {
      path: "app/other.tsx",
      source:
        "export function Other() {\n  return (\n    <nav>\n      <hr />\n    </nav>\n  );\n}\n",
    };
    const sources = [...BASE, other, { path: MAIN_PATH, source: HAND }];
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files: normalizeProjectModulesSync(sources, {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files,
      operations: [
        {
          kind: "jsx.move",
          target: at("u"),
          parent: { kind: "component", path: other.path, name: "Other" },
          placement: { kind: "last" },
        },
      ],
    });
    if (outcome.kind !== "applied")
      throw new Error(`refused: ${JSON.stringify(outcome.diagnostic)}`);
    expectOutcomeColdParity(outcome, sources, {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...OPTIONS,
    });
    const text = (path: string) => outcome.changed.find((entry) => entry.path === path)!.text;
    expect(text(MAIN_PATH)).toBe(rewritten(HAND, ["<u>one</u>", ""]));
    expect(text(other.path)).toBe(
      other.source.replace("      <hr />\n", "      <hr />\n      <u>one</u>\n"),
    );
  });

  test("a comment inside the moved element prints the module whole, with the comment moved along", () => {
    const main = rewritten(PANEL, ['title="stats"', 'title="stats" // why']);
    const changed = edit([move(main, handle(main, element("div")), { kind: "first" })], main);
    expect(changed.reprinted).toBe("guard:comment");
    expect(changed.text.indexOf("// why")).toBeGreaterThan(changed.text.indexOf("<div>"));
    expect(changed.text.split("// why")).toHaveLength(2);
  });

  test("an element moved to another module keeps its text there; imports follow it", () => {
    const other = {
      path: "app/other.tsx",
      source:
        "export function Other() {\n  return (\n    <nav>\n      <hr />\n    </nav>\n  );\n}\n",
    };
    const sources = [...BASE, other, { path: MAIN_PATH, source: PANEL }];
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files: normalizeProjectModulesSync(sources, {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files,
      operations: [
        move(PANEL, { kind: "component", path: other.path, name: "Other" }, { kind: "last" }),
      ],
    });
    if (outcome.kind !== "applied")
      throw new Error(`refused: ${JSON.stringify(outcome.diagnostic)}`);
    expectOutcomeColdParity(outcome, sources, {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...OPTIONS,
    });
    const text = (path: string) => outcome.changed.find((entry) => entry.path === path)!;
    expect(text(other.path).text).toBe(
      'import { Card } from "./card";\n' +
        other.source.replace(
          "      <hr />\n",
          '      <hr />\n      <Card\n        title="stats"\n      />\n',
        ),
    );
    // The removed import takes the blank line after it.
    expect(text(MAIN_PATH).text).toBe(
      rewritten(PANEL, ['import { Card } from "./card";\n\n', ""], [CARD, ""]),
    );
    for (const path of [other.path, MAIN_PATH]) expect(text(path).hunks).toBeDefined();
  });
});

describe("source rows inside rewritten units", () => {
  test.each([false, true])("a changed for header has cold-parity rows (reprint: %s)", (reprint) => {
    const main =
      'import { helper } from "./util";\n\nexport function pick(n: number) {\n' +
      '  helper(0);\n  for (let i = 0; i < n; i += 1) {\n    helper(i);\n  }\n  return "";\n}\n';
    const changed = edit(
      [{ kind: "expression.replace", target: handle(main, literal("NumLit", "1")), source: "2" }],
      main,
      reprint,
    );
    expect(changed.text).toContain("i += 2");
    if (reprint) expect(changed.reprinted).toBe("auto-reprint");
    else expect(changed.hunks).toBeDefined();
  });

  test.each([false, true])(
    "a replaced JSX child in a For callback has cold-parity rows (reprint: %s)",
    (reprint) => {
      const main =
        'import { For } from "solid-js";\n\nconst rows = [1, 2];\n\nexport function App() {\n' +
        "  return (\n    <main>\n      <For each={rows}>{(row) => (<li><a /></li>)}</For>\n      <b />\n    </main>\n  );\n}\n";
      const changed = edit(
        [{ kind: "jsx.replace", target: handle(main, element("li")), source: "<hr />" }],
        main,
        reprint,
      );
      expect(changed.text).toContain("<hr />");
      if (reprint) expect(changed.reprinted).toBe("auto-reprint");
      else expect(changed.hunks).toBeDefined();
    },
  );

  test.each([false, true])(
    "a comment before a For callback keeps cold-parity ownership (reprint: %s)",
    (reprint) => {
      const main =
        'import { For } from "solid-js";\n\nconst rows = [1, 2];\n\nexport function App() {\n' +
        "  return (\n    <main>\n      <For each={rows}>{/* before */ (row) => (<li><a /></li>)}</For>\n      <b />\n    </main>\n  );\n}\n";
      const changed = edit(
        [{ kind: "jsx.replace", target: handle(main, element("li")), source: "<hr />" }],
        main,
        reprint,
      );
      expect(changed.text).toContain("<hr />");
      expect(changed.text.match(/\/\* before \*\//gu)).toHaveLength(1);
    },
  );
});

describe("inline server functions and line endings", () => {
  /** A component with an inline server function between two statements. */
  const SERVER = rewritten(MAIN, [
    "  const label = helper(count());\n",
    '  const label = helper(count());\n  const save = async (value: number) => {\n    "use server";\n    const doubled = value * 2;\n    return doubled;\n  };\n',
  ]);

  test("an inline server function after and before a changed unit keeps its offsets in step", () => {
    const changed = edit(
      [
        {
          kind: "declaration.create",
          owner: APP,
          placement: { kind: "start" },
          source: "const extra = helper(2);",
        },
        {
          kind: "jsx.insert",
          parent: handle(SERVER, element("div")),
          placement: { kind: "last" },
          source: "<hr />",
        },
      ],
      SERVER,
    );
    expect(changed.text).toBe(
      rewritten(
        SERVER,
        ["  const [count, setCount]", "  const extra = helper(2);\n  const [count, setCount]"],
        ["      {tally()}\n", "      {tally()}\n      <hr />\n"],
      ),
    );
  });

  test("a change inside an inline server function rewrites its statement there", () => {
    const main = rewritten(SERVER, ["const flags = [1, 2];", "const flags = [1, 5];"]);
    const changed = edit(
      [{ kind: "expression.replace", target: handle(main, literal("NumLit", "2")), source: "3" }],
      main,
    );
    expect(changed.hunks).toHaveLength(1);
    expect(changed.text).toContain("    const doubled = value * 3;\n");
    expect(changed.text).toContain("import { createSignal } from 'solid-js';");
  });

  test("a module with CRLF line endings is spliced with CRLF line endings", () => {
    const main = MAIN.replaceAll("\n", "\r\n");
    const changed = edit(
      [
        {
          kind: "jsx.insert",
          parent: APP,
          placement: { kind: "last" },
          source: "<section>\n  <hr />\n</section>",
        },
        {
          kind: "declaration.remove",
          target: handle(
            main,
            (node) =>
              node.kind === "VarDecl" &&
              node.children[0]!.kind === "Ident" &&
              node.children[0]!.atoms[0] === "label",
          ),
        },
        { kind: "jsx.remove", target: handle(main, element("Card")) },
      ],
      main,
    );
    expect(changed.hunks).toBeDefined();
    expect(changed.text).toContain("      <section>\r\n        <hr />\r\n      </section>\r\n");
    expect(changed.text).not.toMatch(/(?<!\r)\n/u);
  });

  test("a template literal that spans lines keeps its value in a CRLF module", () => {
    const changed = edit([
      {
        kind: "jsx.insert",
        parent: APP,
        placement: { kind: "last" },
        source: "<p title={`a\nb ${tally()}\nc`}>{`x\n${tally()}`}</p>",
      },
    ]);
    expect(changed.hunks).toBeDefined();
    expect(changed.text).toContain("`a\nb ${tally()}\nc`");
  });

  test("a module that mixes line endings is printed whole", () => {
    const main = MAIN.replace("\n", "\r\n");
    const changed = edit(
      [{ kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<hr />" }],
      main,
    );
    expect(changed).toMatchObject({ reprinted: "mixed-line-endings" });
    expect(changed.text).not.toContain("\r");
  });
});

describe("guards", () => {
  test("an array on one line passes the change to its statement", () => {
    const changed = edit([
      { kind: "expression.replace", target: handle(MAIN, literal("NumLit", "2")), source: "3" },
    ]);
    expect(changed.text).toBe(rewritten(MAIN, ["const flags = [1, 2];", "const flags = [1, 3];"]));
  });

  test("a removal that would join two statements passes to the enclosing statement", () => {
    const changed = edit([
      {
        kind: "declaration.remove",
        target: handle(
          MAIN,
          (node) =>
            node.kind === "VarDecl" &&
            node.children[0]!.kind === "Ident" &&
            node.children[0]!.atoms[0] === "gone",
        ),
      },
    ]);
    expect(changed.text).toBe(
      rewritten(MAIN, [
        "  const first = helper(1)\n  const gone = 9;\n  [first].forEach(String);",
        "  const first = helper(1);\n  [first].forEach(String);",
      ]),
    );
  });

  test("auto-reprint prints a changed module whole where it would have spliced", () => {
    const insert = [
      { kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<hr />" },
    ] as const;
    expect(edit(insert).hunks).toBeDefined();
    const changed = edit(insert, MAIN, true);
    expect(changed).toMatchObject({ reprinted: "auto-reprint" });
    expect(changed.hunks).toBeUndefined();
    expect(changed.text).toBe(
      printProject(
        { files: [changed.file], autofixCount: 0, rewrites: [], classDegrades: [] },
        new Set([MAIN_PATH, ...BASE.map((file) => file.path)]),
      )[0]!.text,
    );
  });

  test("a comment beside the changed unit prints the module whole, as before", () => {
    const main = rewritten(MAIN, ["      {tally()}\n", "      {tally()}\n      {/* tail */}\n"]);
    const changed = edit(
      [{ kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<hr />" }],
      main,
    );
    expect(changed).toMatchObject({ reprinted: "guard:comment" });
    expect(changed.hunks).toBeUndefined();
    expect(changed.text).toBe(
      printProject(
        { files: [changed.file], autofixCount: 0, rewrites: [], classDegrades: [] },
        new Set([MAIN_PATH, ...BASE.map((file) => file.path)]),
      )[0]!.text,
    );
    expect(changed.text).toContain("/* tail */");
  });

  test("a property set on an element that shares its line passes to the enclosing unit", () => {
    const main = rewritten(MAIN, [
      "      {tally()}\n",
      "      {tally()}\n      <b>x</b><p>Hello</p>\n",
    ]);
    const changed = edit(
      [
        {
          kind: "jsx.property.set",
          target: handle(main, element("p")),
          name: "class",
          valueExpression: '"big"',
        },
      ],
      main,
    );
    expect(changed.hunks).toHaveLength(1);
    expect(changed.text).toContain(
      '      <b>\n        x\n      </b>\n      <p class="big">\n        Hello\n      </p>\n',
    );
    expect(changed.text.startsWith(main.slice(0, main.indexOf("  return (\n    <div")))).toBe(true);
  });

  test("a comment at the element prints the module whole, as before", () => {
    const main = rewritten(MAIN, [
      "      {tally()}\n",
      '      {tally()}\n      <p /* why */ class="a">{/* note */}Hello</p>\n',
    ]);
    const p = handle(main, element("p"));
    for (const operation of [
      { kind: "jsx.property.set", target: p, name: "class", valueExpression: '"b"' },
      { kind: "jsx.content.set", target: p, content: { kind: "text", text: "Hi" } },
    ] as const) {
      const changed = edit([operation], main);
      expect(changed).toMatchObject({ reprinted: "guard:comment" });
      expect(changed.hunks).toBeUndefined();
      expect(changed.text.split("/* why */")).toHaveLength(2);
      expect(changed.text.split("/* note */")).toHaveLength(2);
    }
  });

  test("a comment away from the changed unit keeps its bytes and its row", () => {
    const main = rewritten(MAIN, [
      "const flags = [1, 2];",
      "// which flags are on\nconst flags = [1, 2]; // two of them",
    ]);
    const changed = edit(
      [{ kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<hr />" }],
      main,
    );
    expect(changed.text).toBe(
      rewritten(main, ["      {tally()}\n", "      {tally()}\n      <hr />\n"]),
    );
  });

  const varDecl = (name: string) => (node: NormNode) =>
    node.kind === "VarDecl" &&
    node.children[0]!.kind === "Ident" &&
    node.children[0]!.atoms[0] === name;
  const HEAD = 'import { helper } from "./util";\n\n';

  test("a removed statement leaves one blank line between its neighbours and none at its list's ends", () => {
    const remove = (main: string, target: (node: NormNode) => boolean) =>
      edit([{ kind: "declaration.remove", target: handle(main, target) }], main).text;
    const top = `${HEAD}const a = helper(1);\n\nconst x = helper(2);\n\nconst b = helper(3);\n`;
    expect(remove(top, varDecl("x"))).toBe(`${HEAD}const a = helper(1);\n\nconst b = helper(3);\n`);
    expect(remove(top, varDecl("b"))).toBe(`${HEAD}const a = helper(1);\n\nconst x = helper(2);\n`);
    const block = `${HEAD}export function f() {\n  const gone = helper(1);\n\n  return helper(2);\n}\n`;
    expect(remove(block, varDecl("gone"))).toBe(
      `${HEAD}export function f() {\n  return helper(2);\n}\n`,
    );
  });

  test("an export that stands away from its declaration prints the module whole", () => {
    // `export default App;` and `export { a };` are no statements of their own in NF.
    const alias = `${HEAD}function App() {\n  return (\n    <div>\n      <b />\n    </div>\n  );\n}\n\nexport default App;\n`;
    expect(
      edit(
        [
          { kind: "jsx.replace", target: handle(alias, element("div")), source: "<p />" },
          {
            kind: "declaration.create",
            owner: { kind: "module", path: MAIN_PATH },
            placement: { kind: "start" },
            source: "const z = helper(0);",
          },
        ],
        alias,
      ).text,
    ).toContain("const z = helper(0);\n");
    const list = `${HEAD}const a = helper(1);\nfunction f() {\n  return a;\n}\n\nexport { a, f };\n`;
    const replaced = edit(
      [
        {
          kind: "declaration.replace",
          target: handle(list, varDecl("a")),
          source: "const a = helper(2);",
        },
      ],
      list,
    );
    expect(replaced).toMatchObject({ reprinted: "guard:export-apart" });
    expect(replaced.text).not.toContain("export {");
    // A change below the exported statement keeps the export list.
    expect(
      edit(
        [
          {
            kind: "declaration.create",
            owner: handle(list, (node) => node.kind === "Block"),
            placement: { kind: "start" },
            source: "const b = 1;",
          },
        ],
        list,
      ).text,
    ).toBe(list.replace("  return a;", "  const b = 1;\n  return a;"));
  });

  test("a JSX child whose braces or parentheses are on other lines passes to its enclosing unit", () => {
    const braces = `${HEAD}export function App() {\n  const k = helper(1);\n  return (\n    <div>\n      {\n        k\n      }\n      <s />\n    </div>\n  );\n}\n`;
    const inserted = edit(
      [
        {
          kind: "jsx.insert",
          parent: handle(braces, element("div")),
          placement: { kind: "before", sibling: handle(braces, element("s")) },
          source: "<hr />",
        },
      ],
      braces,
    );
    expect(inserted.text).toContain("      {k}\n      <hr />\n      <s />\n");
    const parens = `${HEAD}export function App() {\n  const k = helper(1);\n  return (\n    <div>\n      {(\n        <b />\n      )}\n      {k}\n    </div>\n  );\n}\n`;
    expect(
      edit([{ kind: "jsx.remove", target: handle(parens, element("b")) }], parens).text,
    ).not.toContain("(\n      )");
  });

  test("one of several declarators passes to the enclosing unit", () => {
    const main = `${HEAD}export function g() {\n  const a = helper(1),\n    b = 2,\n    c = 3;\n  return a + b + c;\n}\n`;
    const changed = edit(
      [{ kind: "expression.replace", target: handle(main, literal("NumLit", "3")), source: "33" }],
      main,
    );
    expect(changed.text).toContain("  const b = 2;\n  const c = 33;\n");
  });

  test("a removal after an object literal without a terminator passes to the enclosing statement", () => {
    const main = rewritten(MAIN, [
      "  const first = helper(1)\n",
      "  const first = { a: helper(1) }\n",
    ]);
    const changed = edit(
      [{ kind: "declaration.remove", target: handle(main, varDecl("gone")) }],
      main,
    );
    expect(changed.text).toContain(
      "  const first = { a: helper(1) };\n  [first].forEach(String);\n",
    );
  });

  test("an instance marker comment belongs to its statement's lines", () => {
    const marker = (id: string) => instanceMarker(instanceRecordFixture(`i:${id}`));
    const main = `${HEAD}const before = helper(1);\n\n${marker("one")}\nexport const   v = [1, 2];\n\nexport const after = helper(3);\n`;
    // An insert before the marked statement lands above its marker.
    const inserted = edit(
      [
        {
          kind: "declaration.create",
          owner: { kind: "module", path: MAIN_PATH },
          placement: { kind: "after", target: declaration("before") },
          source: "const mid = helper(2);",
        },
      ],
      main,
    );
    expect(inserted.text).toBe(
      main.replace(
        "const before = helper(1);\n",
        "const before = helper(1);\nconst mid = helper(2);\n",
      ),
    );
    // A replaced marked statement is rewritten with its marker; its neighbours keep their bytes.
    const replaced = edit(
      [{ kind: "expression.replace", target: handle(main, literal("NumLit", "2")), source: "5" }],
      main,
    );
    expect(replaced.hunks).toHaveLength(1);
    expect(replaced.text).toBe(
      main.replace("export const   v = [1, 2];", "export const v = [1, 5];"),
    );
    // A removed marked statement takes its marker with it.
    const removed = edit([{ kind: "declaration.remove", target: declaration("v") }], main);
    expect(removed.text).toBe(main.replace(`${marker("one")}\nexport const   v = [1, 2];\n\n`, ""));
  });

  test("code splices around an unchanged assembly record, wherever its comment stands", () => {
    const mark = assemblyMarker();
    const body = "const before = helper(1);\n\nexport const   v = [1, 2];\n";
    const module = { kind: "module", path: MAIN_PATH } as const;
    for (const main of [
      `${mark}\n${HEAD}${body}`,
      `${HEAD}${mark}\n${body}`,
      `${HEAD}const before = helper(1);\n${mark}\n\nexport const   v = [1, 2];\n`,
      `${HEAD}${body}${mark}\n`,
    ]) {
      // The record is NF's last statement: code created after the last declaration lands before it in NF.
      const appended = edit(
        [
          {
            kind: "declaration.create",
            owner: module,
            placement: { kind: "after", target: declaration("v") },
            source: "export const z = helper(2);",
          },
        ],
        main,
      );
      expect(appended.text).toBe(
        main.replace(
          "export const   v = [1, 2];\n",
          "export const   v = [1, 2];\nexport const z = helper(2);\n",
        ),
      );
      expect(appended.file.nf.children.map((node) => node.kind)).toEqual([
        "ImportDecl",
        "VarDecl",
        "VarDecl",
        "VarDecl",
        "Assembly",
      ]);
      const started = edit(
        [
          {
            kind: "declaration.create",
            owner: module,
            placement: { kind: "start" },
            source: "const z = helper(2);",
          },
        ],
        main,
      );
      // An insert follows the lines of the unit before it: here the import.
      expect(started.text).toBe(main.replace('"./util";\n', '"./util";\nconst z = helper(2);\n'));
      const replaced = edit(
        [{ kind: "expression.replace", target: handle(main, literal("NumLit", "2")), source: "5" }],
        main,
      );
      expect(replaced.text).toBe(
        main.replace("export const   v = [1, 2];", "export const v = [1, 5];"),
      );
      const removed = edit([{ kind: "declaration.remove", target: declaration("v") }], main);
      // The last code takes the blank line before it, unless the record follows it.
      expect(removed.text).toBe(
        main.includes(`v = [1, 2];\n${mark}`)
          ? main.replace("export const   v = [1, 2];\n", "")
          : main.replace("\n\nexport const   v = [1, 2];\n", "\n"),
      );
      for (const changed of [appended, started, replaced, removed])
        expect(changed.text.split("@assembly")).toHaveLength(2);
    }
  });

  test("a record on a statement's line, and a record under an instance marker, pass to a whole print", () => {
    const mark = assemblyMarker();
    const marker = instanceMarker(instanceRecordFixture("i:one"));
    for (const main of [
      `${HEAD}const before = helper(1);\n${mark} export const   v = [1, 2];\n`,
      `${HEAD}const before = helper(1);\nexport const   v = [1, 2]; ${mark}\n`,
      `${HEAD}const before = helper(1);\n${marker}\n${mark}\nexport const   v = [1, 2];\n`,
    ]) {
      const changed = edit(
        [{ kind: "expression.replace", target: handle(main, literal("NumLit", "2")), source: "5" }],
        main,
      );
      expect(changed.reprinted).toMatch(/^guard:/u);
      expect(changed.text.startsWith("/** @assembly a:fixture r:")).toBe(true);
      expect(changed.text).toContain("export const v = [1, 5];");
      expect(changed.text.split("@assembly")).toHaveLength(2);
    }
  });

  test("a set, replaced or removed assembly record prints the module whole", () => {
    const record = assemblyRecordFixture();
    const mark = assemblyMarker(record);
    const module = { kind: "module", path: MAIN_PATH } as const;
    const code = `${HEAD}const before = helper(1);\n\nexport const   v = [1, 2]; // kept\n`;
    const set = edit([{ kind: "module.assembly.set", module, record }], code);
    expect(set.reprinted).toBe("assembly-record");
    expect(set.text.startsWith(`${mark}\n\nimport`)).toBe(true);
    expect(
      set.text.endsWith(
        '\n\nimport { helper } from "./util";\n\nconst before = helper(1);\nexport const v = [1, 2]; // kept\n',
      ),
    ).toBe(true);
    const held = `${mark}\n${code}`;
    const next = assemblyRecordFixture("a:fixture", { collection: "tasks" });
    const nextMark = assemblyMarker(next);
    const replaced = edit([{ kind: "module.assembly.set", module, record: next }], held);
    expect(replaced.reprinted).toBe("assembly-record");
    expect(replaced.text.startsWith(`${nextMark}\n`)).toBe(true);
    expect(replaced.text.split("@assembly")).toHaveLength(2);
    const removed = edit([{ kind: "module.assembly.set", module }], held);
    expect(removed.reprinted).toBe("assembly-record");
    expect(removed.text).toBe(
      'import { helper } from "./util";\n\nconst before = helper(1);\nexport const v = [1, 2]; // kept\n',
    );
    const [reported] = nfModuleChangesV1(fixture(held).project.files, [replaced]);
    // A whole print is shown as its line diff against the text the batch started from.
    expect(reported).toMatchObject({
      path: MAIN_PATH,
      change: "reprinted",
      reason: "assembly-record",
    });
    expect((reported as { diff: string }).diff).toContain(`-${mark}\n+${nextMark}\n`);
    expect(applyHunkText(held, (reported as { diff: string }).diff)).toBe(replaced.text);
  });

  test("a module that prints with a module marker is printed whole", () => {
    const main = "const a = 1;\nconst b = [\n  a,\n];\n";
    const changed = edit(
      [
        {
          kind: "declaration.create",
          owner: { kind: "module", path: MAIN_PATH },
          placement: { kind: "start" },
          source: "const z = 0;",
        },
      ],
      main,
    );
    expect(changed).toMatchObject({ reprinted: "module-marker" });
    const [reprinted, created] = nfModuleChangesV1(fixture(main).project.files, [
      changed,
      { ...changed, path: "app/new.ts", created: true },
    ]);
    expect(reprinted).toMatchObject({
      path: MAIN_PATH,
      change: "reprinted",
      reason: "module-marker",
    });
    expect(applyHunkText(main, (reprinted as { diff: string }).diff)).toBe(changed.text);
    expect(created).toEqual({
      path: "app/new.ts",
      change: "created",
      lineCount: changed.text.split("\n").length - 1,
      utf8Bytes: changed.text.length,
      text: changed.text,
      shownLines: changed.text.split("\n").length - 1,
      continues: false,
    });
    expect(changed.text).toContain("export {};");
  });

  // BUGS #6451: a page moved onto the starter's placeholder read as a new module, its old one unlisted.
  test("a module the batch removed and created again is replaced, and one it removed is listed", () => {
    const main = "const a = 1;\n";
    const page = "export default function Page() {\n  return <main />;\n}\n";
    expect(
      nfModuleChangesV1(
        fixture(main).project.files,
        [{ path: MAIN_PATH, created: true, text: page } as never],
        ["app/admin.tsx"],
      ),
    ).toEqual([
      {
        path: MAIN_PATH,
        change: "replaced",
        lineCount: 3,
        utf8Bytes: page.length,
        text: page,
        shownLines: 3,
        continues: false,
      },
      { path: "app/admin.tsx", change: "removed" },
    ]);
  });
});

describe("module changes as a result reports them", () => {
  const OLD = [
    'import { Chat, conversations, type Conversation } from "karst/chat";',
    'import { title } from "./title";',
    "",
    "export function pick(rows: readonly Conversation[]) {",
    "  return rows[0];",
    "}",
    "",
    "export default function App() {",
    "  const first = pick(conversations);",
    "  return (",
    "    <Chat conversations={conversations} />",
    "  );",
    "}",
    "",
  ].join("\n");
  const NEW = OLD.replace(
    'from "./title";\n',
    'from "./title";\nimport { AppShell } from "./app-shell";\n',
  ).replace(
    "    <Chat conversations={conversations} />\n",
    "    <AppShell>\n      <Chat conversations={conversations} />\n    </AppShell>\n",
  );

  const resultLines = (source: string) =>
    nfStatementLinesV1(
      normalizeProjectModulesSync(
        [
          { path: MAIN_PATH, source },
          { path: "app/title.ts", source: 'export const title = "t";\n' },
        ],
        { catalogRecords: FIXTURE_CATALOG_RECORDS, ...OPTIONS },
      ).files.find((entry) => entry.path === MAIN_PATH)!,
    );

  test("a hunk inside a declaration opens with its first line; a top-level hunk opens bare", () => {
    const hunks = nfLineDiffHunksV1(OLD, NEW);
    const rendered = renderNfModuleHunksV1(OLD, hunks, resultLines(OLD));
    expect(rendered.diff).toBe(
      [
        "@@",
        ' import { Chat, conversations, type Conversation } from "karst/chat";',
        ' import { title } from "./title";',
        '+import { AppShell } from "./app-shell";',
        " ",
        " export function pick(rows: readonly Conversation[]) {",
        "@@ export default function App() {",
        "   const first = pick(conversations);",
        "   return (",
        "-    <Chat conversations={conversations} />",
        "+    <AppShell>",
        "+      <Chat conversations={conversations} />",
        "+    </AppShell>",
        "   );",
        " }",
      ].join("\n"),
    );
    // New-file lines: the import is line 3, the wrapper lines 12-14.
    expect(rendered.changedLines).toEqual([
      [3, 3],
      [12, 14],
    ]);
    expect(applyHunkText(OLD, rendered.diff)).toBe(NEW);
    // Each block's new side, copied as context with one added line, applies to the written text.
    for (const block of rendered.diff.split(/\n(?=@@)/u)) {
      const [head, ...rows] = block.split("\n");
      const context = rows.filter((row) => !row.startsWith("-")).map((row) => ` ${row.slice(1)}`);
      const marked = applyHunkText(NEW, [head, ...context, "+// marker"].join("\n"));
      const kept = context.map((row) => row.slice(1)).join("\n");
      expect(marked).toContain(`${kept}\n// marker\n`);
    }
  });

  test("a second hunk in the same declaration opens bare, so the diff applies in order", () => {
    const lines = Array.from({ length: 12 }, (_, index) => `  const pad${index} = ${index};`);
    const old = OLD.replace("  return (", `${lines.join("\n")}\n  return (`);
    const updated = old
      .replace("  const pad2 = 2;\n", "  const pad2 = 2;\n  const zero = 0;\n")
      .replace("  );\n}", "  );\n  // end\n}");
    const { diff } = renderNfModuleHunksV1(old, nfLineDiffHunksV1(old, updated), resultLines(old));
    expect(diff.split("\n").filter((row) => row.startsWith("@@"))).toEqual([
      "@@ export default function App() {",
      "@@",
    ]);
    expect(applyHunkText(old, diff)).toBe(updated);
  });

  test("a created module carries its text; text over the bound is cut at a line with its size stated", () => {
    expect(nfModuleTextV1("const a = 1;\n")).toEqual({
      lineCount: 1,
      utf8Bytes: 13,
      text: "const a = 1;\n",
      shownLines: 1,
      continues: false,
    });
    const line = `export const value = "${"x".repeat(80)}";\n`;
    const long = line.repeat(100);
    const cut = nfModuleTextV1(long);
    expect(cut).toMatchObject({ lineCount: 100, utf8Bytes: long.length, continues: true });
    expect(cut.text).toBe(line.repeat(Math.floor(NF_MODULE_TEXT_BOUND_V1 / line.length)));
  });
});

describe("area tag and record comments", () => {
  const PATH = "app/area.ts";
  const MODULE = { kind: "module", path: PATH } as const;
  const normalized = (text: string, path = PATH) =>
    normalizeProjectModulesSync([{ path, source: text }], {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...OPTIONS,
    });
  /** The node handle of top-level statement `at` of `text`. */
  const statement = (text: string, at: number, path = PATH): NfNodeHandleV1 => ({
    kind: "node",
    path,
    id: normalized(text, path).files[0]!.nf.children[at]!.id,
  });
  type Target = Extract<NfOperationV1, { kind: "jsdoc.tag.set" }>["target"];
  const set = (target: Target, value = "crm"): NfOperationV1 => ({
    kind: "jsdoc.tag.set",
    target,
    tag: "area",
    value,
  });
  const remove = (target: Target): NfOperationV1 => ({
    kind: "jsdoc.tag.remove",
    target,
    tag: "area",
  });
  const applyHunks = (
    text: string,
    hunks: readonly { start: number; end: number; text: string }[],
  ): string => {
    let out = "";
    let cursor = 0;
    for (const hunk of hunks) {
      out += text.slice(cursor, hunk.start) + hunk.text;
      cursor = hunk.end;
    }
    return out + text.slice(cursor);
  };
  /** How normalization of the edited text attaches the comment that holds `fragment`. */
  const placement = (changed: NfChangedModuleV1, fragment: string) => {
    const row = normalizationSidecarOfV1(changed.file)!.sourceComments.rows.find((entry) =>
      entry.text.includes(fragment),
    )!;
    return { placement: row.placement, owner: row.ownerOccurrencePath };
  };

  /**
   * Applies `operations` to the module `text` with `reprint` off and on, and with CRLF line endings:
   * each time the module is spliced, not printed, its hunks applied to `text` give its text, and the
   * outcome has cold parity. Returns the LF outcome without `reprint`.
   */
  function areaEdit(text: string, operations: readonly NfOperationV1[], extra: ProjectSource = []) {
    let first:
      | { readonly changed: NfChangedModuleV1 | undefined; readonly statuses: readonly string[] }
      | undefined;
    for (const crlf of text.includes("\r") ? [false] : [false, true]) {
      for (const reprint of [false, true]) {
        const source = crlf ? text.replaceAll("\n", "\r\n") : text;
        const sources = [{ path: PATH, source }, ...extra];
        const outcome = applyNfOperationsV1({
          catalogRecords: FIXTURE_CATALOG_RECORDS,
          files: normalizeProjectModulesSync(sources, {
            catalogRecords: FIXTURE_CATALOG_RECORDS,
            ...OPTIONS,
          }).files,
          operations,
          reprint,
        });
        if (outcome.kind !== "applied")
          throw new Error(`refused: ${JSON.stringify(outcome.diagnostic)}`);
        expectOutcomeColdParity(outcome, sources, {
          catalogRecords: FIXTURE_CATALOG_RECORDS,
          ...OPTIONS,
        });
        const changed = outcome.changed.find((entry) => entry.path === PATH);
        if (changed !== undefined) {
          expect(changed.reprinted).toBeUndefined();
          expect(changed.file.nf).toEqual(
            normalizeProjectModulesSync(sources, {
              catalogRecords: FIXTURE_CATALOG_RECORDS,
              ...OPTIONS,
            }).files[0]!.nf,
          );
          expect(applyHunks(source, changed.hunks!)).toBe(changed.text);
        }
        if (first === undefined)
          first = { changed, statuses: outcome.operations.map((result) => result.status) };
        else
          expect(changed?.text).toBe(
            crlf ? first.changed?.text.replaceAll("\n", "\r\n") : first.changed?.text,
          );
      }
    }
    return first!;
  }
  const edited = (text: string, operations: readonly NfOperationV1[]): NfChangedModuleV1 =>
    areaEdit(text, operations).changed!;
  const refusal = (
    text: string,
    operations: readonly NfOperationV1[],
    extra: ProjectSource = [],
  ) => {
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files: normalizeProjectModulesSync([{ path: PATH, source: text }, ...extra], {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files,
      operations,
    });
    if (outcome.kind !== "refused") throw new Error("applied");
    return outcome;
  };

  test("an area edit keeps each text's inline server offsets, though both texts share one NF", () => {
    const text =
      'export function Save() {\n  const save = async (name: string) => {\n    "use server";\n    return name;\n  };\n  return save;\n}\n';
    const offsets = (file: NormFile) =>
      normalizationSidecarOfV1(file)!.inlineServerFunctionOffsets.map((row) => [
        row.startOffset,
        row.endOffset,
      ]);
    const files = normalized(text).files;
    const before = offsets(files[0]!);
    const tag = () => {
      const outcome = applyNfOperationsV1({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        files,
        operations: [set(statement(text, 0))],
      });
      if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome.diagnostic));
      return outcome.changed[0]!.file;
    };
    const first = tag();
    expect(first.nf).toBe(files[0]!.nf);
    const coldFirst = normalized(authenticatedAuthoredSourceTextOf(first)!).files[0]!;
    expect(offsets(first)).toEqual(offsets(coldFirst));
    expect(offsets(first)).not.toEqual(before);
    // The text the edit started from keeps its own offsets, so the same edit again moves them once.
    expect(offsets(files[0]!)).toEqual(before);
    expect(offsets(tag())).toEqual(offsets(coldFirst));
  });

  test("a tag on a declaration without a comment is a new block above it; removing it restores the text", () => {
    const text = "const  a = [1,2]\nexport function helper(n: number) { return n }\n";
    const changed = edited(text, [set(statement(text, 1))]);
    expect(changed.text).toBe(
      "const  a = [1,2]\n/** @area crm */\nexport function helper(n: number) { return n }\n",
    );
    expect(placement(changed, "@area crm")).toEqual({ placement: "leading", owner: "root.1" });
    expect(edited(changed.text, [remove(statement(changed.text, 1))]).text).toBe(text);
    expect(areaEdit(changed.text, [set(statement(changed.text, 1))])).toEqual({
      changed: undefined,
      statuses: ["unchanged"],
    });
    expect(areaEdit(text, [remove(statement(text, 1))])).toEqual({
      changed: undefined,
      statuses: ["unchanged"],
    });
    const bom = "\ufeffexport const x = 1;\n";
    const tagged = edited(bom, [set(statement(bom, 0))]);
    expect(tagged.text).toBe("\ufeff/** @area crm */\nexport const x = 1;\n");
    expect(edited(tagged.text, [remove(statement(tagged.text, 0))]).text).toBe(bom);
  });

  test("a printed module keeps its tags attached and its default detached", () => {
    const text = "export const a = 1;\nexport const b = [2];\n";
    const tagged = edited(edited(text, [set(statement(text, 1), "sales")]).text, [set(MODULE)]);
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files: normalized(tagged.text).files,
      reprint: true,
      operations: [
        {
          kind: "declaration.create",
          owner: MODULE,
          placement: { kind: "start" },
          source: "const z = 0;",
        },
      ],
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome.diagnostic));
    const printed = outcome.changed[0]!;
    expect(printed.reprinted).toBeDefined();
    expect(printed.text).toContain("@area sales");
    expect(placement(printed, "@area sales")).toEqual({ placement: "leading", owner: "root.2" });
    expect(placement(printed, "@area crm")).toEqual({ placement: "scoped", owner: "root" });
    expectOutcomeColdParity(outcome, [{ path: PATH, source: tagged.text }], {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...OPTIONS,
    });
  });

  test("an attached JSDoc block takes the tag as a line and keeps its text", () => {
    const single = "/** Formats money. */\nexport const format = (n: number) => `$${n}`;\n";
    const one = edited(single, [set(statement(single, 0))]);
    expect(one.text).toBe(
      "/**\n * Formats money.\n * @area crm\n */\nexport const format = (n: number) => `$${n}`;\n",
    );
    expect(placement(one, "@area crm")).toEqual({ placement: "leading", owner: "root.0" });
    expect(edited(one.text, [remove(statement(one.text, 0))]).text).toBe(
      "/**\n * Formats money.\n */\nexport const format = (n: number) => `$${n}`;\n",
    );
    const multi =
      "export const a = 1;\n\n  /**\n   * Formats money.\n   *\n   * @param n cents\n   */\nexport function format(n: number) { return n; }\n";
    expect(edited(multi, [set(statement(multi, 1))]).text).toBe(
      multi.replace("   * @param n cents\n", "   * @param n cents\n   * @area crm\n"),
    );
  });

  test("a tag below line and block comments goes directly above the declaration; they become a note and attach again on removal", () => {
    const text = "export const a = 1;\n// one\n// two\nexport const b = 2;\n";
    const changed = edited(text, [set(statement(text, 1))]);
    expect(changed.text).toBe(
      "export const a = 1;\n// one\n// two\n/** @area crm */\nexport const b = 2;\n",
    );
    expect(placement(changed, "two")).toEqual({ placement: "scoped", owner: "root" });
    expect(placement(changed, "@area crm")).toEqual({ placement: "leading", owner: "root.1" });
    const restored = edited(changed.text, [remove(statement(changed.text, 1))]);
    expect(restored.text).toBe(text);
    expect(placement(restored, "two")).toEqual({ placement: "leading", owner: "root.1" });
    const plain = "/* plain */\nexport const b = 2;\n";
    expect(edited(plain, [set(statement(plain, 0))]).text).toBe(
      "/* plain */\n/** @area crm */\nexport const b = 2;\n",
    );
  });

  test("two attached @area lines are replaced by one, and both are removed", () => {
    const text = "/**\n * Doc.\n * @area a\n * @area b\n */\nexport const x = 1;\n";
    expect(edited(text, [set(statement(text, 0))]).text).toBe(
      "/**\n * Doc.\n * @area crm\n */\nexport const x = 1;\n",
    );
    expect(edited(text, [remove(statement(text, 0))]).text).toBe(
      "/**\n * Doc.\n */\nexport const x = 1;\n",
    );
    const only = "export const w = 0;\n/**\n * @area a\n * @area b\n */\nexport const x = 1;\n";
    expect(edited(only, [remove(statement(only, 1))]).text).toBe(
      "export const w = 0;\nexport const x = 1;\n",
    );
    // `@area-record` and a mid-line `@area` are no tags.
    const other = "/** See @area x. */\nexport const x = 1;\n";
    expect(areaEdit(other, [remove(statement(other, 0))]).changed).toBeUndefined();
  });

  test.each([
    {
      header: "none",
      text: "export const x = 1;\n",
      expected: "/** @area crm */\n\nexport const x = 1;\n",
    },
    {
      header: "a BOM",
      text: "﻿export const x = 1;\n",
      expected: "﻿/** @area crm */\n\nexport const x = 1;\n",
    },
    {
      header: "a shebang",
      text: "#!/usr/bin/env node\nexport const x = 1;\n",
      expected: "#!/usr/bin/env node\n/** @area crm */\n\nexport const x = 1;\n",
    },
    {
      header: "a pragma",
      text: "// @ts-nocheck\nexport const x = 1;\n",
      expected: "// @ts-nocheck\n/** @area crm */\n\nexport const x = 1;\n",
    },
    {
      header: "a header comment",
      text: "// Copyright.\n\n/** Doc. */\nexport const x = 1;\n",
      expected: "// Copyright.\n\n/** @area crm */\n\n/** Doc. */\nexport const x = 1;\n",
    },
  ])("a module default goes after the file header: $header", ({ text, expected }) => {
    const changed = edited(text, [set(MODULE)]);
    expect(changed.text).toBe(expected);
    expect(placement(changed, "@area crm")).toEqual({ placement: "scoped", owner: "root" });
    if (text.includes("Doc."))
      expect(placement(changed, "Doc.")).toEqual({ placement: "leading", owner: "root.0" });
    expect(edited(changed.text, [remove(MODULE)]).text).toBe(text);
    const record = edited(text, [
      { kind: "area.record.set", module: MODULE, record: { slug: "crm" } },
    ]);
    expect(record.text).toBe(
      expected.replace("/** @area crm */", '/** @area-record {"slug":"crm"} */'),
    );
  });

  test("several detached @area blocks collapse into the first, keeping their other text", () => {
    const text =
      "/** @area a */\n\n/**\n * Keep this.\n * @area b\n */\n\nexport const x = 1;\n\n/** @area c */\n\nexport const y = 2;\n";
    const changed = edited(text, [set(MODULE)]);
    expect(changed.text).toBe(
      "/** @area crm */\n\n/**\n * Keep this.\n */\n\nexport const x = 1;\n\nexport const y = 2;\n",
    );
    expect(changed.hunks).toHaveLength(3);
    expect(edited(changed.text, [remove(MODULE)]).text).toBe(
      "/**\n * Keep this.\n */\n\nexport const x = 1;\n\nexport const y = 2;\n",
    );
    // An attached tag is not a module default.
    const attached = "/** @area a */\nexport const x = 1;\n";
    expect(edited(attached, [set(MODULE)]).text).toBe(`/** @area crm */\n\n${attached}`);
  });

  test("an instance root and member whose only attached block is their marker get their own block", () => {
    const marker = instanceMarker(instanceRecordFixture("i:unit"));
    const member = "/** @template-instance-member i:unit c:child 0 */";
    const text = `// Root.\n${marker}\nexport const v = [1, 2];\n${member}\nexport const w = 0;\n`;
    const changed = edited(text, [set(statement(text, 0)), set(statement(text, 1))]);
    expect(changed.text).toBe(
      `// Root.\n/** @area crm */\n${marker}\nexport const v = [1, 2];\n/** @area crm */\n${member}\nexport const w = 0;\n`,
    );
    expect(changed.file.nf.children.map((node) => node.children.at(-1)!.kind)).toEqual([
      "Instance",
      "InstanceMember",
    ]);
    expect(placement(changed, "@area crm")).toEqual({ placement: "leading", owner: "root.0" });
    // A JSDoc block above the marker is the root's own, and takes the tag.
    const documented = `/** Rows. */\n${marker}\nexport const v = [1, 2];\n`;
    expect(edited(documented, [set(statement(documented, 0))]).text).toBe(
      `/**\n * Rows.\n * @area crm\n */\n${marker}\nexport const v = [1, 2];\n`,
    );
  });

  test("an area record is set by its slug, keeping the rest of its block, or added as another record", () => {
    const text = '/** @area-record {"slug":"crm"} */\n\nexport {};\n';
    const renamed = areaEdit(text, [
      {
        kind: "area.record.set",
        module: MODULE,
        replaces: "crm",
        record: {
          slug: "sales",
          name: "Sales */ team",
          parent: "crm",
          description: "People\nwe sell to.",
        },
      },
    ]);
    expect(renamed.statuses).toEqual(["changed"]);
    expect(renamed.changed!.text).toBe(
      '/** @area-record {"slug":"sales","name":"Sales *\\/ team","parent":"crm","description":"People\\nwe sell to."} */\n\nexport {};\n',
    );
    expect(placement(renamed.changed!, "@area-record")).toEqual({
      placement: "scoped",
      owner: "root",
    });
    const added = areaEdit(text, [
      { kind: "area.record.set", module: MODULE, record: { slug: "sales" } },
    ]);
    expect(added.statuses).toEqual(["created"]);
    expect(added.changed!.text).toBe(
      '/** @area-record {"slug":"crm"} */\n\n/** @area-record {"slug":"sales"} */\n\nexport {};\n',
    );
    const documented = '/** @area-record {"slug":"crm"}\n * @see docs\n */\n\nexport {};\n';
    expect(
      edited(documented, [
        { kind: "area.record.set", module: MODULE, record: { slug: "crm", name: "CRM" } },
      ]).text,
    ).toBe('/** @area-record {"slug":"crm","name":"CRM"}\n * @see docs\n */\n\nexport {};\n');
    const spanning =
      '/**\n * Areas.\n * @area-record {\n *   "slug": "crm"\n * }\n */\n\nexport {};\n';
    expect(
      edited(spanning, [
        { kind: "area.record.set", module: MODULE, record: { slug: "crm", name: "CRM" } },
      ]).text,
    ).toBe('/**\n * Areas.\n * @area-record {"slug":"crm","name":"CRM"}\n */\n\nexport {};\n');
    // A record of `@area-record` is no tag: the module default is a block of its own.
    expect(areaEdit(text, [remove(MODULE)]).changed).toBeUndefined();
    expect(edited(text, [set(MODULE)]).text).toBe(
      '/** @area-record {"slug":"crm"} */\n\n/** @area crm */\n\nexport {};\n',
    );
  });

  test("a created module may hold only area records", () => {
    const path = "src/areas/crm.area.ts";
    const created = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files: normalized("export const x = 1;\n").files,
      operations: [
        { kind: "module.create", path },
        {
          kind: "area.record.set",
          module: { kind: "module", path },
          record: { slug: "crm", name: "CRM" },
        },
      ],
    });
    if (created.kind !== "applied") throw new Error(JSON.stringify(created.diagnostic));
    expect(created.operations.map((result) => result.status)).toEqual(["created", "created"]);
    expect(created.changed).toMatchObject([
      {
        path,
        created: true,
        text: '/** @area-record {"slug":"crm","name":"CRM"} */\n\nexport {};\n',
      },
    ]);
    expect(created.changed[0]!.file.nf.children).toEqual([]);
    expectOutcomeColdParity(created, [{ path: PATH, source: "export const x = 1;\n" }], {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...OPTIONS,
    });
    const tagOnly = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files: normalized("export const x = 1;\n").files,
      operations: [
        { kind: "module.create", path },
        set({ kind: "module", path } as unknown as typeof MODULE),
      ],
    });
    expect(tagOnly.kind).toBe("refused");
  });

  test("record refusals: no record to replace, a slug two records hold, a rename onto another record, a blank name", () => {
    const text =
      '/** @area-record {"slug":"a"} */\n\n/** @area-record {"slug":"b"} */\n\nexport {};\n';
    const record = (fields: object, replaces?: string): NfOperationV1 => ({
      kind: "area.record.set",
      module: MODULE,
      record: fields as NfAreaRecordV1,
      ...(replaces === undefined ? {} : { replaces }),
    });
    for (const operation of [record({ slug: "c" }, "z"), record({ slug: "b" }, "a")]) {
      expect(refusal(text, [operation]).diagnostic).toMatchObject({
        code: "KST_SOURCE_OPERATION_INAPPLICABLE",
        repair: { params: { operation: "area.record.set", reason: "target" } },
      });
    }
    const twice =
      '/** @area-record {"slug":"a"} */\n\n/** @area-record {"slug":"a","name":"A"} */\n\nexport {};\n';
    expect(refusal(twice, [record({ slug: "a" })]).diagnostic).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
    });
    for (const fields of [
      { slug: "a", name: "  " },
      { slug: "a", description: "" },
    ]) {
      expect(refusal(text, [record(fields)]).diagnostic).toMatchObject({
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: { params: { field: "record" } },
      });
    }
    expect(edited(text, [record({ slug: "b", name: "B" })]).text).toBe(
      text.replace('{"slug":"b"}', '{"slug":"b","name":"B"}'),
    );
  });

  test("an untagged declaration leaves an empty line so the block above it stays a module default", () => {
    const text = "/** @area mod */\n/** @area crm */\nexport const x = 1;\nexport const y = 2;\n";
    const changed = edited(text, [remove(statement(text, 0))]);
    expect(changed.text).toBe("/** @area mod */\n\nexport const x = 1;\nexport const y = 2;\n");
    expect(placement(changed, "@area mod")).toEqual({ placement: "scoped", owner: "root" });
    // A record above the declaration would part from it: the edit refuses.
    const record = '/** @area-record {"slug":"crm"} */\nexport const x = 1;\n';
    expect(refusal(record, [set(statement(record, 0))]).diagnostic).toMatchObject({
      code: "KST_EDIT_OPERATION_REFUSED",
      repair: { params: { reason: "comment-placement" } },
    });
  });

  test("JSDoc lines keep their bytes: indentation, a tag on the opener's or the closer's line, and an empty tag", () => {
    const opener = "/** @area a\n * Example:\n *     indented();\n */\nexport const x = 1;\n";
    expect(edited(opener, [remove(statement(opener, 0))]).text).toBe(
      "/**\n * Example:\n *     indented();\n */\nexport const x = 1;\n",
    );
    expect(edited(opener, [set(statement(opener, 0))]).text).toBe(
      opener.replace("@area a", "@area crm"),
    );
    const closer = "/**\n * Example:\n *     indented();  */\nexport const x = 1;\n";
    expect(edited(closer, [set(statement(closer, 0))]).text).toBe(
      "/**\n * Example:\n *     indented();\n * @area crm\n */\nexport const x = 1;\n",
    );
    const tagged = "/** Doc\n * @area a */\nexport const x = 1;\n";
    expect(edited(tagged, [remove(statement(tagged, 0))]).text).toBe(
      "/** Doc\n */\nexport const x = 1;\n",
    );
    expect(edited(tagged, [set(statement(tagged, 0))]).text).toBe(
      "/** Doc\n * @area crm */\nexport const x = 1;\n",
    );
    const empty = "/**@area*/\nexport const x = 1;\n";
    expect(edited(empty, [set(statement(empty, 0))]).text).toBe(
      "/** @area crm */\nexport const x = 1;\n",
    );
    expect(edited(empty, [remove(statement(empty, 0))]).text).toBe("export const x = 1;\n");
    const bare = "/**\n * Doc.\n * @area\n */\nexport const x = 1;\n";
    expect(edited(bare, [set(statement(bare, 0))]).text).toBe(
      bare.replace("@area\n", "@area crm\n"),
    );
  });

  test("a removed module default takes one empty line after it, not several", () => {
    expect(edited("/** @area crm */\n\n\nexport const x = 1;\n", [remove(MODULE)]).text).toBe(
      "\n\nexport const x = 1;\n",
    );
  });

  test("a block attached to a statement that declares no node is a module default", () => {
    const extra = [{ path: "app/y.ts", source: "export const y = 1;\n" }];
    const imported =
      '/** @area a */\nimport { y } from "./y";\n\n/** @area b */\n\nexport const x = y;\n';
    expect(areaEdit(imported, [set(MODULE)], extra).changed!.text).toBe(
      '/** @area crm */\nimport { y } from "./y";\n\nexport const x = y;\n',
    );
    expect(areaEdit(imported, [remove(MODULE)], extra).changed!.text).toBe(
      'import { y } from "./y";\n\nexport const x = y;\n',
    );
    const logged = "export const x = 1;\n/** @area a */\nconsole.log(x);\n";
    expect(edited(logged, [set(MODULE)]).text).toBe(
      "export const x = 1;\n/** @area crm */\nconsole.log(x);\n",
    );
    expect(refusal(logged, [set(statement(logged, 1))]).diagnostic).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      repair: { params: { reason: "target" } },
    });
    // A block above a statement of several declarators is the module default too.
    const declarators = "/** @area a */\nexport const p = 1, q = 2;\n";
    expect(edited(declarators, [set(MODULE)]).text).toBe(
      "/** @area crm */\nexport const p = 1, q = 2;\n",
    );
    expect(edited(declarators, [remove(MODULE)]).text).toBe("export const p = 1, q = 2;\n");
  });

  test("areaBlocksOfV1 classifies a module's area blocks as the tag operations do", () => {
    const text =
      '/** @area imp */\nimport { y } from "./y";\n\n/** @area-record {"slug":"crm"} */\n\n/** @area det */\n\n' +
      "/**\n * @area crm\n * @internal\n */\nexport function f() {\n  /** @area nested */\n  return y;\n}\n" +
      "/** @area log */\nconsole.log([1].map(() => {\n  /** @area callback */\n  return y;\n}));\n/** Plain doc. */\nexport const z = 1;\n";
    const file = normalizeProjectModulesSync(
      [
        { path: PATH, source: text },
        { path: "app/y.ts", source: "export const y = 1;\n" },
      ],
      { catalogRecords: FIXTURE_CATALOG_RECORDS, ...OPTIONS },
    ).files[0]!;
    const blocks = areaBlocksOfV1(file);
    expect(
      blocks.map((block) => [block.text.replace(/\s+/gu, " "), block.role, block.internal]),
    ).toEqual([
      ["/** @area imp */", { default: true }, false],
      ['/** @area-record {"slug":"crm"} */', { default: true }, false],
      ["/** @area det */", { default: true }, false],
      ["/** * @area crm * @internal */", { attached: 1 }, true],
      ["/** @area log */", { default: true }, false],
    ]);
    expect(blocks[1]!.lines.records).toEqual([{ line: 0, json: '{"slug":"crm"}' }]);
    expect(blocks.every((block) => text.slice(block.start, block.end) === block.text)).toBe(true);
    // The writer sees the same defaults: setting one rewrites the first, removes the others' tags, and leaves the rest.
    const extra = [{ path: "app/y.ts", source: "export const y = 1;\n" }];
    const changed = areaEdit(text, [set(MODULE)], extra).changed!.text;
    expect(changed).toContain("/** @area crm */\nimport");
    for (const kept of [
      "@area nested",
      "@area callback",
      " * @area crm\n * @internal",
      "Plain doc.",
    ])
      expect(changed).toContain(kept);
    for (const gone of ["@area det", "@area log", "@area imp"]) expect(changed).not.toContain(gone);
  });

  test.each([
    { name: "if", code: "if (Math.random() > 1) {\n  console.log(1);\n}" },
    { name: "for", code: "for (const n of [1]) {\n  console.log(n);\n}" },
    { name: "try", code: "try {\n  console.log(1);\n} catch {\n  console.log(2);\n}" },
    { name: "a block", code: "{\n  console.log(1);\n}" },
  ])("a block above a statement that declares nothing is the module default: $name", ({ code }) => {
    const text = `/** @area a */\n${code}\nexport const x = 1;\n`;
    expect(areaBlocksOfV1(normalized(text).files[0]!).map((block) => block.role)).toEqual([
      { default: true },
    ]);
    expect(edited(text, [set(MODULE)]).text).toBe(text.replace("@area a", "@area crm"));
    expect(edited(text, [remove(MODULE)]).text).toBe(text.replace("/** @area a */\n", ""));
    expect(refusal(text, [set(statement(text, 0))]).diagnostic).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      repair: { params: { reason: "target" } },
    });
  });

  test("an attached block holding both a record and a tag refuses a tag edit", () => {
    const text = '/**\n * @area-record {"slug":"crm"}\n * @area crm\n */\nexport const x = 1;\n';
    for (const operation of [set(statement(text, 0), "sales"), remove(statement(text, 0))]) {
      expect(refusal(text, [operation]).diagnostic).toMatchObject({
        code: "KST_EDIT_OPERATION_REFUSED",
        repair: { params: { reason: "comment-placement" } },
      });
    }
  });

  test("a block between declarators is inside the statement: neither tag nor default, and the declarator refusal names its siblings", () => {
    const text = "export const one = 1,\n  /** @area deals */\n  two = 2;\n";
    expect(areaBlocksOfV1(normalized(text).files[0]!)).toEqual([]);
    expect(refusal(text, [set(statement(text, 1))]).diagnostic).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      message: expect.stringContaining("two is declared in one statement with one"),
    });
    expect(areaEdit(text, [remove(MODULE)]).changed).toBeUndefined();
  });

  test("areaJsdocLinesV1 reads tag and record lines as the reader does", () => {
    expect(areaJsdocLinesV1("/**@area*/")).toEqual({
      tags: [{ line: 0, text: "@area", slugs: [] }],
      records: [],
    });
    expect(
      areaJsdocLinesV1(
        '/**\n * Doc.\n * @area crm extra\n * @area-record {"slug":\n *  "crm"}\n * @see x\n */',
      ),
    ).toEqual({
      tags: [{ line: 2, text: "@area crm extra", slugs: ["crm", "extra"] }],
      records: [{ line: 3, json: '{"slug":\n"crm"}' }],
    });
    expect(areaJsdocLinesV1("/** @area-record {} */")).toEqual({
      tags: [],
      records: [{ line: 0, json: "{}" }],
    });
    for (const text of [
      "// @area crm",
      "/* @area crm */",
      "/** @areas crm */",
      "/** See @area crm. */",
    ]) {
      expect(areaJsdocLinesV1(text)).toEqual({ tags: [], records: [] });
    }
  });

  test("refusals: one declarator of several, another tag, a slug outside the grammar, and a directive", () => {
    const declarators = "export const a = 1, b = 2;\n";
    expect(refusal(declarators, [set(statement(declarators, 1))]).diagnostic).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      message: expect.stringContaining("b is declared in one statement with a"),
      repair: { params: { reason: "target" } },
    });
    expect(refusal(declarators, [set(statement(declarators, 0))]).diagnostic).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      message: expect.stringContaining("a is declared in one statement with b"),
    });
    const noted = "// @ts-expect-error\n// note\nexport const y: number = 'a';\n";
    expect(refusal(noted, [set(statement(noted, 0))]).diagnostic).toMatchObject({
      code: "KST_EDIT_OPERATION_REFUSED",
      repair: { params: { reason: "comment-placement" } },
    });
    const text = "export const x = 1;\n";
    expect(
      refusal(text, [
        {
          kind: "jsdoc.tag.set",
          target: statement(text, 0),
          tag: "internal" as "area",
          value: "crm",
        },
      ]).diagnostic,
    ).toMatchObject({
      code: "KST_SOURCE_REQUEST_INVALID",
      repair: { params: { reason: "request-shape", field: "tag" } },
    });
    expect(
      refusal(text, [
        { kind: "jsdoc.tag.remove", target: MODULE, tag: "template-instance" as "area" },
      ]).diagnostic,
    ).toMatchObject({ code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field: "tag" } } });
    expect(refusal(text, [set(MODULE, "Bad slug")]).diagnostic).toMatchObject({
      code: "KST_SOURCE_REQUEST_INVALID",
      repair: { params: { field: "value" } },
    });
    const directive = "// @ts-expect-error\nexport const y: number = 'a';\n";
    expect(refusal(directive, [set(statement(directive, 0))]).diagnostic).toMatchObject({
      code: "KST_EDIT_OPERATION_REFUSED",
      repair: { params: { reason: "comment-placement" } },
    });
  });

  /**
   * Applies `operations`, which edit code of the module `text` too, with `reprint` off and on: each
   * outcome has cold parity, and the spliced module's hunks applied to `text` give its text.
   * Returns the outcome without `reprint`, and the changed module of each.
   */
  function composed(text: string, operations: readonly NfOperationV1[]) {
    const sources = [{ path: PATH, source: text }];
    const [spliced, printed] = [false, true].map((reprint) => {
      const outcome = applyNfOperationsV1({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        files: normalized(text).files,
        operations,
        reprint,
      });
      if (outcome.kind !== "applied")
        throw new Error(`refused: ${JSON.stringify(outcome.diagnostic)}`);
      expectOutcomeColdParity(outcome, sources, {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      });
      return { outcome, changed: outcome.changed.find((entry) => entry.path === PATH)! };
    });
    expect(spliced!.changed.reprinted).toBeUndefined();
    expect(applyHunks(text, spliced!.changed.hunks!)).toBe(spliced!.changed.text);
    expect(printed!.changed.reprinted).toBe("auto-reprint");
    return { outcome: spliced!.outcome, changed: [spliced!.changed, printed!.changed] };
  }

  test("area edits compose with code edits of the module: a tag lands on its declaration as the batch leaves it", () => {
    const text = "export const a = 1;\n\nexport const b = 2;\n";
    const b = statement(text, 1);
    const insert: NfOperationV1 = {
      kind: "declaration.create",
      owner: MODULE,
      placement: { kind: "after", target: statement(text, 0) },
      source: "const z = 0;",
    };
    // Either order: the tag is written to the final text, above b, which the insert moved to statement 2.
    for (const operations of [
      [set(b), insert],
      [insert, set(b)],
    ]) {
      const { outcome, changed } = composed(text, operations);
      expect(outcome.operations.map((result) => result.status)).toEqual(
        operations[0] === insert ? ["created", "changed"] : ["changed", "created"],
      );
      for (const module of changed) {
        expect(module.text).toMatch(
          /const z = 0;\n(?:\n)?\/\*\* @area crm \*\/\nexport const b = 2;\n$/u,
        );
        expect(placement(module, "@area crm")).toEqual({ placement: "leading", owner: "root.2" });
      }
    }
    // A replaced declaration keeps its tag; module defaults and records compose too.
    const replace: NfOperationV1 = {
      kind: "declaration.replace",
      target: b,
      source: "export const b = 3;",
    };
    const record: NfOperationV1 = {
      kind: "area.record.set",
      module: MODULE,
      record: { slug: "crm" },
    };
    for (const module of composed(text, [set(b, "sales"), replace, set(MODULE), record]).changed) {
      expect(module.text).toContain("/** @area sales */\nexport const b = 3;");
      expect(placement(module, "@area sales")).toEqual({ placement: "leading", owner: "root.1" });
      expect(placement(module, "@area crm")).toEqual({ placement: "scoped", owner: "root" });
      expect(placement(module, "@area-record")).toEqual({ placement: "scoped", owner: "root" });
    }
    const tagged = "export const a = 1;\n\n/** @area crm */\nexport const b = 2;\n";
    const start: NfOperationV1 = {
      kind: "declaration.create",
      owner: MODULE,
      placement: { kind: "start" },
      source: "const z = 0;",
    };
    for (const module of composed(tagged, [remove(statement(tagged, 1)), start]).changed)
      expect(module.text).not.toContain("@area");
    // A tag on a declaration the batch removes refuses at the tag.
    expect(refusal(text, [set(b), { kind: "declaration.remove", target: b }])).toMatchObject({
      index: 0,
      diagnostic: {
        code: "KST_SOURCE_OPERATION_INAPPLICABLE",
        repair: { params: { operation: "jsdoc.tag.set", reason: "target" } },
      },
    });
  });

  test("a tag names a module or a module declaration the batch created by its alias", () => {
    const text = "export const a = 1;\n";
    const created: NfOperationV1 = {
      kind: "declaration.create",
      owner: MODULE,
      placement: { kind: "start" },
      source: "export const made = 2;",
      as: "made",
    };
    for (const module of composed(text, [created, set({ kind: "alias", name: "made" })]).changed) {
      expect(module.text).toMatch(/^\/\*\* @area crm \*\/\nexport const made = 2;\n/u);
      expect(placement(module, "@area crm")).toEqual({ placement: "leading", owner: "root.0" });
    }
    const path = "app/made.ts";
    const mod = { kind: "alias", name: "mod" } as const;
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files: normalized(text).files,
      operations: [
        { kind: "module.create", path, as: "mod" },
        {
          kind: "declaration.create",
          owner: mod,
          placement: { kind: "start" },
          source: "export const x = 1;",
          as: "x",
        },
        {
          kind: "declaration.create",
          owner: mod,
          placement: { kind: "after", target: { kind: "alias", name: "x" } },
          source: "export const y = 2;",
          as: "y",
        },
        set({ kind: "alias", name: "y" }, "sales"),
        set(mod),
      ],
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome.diagnostic));
    expectOutcomeColdParity(outcome, [{ path: PATH, source: text }], {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...OPTIONS,
    });
    const made = outcome.changed.find((entry) => entry.path === path)!;
    expect(made.text).toMatch(/\/\*\* @area sales \*\/\nexport const y = 2;/u);
    expect(placement(made, "@area sales")).toEqual({ placement: "leading", owner: "root.1" });
    expect(placement(made, "@area crm")).toEqual({ placement: "scoped", owner: "root" });
    expect(refusal(text, [set({ kind: "alias", name: "absent" })]).diagnostic).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      repair: { params: { reason: "alias" } },
    });
  });

  test("area.record.remove takes a record's lines out of its block, and a block left empty goes", () => {
    const drop = (slug: string): NfOperationV1 => ({
      kind: "area.record.remove",
      module: MODULE,
      slug,
    });
    const text = '/** @area-record {"slug":"crm"} */\n\nexport {};\n';
    expect(areaEdit(text, [drop("crm")])).toMatchObject({
      changed: { text: "export {};\n" },
      statuses: ["changed"],
    });
    expect(
      edited('/** @area-record {"slug":"crm"}\n * @see docs\n */\n\nexport {};\n', [drop("crm")])
        .text,
    ).toBe("/**\n * @see docs\n */\n\nexport {};\n");
    const spanning =
      '/**\n * Areas.\n * @area-record {\n *   "slug": "crm"\n * }\n */\n\nexport {};\n';
    expect(edited(spanning, [drop("crm")]).text).toBe("/**\n * Areas.\n */\n\nexport {};\n");
    const both =
      '/**\n * @area-record {"slug":"crm"}\n * @area-record {"slug":"sales"} */\n\nexport {};\n';
    expect(edited(both, [drop("sales")]).text).toBe(
      '/**\n * @area-record {"slug":"crm"}\n */\n\nexport {};\n',
    );
    expect(edited(both, [drop("crm"), drop("sales")]).text).toBe("export {};\n");
    const twice =
      '/** @area-record {"slug":"a"} */\n\n/** @area-record {"slug":"a","name":"A"} */\n\nexport {};\n';
    for (const [source, slug] of [
      [text, "sales"],
      [twice, "a"],
    ] as const) {
      expect(refusal(source, [drop(slug)]).diagnostic).toMatchObject({
        code: "KST_SOURCE_OPERATION_INAPPLICABLE",
        repair: { params: { operation: "area.record.remove", reason: "target" } },
      });
    }
    expect(refusal(text, [drop("Bad")]).diagnostic).toMatchObject({
      code: "KST_SOURCE_REQUEST_INVALID",
      repair: { params: { field: "slug" } },
    });
  });

  test.each([
    {
      name: "a default before the root",
      text: "/** @area mod */\n\nexport function Root() {\n  // inner\n  return <p />;\n}\n",
      kept: "/** @area mod */",
    },
    {
      name: "a default after the root",
      text: "export function Root() {\n  return <p />;\n}\n\n/** @area mod */\n",
      kept: "/** @area mod */",
    },
    {
      name: "a record",
      text: '/** @area-record {"slug":"crm"} */\n\nexport function Root() {\n  return <p />;\n}\n',
      kept: '/** @area-record {"slug":"crm"} */',
    },
    {
      name: "a default after an import",
      text: 'import { y } from "./y";\n\n/** @area mod */\n\nexport function Root() {\n  return <p>{y}</p>;\n}\n',
      kept: "/** @area mod */",
    },
    {
      name: "a record after an import",
      text: 'import { y } from "./y";\n\n/** @area-record {"slug":"crm"} */\n\nexport function Root() {\n  return <p>{y}</p>;\n}\n',
      kept: '/** @area-record {"slug":"crm"} */',
    },
  ])(
    "an instance replace with discardEdits keeps the module's area notes: $name",
    ({ text, kept }) => {
      const path = "app/owned.tsx";
      const sources = [
        { path, source: text },
        { path: "app/y.ts", source: "export const y = 1;\n" },
      ];
      const files = normalizeProjectModulesSync(sources, {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files;
      const root = files[0]!.nf.children.findIndex((node) => node.kind === "ComponentDecl");
      const member = { key: "root", use: 0 };
      const outcome = applyNfOperationsV1({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        files,
        operations: [
          {
            kind: "instance.update",
            id: "i:example",
            previous: [
              { member, target: { kind: "node", path, id: files[0]!.nf.children[root]!.id } },
            ],
            next: [
              {
                member,
                source: `export function Root() { return <h1>{${text.includes("import") ? "y" : "1"}}</h1>; }`,
              },
            ],
            nodePairs: [],
            discardEdits: true,
          },
        ],
      });
      if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome.diagnostic));
      const changed = outcome.changed.find((entry) => entry.path === path)!;
      expect(changed.text.split(kept)).toHaveLength(2);
      expect(changed.text).not.toContain("inner");
      expect(placement(changed, kept)).toEqual({ placement: "scoped", owner: "root" });
      expectOutcomeColdParity(outcome, sources, {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      });
    },
  );

  test("an instance replace with discardEdits carries several root tags with the printed line ending", () => {
    const path = "app/owned.tsx";
    const text =
      "export const k = 1;\r\n/**\r\n * Doc.\r\n * @area a\r\n * @area b\r\n */\r\nexport function Root() {\r\n  return <p />;\r\n}\r\n";
    const member = { key: "root", use: 0 };
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files: normalized(text, path).files,
      operations: [
        {
          kind: "instance.update",
          id: "i:example",
          previous: [{ member, target: statement(text, 1, path) }],
          next: [{ member, source: "export function Root() { return <h1 />; }" }],
          nodePairs: [],
          discardEdits: true,
        },
      ],
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome.diagnostic));
    // The module is printed with "\n" line endings, and the carried block is written with them too.
    expect(outcome.changed[0]!.text).toBe(
      "export const k = 1;\n/**\n * @area a\n * @area b\n */\nexport function Root() {\n  return (\n    <h1 />\n  );\n}\n",
    );
    expectOutcomeColdParity(outcome, [{ path, source: text }], {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...OPTIONS,
    });
  });

  test("an instance replace with discardEdits keeps only the root's @area tag of its comments", () => {
    const path = "app/owned.tsx";
    const text =
      "/**\n * Lists rows.\n * @area crm\n */\nexport function Root() {\n  // inner\n  return <p />;\n}\n";
    const member = { key: "root", use: 0 };
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files: normalized(text, path).files,
      operations: [
        {
          kind: "instance.update",
          id: "i:example",
          previous: [{ member, target: statement(text, 0, path) }],
          next: [{ member, source: "export function Root() { return <h1 />; }" }],
          nodePairs: [],
          discardEdits: true,
        },
      ],
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome.diagnostic));
    expect(outcome.changed[0]!.text).toBe(
      "/** @area crm */\nexport function Root() {\n  return (\n    <h1 />\n  );\n}\n",
    );
    expectOutcomeColdParity(outcome, [{ path, source: text }], {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...OPTIONS,
    });
  });
});

/**
 * Name rows and name edits. A final NF is the cold
 * normal form of the module renamed by hand, as an NF operation would produce it.
 */
describe("name edits", () => {
  const CARD =
    "export function Card(props: { title: string }) {\n  return <h1>{props.title}</h1>;\n}\n";
  const PANEL = `import { createSignal } from 'solid-js';
import { Card } from "./card";

/** @area shop */
export function Panel(props: { title: string; tone: string }) {
  // the count
  const [count, setCount] = createSignal(0);
  const step = (amount: number) => setCount(count() + amount); // add
  const tone = props.tone;
  return (
    <section   class="panel">
      <Card title={props.title} />
      <span>{count()} {tone}</span>
      <button onClick={() => step(1)}>add</button>
    </section>
  );
}

const Shell = () => <Panel title="x" tone="y" />;
export default Shell;
`;
  const sources = (main: string, card = CARD): ProjectSource => [
    { path: "app/card.tsx", source: card },
    { path: MAIN_PATH, source: main },
  ];
  const fileOf = (files: readonly NormFile[], path = MAIN_PATH) =>
    files.find((file) => file.path === path)!;

  /**
   * Splices `observed` to the NF of `renamed`: the outcome, which has cold parity (NF, sidecar
   * rows, comments and area tags) with the spliced text.
   */
  function splice(observed: NormFile, final: ProjectSource, path = MAIN_PATH) {
    const outcome = spliceOrReprint(observed, final, path);
    if (outcome.kind !== "spliced") throw new Error(`reprinted: ${outcome.reason}`);
    return outcome;
  }
  /** The splice outcome; a spliced one has cold parity with its text. */
  function spliceOrReprint(observed: NormFile, final: ProjectSource, path = MAIN_PATH) {
    const target = fileOf(
      normalizeProjectModulesSync(final, { catalogRecords: FIXTURE_CATALOG_RECORDS, ...OPTIONS })
        .files,
      path,
    );
    // The executor's comment table: the observed rows, owned by the final nodes at their paths.
    const table = normalizationSidecarOfV1(observed)!.sourceComments;
    const comments = {
      ...table,
      rows: table.rows.map((row) => ({
        ...row,
        ownerContentId: nodeAtPath(
          target.nf,
          row.ownerOccurrencePath === "root"
            ? []
            : row.ownerOccurrencePath.slice(5).split(".").map(Number),
        )!.id,
      })),
    };
    const outcome = spliceChangedModuleV1(
      observed,
      target,
      comments,
      new Set(final.map((file) => file.path)),
    );
    if (outcome.kind !== "spliced") return outcome;
    const again = fileOf(
      normalizeProjectModulesSync(
        final.map((file) => (file.path === path ? { path, source: outcome.text } : file)),
        { catalogRecords: FIXTURE_CATALOG_RECORDS, ...OPTIONS },
      ).files,
      path,
    );
    expect(outcome.file.nf).toEqual(again.nf);
    expect(normalizationSidecarOfV1(outcome.file)).toEqual(normalizationSidecarOfV1(again));
    return outcome;
  }
  const identifier = /^[A-Za-z_$][\w$]*$/u;

  test("each renamed site is one name edit and every other byte is kept", () => {
    const renamed = rewritten(
      PANEL,
      ["import { Card }", "import { ProductCard }"],
      ["<Card title", "<ProductCard title"],
      ["export function Panel(", "export function Board("],
      ['<Panel title="x"', '<Board heading="x"'],
      ["const [count,", "const [total,"],
      ["{count()} ", "{total()} "],
      ["setCount(count() + amount)", "setCount(total() + delta)"],
      ["(amount: number)", "(delta: number)"],
      ["{props.title}", "{props.label}"],
      ["props.tone;", "props.hue;"],
      ["<section   class", "<article   class"],
      ["</section>", "</article>"],
      ["const Shell =", "const Frame ="],
      ["export default Shell;", "export default Frame;"],
    );
    const observed = fileOf(
      normalizeProjectModulesSync(sources(PANEL), {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files,
    );
    const outcome = splice(
      observed,
      sources(renamed, CARD.replace("function Card(", "function ProductCard(")),
    );
    expect(outcome.text).toBe(renamed);
    expect(outcome.hunks.length).toBe(16);
    for (const hunk of outcome.hunks) {
      expect(PANEL.slice(hunk.start, hunk.end)).toMatch(identifier);
      expect(hunk.text).toMatch(identifier);
    }
    // The renamed declaration with `export default` beside it, the closing tag, the import written once.
    const rows = normalizationSidecarOfV1(outcome.file)!.nameRows;
    const spelled = (text: string) =>
      rows.filter((row) => renamed.slice(row.start, row.end) === text).map((row) => row.role ?? "");
    expect(spelled("Frame")).toEqual(["", "export"]);
    expect(spelled("article")).toEqual(["", "closing"]);
    expect(spelled("ProductCard")).toEqual(["", ""]);
    expect(spelled("delta")).toEqual([""]);
  });

  test("the card module's declaration takes one name edit too", () => {
    const observed = fileOf(
      normalizeProjectModulesSync(sources(PANEL), {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files,
      "app/card.tsx",
    );
    const card = CARD.replace("function Card(", "function ProductCard(");
    const outcome = splice(
      observed,
      sources(
        PANEL.replace("import { Card }", "import { ProductCard }").replace(
          "<Card title",
          "<ProductCard title",
        ),
        card,
      ),
      "app/card.tsx",
    );
    expect(outcome.text).toBe(card);
    expect(outcome.hunks).toEqual([
      { start: CARD.indexOf("Card("), end: CARD.indexOf("Card(") + 4, text: "ProductCard" },
    ]);
  });

  test("an aliased import renames its imported name and keeps its local; a binding written once takes the whole token", () => {
    const main =
      'import { Card as Tile } from "./card";\nimport { Card } from "./card";\n\nexport const pair = [Tile, Card];\n';
    const card = CARD.replace("function Card(", "function ProductCard(");
    const observed = fileOf(
      normalizeProjectModulesSync(sources(main), {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files,
    );
    // The written-once binding renamed with its uses; the aliased one keeps its local.
    const renamed =
      'import { ProductCard as Tile } from "./card";\nimport { ProductCard } from "./card";\n\nexport const pair = [Tile, ProductCard];\n';
    const outcome = splice(observed, sources(renamed, card));
    expect(outcome.text).toBe(renamed);
    expect(outcome.hunks).toHaveLength(3);
    // Aliasing a written-once binding splits its token: the import statement is printed again.
    const aliased =
      'import { Card as Tile } from "./card";\nimport { Card as Other } from "./card";\n\nexport const pair = [Tile, Other];\n';
    const split = splice(observed, sources(aliased));
    expect(split.text).toBe(aliased);
    expect(split.hunks.map((hunk) => main.slice(hunk.start, hunk.end))).toEqual([
      'import { Card } from "./card";\n',
      "Card",
    ]);
  });

  test("rows that end on a renamed name move their end; a type query has no name row and is printed again", () => {
    const main =
      'import { Card } from "./card";\n\ntype Kind = typeof Card;\nexport const pick = () => Card;\nexport const kinds: Kind[] = [];\n';
    const observed = fileOf(
      normalizeProjectModulesSync(sources(main), {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files,
    );
    const renamed = main.replaceAll("Card", "Tile");
    const outcome = splice(
      observed,
      sources(renamed, CARD.replace("function Card(", "function Tile(")),
    );
    expect(outcome.text).toBe(renamed);
    // `() => Card` keeps its start and moves its end with the name.
    const arrow = (text: string, file: NormFile) =>
      authenticatedSourceMapOccurrencesOf(file)!
        .filter((row) => text.slice(row.start, row.end).startsWith("() =>"))
        .map((row) => text.slice(row.start, row.end));
    expect(arrow(renamed, outcome.file)).toEqual(["() => Tile"]);
    expect(arrow(main, observed)).toEqual(["() => Card"]);
    expect(outcome.hunks.map((hunk) => main.slice(hunk.start, hunk.end))).toEqual([
      "Card",
      "type Kind = typeof Card;\n",
      "Card",
    ]);
  });

  test("a name edit after a restart restore and after a second splice", () => {
    const project = normalizeProjectModulesSync(sources(PANEL), {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...OPTIONS,
    });
    const restored = restoreNormalizedProjectFilesV1(
      project.files.map((file) => ({
        nf: file.nf,
        source: file.path === MAIN_PATH ? PANEL : CARD,
        sidecar: JSON.parse(JSON.stringify(normalizationSidecarOfV1(file))),
      })),
    );
    const first = rewritten(
      PANEL,
      ["const [count,", "const [total,"],
      ["{count()} ", "{total()} "],
      ["setCount(count()", "setCount(total()"],
    );
    const once = splice(fileOf(restored), sources(first));
    expect(once.text).toBe(first);
    const second = rewritten(first, ["const step =", "const bump ="], ["step(1)", "bump(1)"]);
    const twice = splice(once.file, sources(second));
    expect(twice.text).toBe(second);
    expect(twice.hunks.map((hunk) => first.slice(hunk.start, hunk.end))).toEqual(["step", "step"]);
  });

  test.each([
    ["LF", "\n", "x"],
    ["CRLF", "\r\n", "x"],
    ["astral characters", "\n", "😀"],
  ])(
    "an insert into a case clause splices alike from a fresh and a restored file: %s",
    (_label, eol, mark) => {
      const main = (
        "export function pick(n: number) {\n  switch (n) {\n    case 1:\n      String('one');\n" +
        `      return 1;\n    default:\n      return String('${mark}');\n  }\n}\n`
      ).replaceAll("\n", eol);
      const files = normalizeProjectModulesSync(sources(main), {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files;
      const restored = restoreNormalizedProjectFilesV1(
        files.map((file) => ({
          nf: file.nf,
          source: file.path === MAIN_PATH ? main : CARD,
          sidecar: JSON.parse(JSON.stringify(normalizationSidecarOfV1(file))),
        })),
      );
      const final = sources(
        main.replace(`      return 1;${eol}`, `      String('two');${eol}      return 1;${eol}`),
      );
      const fresh = spliceOrReprint(fileOf(files), final);
      const again = spliceOrReprint(fileOf(restored), final);
      expect(fresh.kind).toBe("spliced");
      expect(again).toMatchObject({ kind: fresh.kind, text: (fresh as { text: string }).text });
      expect(issuedSpansOfV1(fileOf(restored))).toEqual(issuedSpansOfV1(fileOf(files)));
    },
  );

  test("a range that no longer spells the old name rewrites its enclosing unit, with parity", () => {
    const main =
      "export function make() {\n  const count = 1;\n  const twice = count * 2;\n  return twice;\n}\n";
    const file = fileOf(
      normalizeProjectModulesSync(sources(main), {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files,
    );
    // A value use whose range spells another name (`cuont`): its row passes restore, which reads only name rows.
    const at = main.indexOf("count * 2");
    const forged = `${main.slice(0, at)}cuont${main.slice(at + 5)}`;
    const sidecar = issuedNormalizationOfV1(file)!;
    const observed = restoreNormalizedFileV1(
      file.nf,
      forged,
      {
        ...sidecar,
        sourceComments: {
          ...sidecar.sourceComments,
          sourceFingerprint: sourceCommentFingerprintV1(forged),
        },
      },
      file.imports,
    );
    const renamed = main.replaceAll("count", "total");
    const outcome = splice(observed, sources(renamed));
    expect(outcome.text).toBe(renamed);
    expect(outcome.hunks.map((hunk) => forged.slice(hunk.start, hunk.end))).toEqual([
      "count",
      "  const twice = cuont * 2;\n",
    ]);
  });

  test("a shorthand property spells its key: renaming its value writes the key apart", () => {
    const main = "export function make() {\n  const count = 1;\n  return { count };\n}\n";
    const observed = fileOf(
      normalizeProjectModulesSync(sources(main), {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files,
    );
    const renamed = "export function make() {\n  const total = 1;\n  return { count: total };\n}\n";
    const outcome = splice(observed, sources(renamed));
    expect(outcome.text).toBe(renamed);
    expect(outcome.hunks.map((hunk) => main.slice(hunk.start, hunk.end))).toEqual([
      "count",
      "  return { count };\n",
    ]);
  });

  test("a props local read by a prop-path read is renamed with its component", () => {
    const main =
      "export function Label(props: { text: string }) {\n  return <b>{props.text}</b>;\n}\n";
    const observed = fileOf(
      normalizeProjectModulesSync(sources(main), {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files,
    );
    const outcome = splice(observed, sources(main.replaceAll("props", "input")));
    // `{props.text}` spells the local without holding it: the statement is printed again.
    expect(outcome.hunks).toEqual([{ start: 0, end: main.length, text: outcome.text }]);
  });

  test("a member name is one name edit", () => {
    const main = "const point = { x: 1, z: 2 };\nexport const y = point.x;\n";
    const observed = fileOf(
      normalizeProjectModulesSync(sources(main), {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files,
    );
    const renamed = main.replace("point.x", "point.z");
    const outcome = splice(observed, sources(renamed));
    expect(outcome.text).toBe(renamed);
    expect(outcome.hunks).toEqual([
      { start: main.indexOf("point.x") + 6, end: main.indexOf("point.x") + 7, text: "z" },
    ]);
  });

  test("a renamed self-closing element that takes children writes its new tag at both ends", () => {
    const main =
      "export function Root() {\n  return (\n    <div>\n      <p />\n    </div>\n  );\n}\n";
    const observed = fileOf(
      normalizeProjectModulesSync(sources(main), {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files,
    );
    const renamed =
      "export function Root() {\n  return (\n    <div>\n      <h1>\n        <b>\n          hi\n        </b>\n      </h1>\n    </div>\n  );\n}\n";
    const outcome = splice(observed, sources(renamed));
    expect(outcome.text).toBe(renamed);
    const rows = normalizationSidecarOfV1(outcome.file)!.nameRows;
    expect(
      rows.filter((row) => renamed.slice(row.start, row.end) === "h1").map((row) => row.role ?? ""),
    ).toEqual(["", "closing"]);
  });

  test.each([
    ["shorthand", "const { a } = obj;"],
    ["shorthand with a default", "const { a = 1 } = obj;"],
  ])("a %s pattern binder exported by a list is printed again when renamed", (_name, binder) => {
    const main = `const obj = { a: 1 };\n${binder}\nexport { a };\n`;
    const observed = fileOf(
      normalizeProjectModulesSync(sources(main), {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files,
    );
    const renamed = `const obj = { a: 1 };\n${binder.replace("{ a", "{ a: b")}\nexport { b };\n`;
    // The export token's row has no binder row beside it: the module is printed whole.
    expect(spliceOrReprint(observed, sources(renamed))).toMatchObject({
      kind: "reprint",
      reason: "guard:export-apart",
    });
  });

  test.each([
    [
      "the second",
      "type X = number;\nconst X: X = 1;\nexport { X };\n",
      "type X = number;\nconst Y: X = 1;\nexport { X, Y };\n",
    ],
    [
      "the first",
      "const X: X = 1;\ntype X = number;\nexport { X };\n",
      "const Y: X = 1;\ntype X = number;\nexport { X, Y };\n",
    ],
  ])(
    "renaming %s of two declarations one export token names leaves the token to the other",
    (_name, main, renamed) => {
      const observed = fileOf(
        normalizeProjectModulesSync(sources(main), {
          catalogRecords: FIXTURE_CATALOG_RECORDS,
          ...OPTIONS,
        }).files,
      );
      // The token has no export row: the declaration's statement is printed again, with the list.
      expect(spliceOrReprint(observed, sources(renamed))).toMatchObject({
        kind: "reprint",
        reason: "guard:export-apart",
      });
    },
  );

  test("a rename that moves an import binding in sorted order rewrites the import", () => {
    const card = "export const Tile = 1;\nexport const Card = 2;\n";
    const main = 'import { Tile, Card } from "./card";\n\nexport const pair = [Tile, Card];\n';
    const observed = fileOf(
      normalizeProjectModulesSync(sources(main, card), {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files,
    );
    const outcome = splice(
      observed,
      sources(main.replaceAll("Card", "Zed"), card.replace("Card", "Zed")),
    );
    expect(outcome.text).toBe(
      'import { Tile, Zed } from "./card";\n\nexport const pair = [Tile, Zed];\n',
    );
    expect(outcome.hunks.map((hunk) => main.slice(hunk.start, hunk.end))).toEqual([
      'import { Tile, Card } from "./card";\n',
      "Card",
    ]);
    // A comment beside a binding cannot follow it into a printed import: the module is printed whole.
    const commented =
      'import {\n  // the tile\n  Tile,\n  Card,\n} from "./card";\n\nexport const pair = [Tile, Card];\n';
    const withComment = fileOf(
      normalizeProjectModulesSync(sources(commented, card), {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...OPTIONS,
      }).files,
    );
    expect(
      spliceOrReprint(
        withComment,
        sources(commented.replaceAll("Card", "Zed"), card.replace("Card", "Zed")),
      ),
    ).toMatchObject({ kind: "reprint", reason: "guard:comment" });
  });
});
