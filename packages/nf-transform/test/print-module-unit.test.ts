/**
 * `printModuleUnit`: a unit printed from its top-level
 * statement equals the same unit inside the whole-module print, text and spans.
 */
import { describe, expect, test } from "vitest";
import {
  childAt,
  childCount,
  moduleCodeStatementsV1,
  moduleStatements,
  projectPathSet,
  type NormNode,
} from "@karst/nf-core";
import { ArrayLit, Block, Case, Default, Element, Fragment, Module } from "@karst/nf-core/nodes";

import { printModuleUnit, type PrintedOccurrenceSpan } from "../src/print";
import { printProject } from "../src/print-project";
import { normalizeProjectModulesSync, type ProjectSource } from "../src/project";
import { assemblyMarker, instanceMarker, instanceRecordFixture } from "./support/assembly-record";
import { FIXTURE_CATALOG_RECORDS } from "./support/catalog-records";

const INSTANCE = instanceMarker(instanceRecordFixture("i:unit"));

const SOURCES: ProjectSource = [
  {
    path: "app/util.ts",
    source: "export function helper(text: string): string {\n  return text;\n}\n",
  },
  {
    path: "app/card.tsx",
    source: `import { For } from "solid-js";
import { helper } from "./util";

const extra = [{ path: "/x", label: "X" }];

export const routes = [{ path: "/", label: "Home" }, { path: "/a", label: helper("A") }, ...extra, 3, [4, 5]];

export function Card({ title: t, items }: { title: string; items: string[] }) {
  const label = helper(t);
  if (label) {
    console.log(label);
  } else {
    console.log(items.map((item) => { const upper = item.toUpperCase(); return [upper, t]; }));
  }
  return (
    <div class="x">
      <h1>{t}</h1>
      <For each={items}>{(item) => <li>{item}</li>}</For>
      <button onClick={() => { console.log(t); }}>Go</button>
      plain text
      {label}
    </div>
  );
}

export default function App(props: { n: number }) {
  switch (props.n) {
    case 1:
      return <p>one</p>;
    default:
      return <><i />{props.n}</>;
  }
}
`,
  },
  {
    path: "app/server.ts",
    source: `"use server";

export async function save(id: string) {
  const row = { id };
  return row;
}
`,
  },
  {
    path: "app/instances.ts",
    source: `${INSTANCE}\nexport const v = [1, 2];\n/** @template-instance-member i:unit c:child 0 */\nexport const w = 0;\n`,
  },
  {
    path: "app/assembly.ts",
    source: `${assemblyMarker()}\nexport const part = 1;\nexport const other = [part];\n`,
  },
];

interface Printed {
  readonly root: NormNode;
  readonly text: string;
  readonly spans: readonly PrintedOccurrenceSpan[];
}

function printed(sources: ProjectSource = SOURCES) {
  const project = normalizeProjectModulesSync(sources, {
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    admitsVehicleSpecifier: () => true,
  });
  const knownPaths = projectPathSet(project.files);
  const files = new Map<string, Printed>();
  printProject(project, knownPaths, (file, text, spans) =>
    files.set(file.path, { root: file.nf, text, spans }),
  );
  return { files, knownPaths };
}

/** Every unit path of `root`, by the kind of the list that holds the unit. */
function unitPaths(root: NormNode): { readonly path: number[]; readonly list: string }[] {
  const out: { path: number[]; list: string }[] = [];
  const walk = (node: NormNode, path: number[]): void => {
    const slots: number[] = [];
    // A module's assembly record is not a unit: it prints above the module's statements.
    if (Module.is(node)) moduleCodeStatementsV1(node).forEach((_, index) => slots.push(index));
    else if (Block.is(node)) Block.statements(node).forEach((_, index) => slots.push(index));
    else if (ArrayLit.is(node)) ArrayLit.elements(node).forEach((_, index) => slots.push(index));
    else if (Element.is(node))
      Element.content(node).forEach((_, index) =>
        slots.push(Element.contentChildSlot(node, index)),
      );
    else if (Fragment.is(node))
      for (let index = 0; index < Fragment.contentChildCount(node); index += 1) slots.push(index);
    else if (Case.is(node))
      for (let index = 0; index < Case.statementCount(node); index += 1)
        slots.push(Case.statementSlot(node, index));
    else if (Default.is(node))
      for (let index = 0; index < Default.statementCount(node); index += 1)
        slots.push(Default.statementSlot(node, index));
    for (const slot of slots) out.push({ path: [...path, slot], list: node.kind });
    for (let index = 0; index < childCount(node); index += 1)
      walk(childAt(node, index), [...path, index]);
  };
  walk(root, []);
  return out;
}

const sitePath = (path: readonly number[]) => `root.${path.join(".")}`;

describe("printModuleUnit", () => {
  const { files, knownPaths } = printed();

  test("every unit equals its slice of the whole-module print, text and spans", () => {
    const lists = new Map<string, number>();
    for (const [modulePath, whole] of files) {
      for (const { path, list } of unitPaths(whole.root)) {
        const label = `${modulePath} ${sitePath(path)}`;
        const own = whole.spans.find((span) => span.occurrencePath === sitePath(path));
        expect(own, label).toBeDefined();
        // The unit's own node sits at the same place in both prints. A unit on its own lines
        // prints at its line's indent; an array element inside a line, and JSX text that
        // continues a line, print at none.
        const lineStart = whole.text.lastIndexOf("\n", own!.startOffset - 1) + 1;
        const linePad = /^[ \t]*/u.exec(whole.text.slice(lineStart))![0];
        const sliceOf = (pad: string) => {
          const unit = printModuleUnit(whole.root, path, pad, { modulePath, knownPaths });
          const start =
            own!.startOffset -
            unit.occurrenceSpans.find((span) => span.occurrencePath === sitePath(path))!
              .startOffset;
          return { unit, start, slice: whole.text.slice(start, start + unit.text.length) };
        };
        const ownLines = sliceOf(linePad);
        const { unit, start, slice } =
          ownLines.slice === ownLines.unit.text ? ownLines : sliceOf("");
        expect(unit.text, label).toBe(slice);
        const inside = whole.spans.filter(
          (span) =>
            span.occurrencePath === sitePath(path) ||
            span.occurrencePath.startsWith(`${sitePath(path)}.`),
        );
        expect(
          unit.occurrenceSpans.map((span) => ({
            ...span,
            startOffset: span.startOffset + start,
            endOffset: span.endOffset + start,
          })),
          label,
        ).toEqual(inside);
        if (
          ownLines.slice === ownLines.unit.text &&
          (start === 0 || whole.text[start - 1] === "\n")
        ) {
          lists.set(`${list} lines`, (lists.get(`${list} lines`) ?? 0) + 1);
        }
        lists.set(list, (lists.get(list) ?? 0) + 1);
      }
    }
    // The fixture reaches every list kind that holds units.
    // Array elements print inside their array's line; every other unit prints on its own lines.
    expect(
      Object.fromEntries([...lists].sort(([left], [right]) => (left < right ? -1 : 1))),
    ).toEqual({
      ArrayLit: 13,
      Block: 12,
      "Block lines": 12,
      Case: 1,
      "Case lines": 1,
      Default: 1,
      "Default lines": 1,
      Element: 10,
      "Element lines": 10,
      Fragment: 2,
      "Fragment lines": 2,
      Module: 12,
      "Module lines": 12,
    });
  });

  test("a nested unit prints in the state its ancestors set, at the indent asked for", () => {
    const whole = files.get("app/card.tsx")!;
    const specifiers = { modulePath: "app/card.tsx", knownPaths };
    const text = (needle: string, pad: string): string => {
      const found = unitPaths(whole.root)
        .filter(({ path }) => path.length > 1)
        .map(({ path }) => printModuleUnit(whole.root, path, pad, specifiers).text)
        .filter((unit) => unit.trimStart().startsWith(needle));
      expect(found, needle).toHaveLength(1);
      return found[0]!;
    };
    // The destructured prop `title` prints as its local `t`.
    expect(text("<h1>", "\t\t")).toBe("\t\t<h1>\n\t\t  {t}\n\t\t</h1>");
    expect(text("if (label)", "        ").split("\n")[0]).toBe("        if (label) {");
    expect(text('{ path: "/a"', "    ")).toBe('    { path: "/a", label: helper("A") }');
  });

  test("an exported server function prints without its own directive under the module directive", () => {
    const whole = files.get("app/server.ts")!;
    const unit = printModuleUnit(whole.root, [0], "", { modulePath: "app/server.ts", knownPaths });
    expect(unit.text).toBe(
      "export async function save(id: string) {\n  const row = { id: id };\n  return row;\n}",
    );
  });

  test("a path that names no unit, and a top-level indent, are caller faults", () => {
    const whole = files.get("app/server.ts")!;
    const specifiers = { modulePath: "app/server.ts", knownPaths };
    expect(() => printModuleUnit(whole.root, [0, 0], "", specifiers)).toThrow(
      "does not name a unit",
    );
    expect(() => printModuleUnit(whole.root, [9], "", specifiers)).toThrow(
      "no top-level statement",
    );
    expect(() => printModuleUnit(whole.root, [0], "  ", specifiers)).toThrow("indent");
    const held = files.get("app/assembly.ts")!;
    expect(moduleStatements(held.root).map((node) => node.kind)).toEqual([
      "VarDecl",
      "VarDecl",
      "Assembly",
    ]);
    expect(() =>
      printModuleUnit(held.root, [2], "", { modulePath: "app/assembly.ts", knownPaths }),
    ).toThrow("not a unit");
  });
});
