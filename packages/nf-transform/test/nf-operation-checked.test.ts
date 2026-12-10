/**
 * Fixed batches of the checked set (`CHECKED_OPERATIONS`): the removal-trust probes A-AQ of
 * 2026-11-10, a placement case and the design's §5 removal cases. Each is refused by the executor,
 * is `direct` (normalized again) where the executor cannot rule out a refusal, or is `checked` and
 * gets cold normalization's verdict from the gate (`checkKeptProjectNfV1`): kept with NF equal to
 * cold normalization of its written text where that admits, refused with the same code where it
 * refuses. The seeded counterpart is `nf-operation-roundtrip.test.ts`.
 */
import { describe, expect, test } from "vitest";
import { declarationLocalNames, moduleStatements, type NormNode } from "@karst/nf-core";

import {
  applyNfOperationsV1,
  nfOutcomeParityV1,
  nfOutcomeWrittenSourcesV1,
  type NfNodeHandleV1,
  type NfOperationV1,
  type NfOperationsInputV1,
} from "../src/nf-operations";
import { checkKeptProjectNfV1, normalizeProjectModulesSync, type NormFile } from "../src/project";
import { observeSourceParsing } from "../src/source-parse-observer";
import { FIXTURE_CATALOG_RECORDS } from "./support/catalog-records";
import { keptVerdict } from "./support/roundtrip-generator";

const OPTIONS = {
  catalogRecords: FIXTURE_CATALOG_RECORDS,
  admitsVehicleSpecifier: () => true,
  isDeferredCapabilityNamespace: (name: string): boolean => name === "process",
  authorImportableMembership: new Map([["karst/catalog", new Set(["AppNav"])]]),
};

type Files = Readonly<Record<string, string>>;
type TypeLookup = NonNullable<NfOperationsInputV1["typeOf"]>;
interface Locate {
  readonly decl: (path: string, name: string) => NfNodeHandleV1;
  readonly el: (path: string, tag: string) => NfNodeHandleV1;
  readonly node: (path: string, pick: (node: NormNode) => boolean) => NfNodeHandleV1;
}

/** Extraction asks prop types; normalization's checks do not read them. */
const UNKNOWN_TYPE: TypeLookup = () => ({ kind: "type", text: "unknown", imports: [] });

/**
 * The executor's refusal code; for a `checked` outcome, `kept` or the gate's refusal code. With
 * `executor`, an outcome the executor does not refuse is its verification instead.
 */
function verdictOf(
  files: Files,
  operations: (at: Locate) => readonly NfOperationV1[],
  { typeOf = UNKNOWN_TYPE, executor = false }: { typeOf?: TypeLookup; executor?: boolean } = {},
): string {
  const sources = Object.entries(files).map(([path, source]) => ({ path, source }));
  const project = normalizeProjectModulesSync(sources, OPTIONS);
  const rootOf = (path: string) => project.files.find((file) => file.path === path)!.nf;
  const node: Locate["node"] = (path, pick) => {
    const found: { id: string; occurrence: number[] }[] = [];
    const visit = (at: NormNode, occurrence: number[]): void => {
      if (pick(at)) found.push({ id: at.id, occurrence });
      at.children.forEach((child, index) => visit(child, [...occurrence, index]));
    };
    visit(rootOf(path), []);
    if (found.length !== 1) throw new Error(`${path}: ${found.length} nodes match`);
    return { kind: "node", path, ...found[0]! };
  };
  const at: Locate = {
    node,
    el: (path, tag) => node(path, (n) => n.kind === "Element" && n.atoms[0] === tag),
    decl: (path, name) => {
      const statement = moduleStatements(rootOf(path)).find((candidate) => {
        if (candidate.kind === "TypeAliasDecl" || candidate.kind === "InterfaceDecl")
          return candidate.atoms[0] === name;
        try {
          return declarationLocalNames(candidate as never).includes(name);
        } catch {
          return false;
        }
      });
      return node(path, (n) => n === statement);
    },
  };
  const outcome = applyNfOperationsV1({
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    files: project.files,
    operations: operations(at),
    typeOf,
  });
  if (outcome.kind === "refused") return outcome.diagnostic.code;
  if (executor) return `not refused by the executor: ${outcome.verification}`;
  if (outcome.verification === "direct") return "direct";
  if (outcome.verification === "none") return "unchanged";
  expect(outcome.verification).toBe("checked");
  const written = nfOutcomeWrittenSourcesV1(outcome, sources);
  const cold = nfOutcomeParityV1(outcome, written, OPTIONS);
  const gate = keptVerdict(outcome, written, OPTIONS)!;
  if (gate.kind === "kept") {
    // Kept while cold normalization refuses is a false admit; kept NF equals cold NF.
    expect(cold.kind === "mismatch" ? `${cold.path} ${cold.field}` : cold.kind).toBe("equal");
    return "kept";
  }
  expect(cold.kind === "cold-refused" ? cold.code : cold.kind).toBe(gate.code);
  return gate.code;
}

const WIDGET = "export function Widget() {\n  return <section>w</section>;\n}\n";
const CARD =
  "export function Card(props: { title: string }) {\n  return <h1>{props.title}</h1>;\n}\n";
const MAIN =
  'import { Card } from "./card";\nimport { Widget } from "./widget";\n\n' +
  "export default function App() {\n  return (\n    <main>\n" +
  '      <Card title="a" />\n      <Widget />\n    </main>\n  );\n}\n';
const ROUTES =
  'import { createRouter } from "@solidjs/router";\n' +
  "function Home() {\n  return <p>home</p>;\n}\n" +
  "function About() {\n  return <p>about</p>;\n}\n" +
  'export const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/about", component: About }] });\n';
const CONTROL =
  'import { For, Show } from "solid-js";\n' +
  "export function App(props: { on: boolean; items: string[] }) {\n" +
  "  return <div><Show when={props.on} fallback={<i>no</i>}><b>x</b></Show>" +
  "<For each={props.items}>{(item) => <u>{item}</u>}</For></div>;\n}\n";
const HELPER =
  'import { find } from "karst/db";\n' +
  'export async function readItems() {\n  return find({ collection: "items" });\n}\n';
const OPERATIONS =
  'import { readItems } from "./helper";\n' +
  'export async function listItems() {\n  "use server";\n  return readItems();\n}\n' +
  "export const keep = 1;\n";
const PAGES = { "app/card.tsx": CARD, "app/widget.tsx": WIDGET, "app/main.tsx": MAIN };

interface Case {
  readonly name: string;
  readonly files: Files;
  readonly operations: (at: Locate) => readonly NfOperationV1[];
  readonly expected: string;
  /**
   * For an executor refusal of a check normalization also makes: the text the batch would have
   * written, which cold normalization refuses with the same code.
   */
  readonly written?: Files;
  /** The host's type lookup for extraction; `unknown` for every prop when absent. */
  readonly typeOf?: TypeLookup;
  /** The executor itself refuses with `expected`, not the gate. */
  readonly executor?: true;
}

/** Cold normalization's refusal code for `files`, or `admitted`. */
function coldCode(files: Files, options: typeof OPTIONS = OPTIONS): string {
  try {
    normalizeProjectModulesSync(
      Object.entries(files).map(([path, source]) => ({ path, source })),
      options,
    );
    return "admitted";
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code;
    if (typeof code !== "string") throw error;
    return code;
  }
}

/** `depth` nested `<tag>` elements around `inner`. */
const nested = (tag: string, depth: number, inner: string): string =>
  `${`<${tag}>`.repeat(depth)}${inner}${`</${tag}>`.repeat(depth)}`;

const CASES: Case[] = [
  {
    name: "A an instance removal: mount, member and emptied module",
    files: PAGES,
    operations: (at) => [
      { kind: "jsx.remove", target: at.el("app/main.tsx", "Widget") },
      {
        kind: "declaration.remove",
        target: at.decl("app/widget.tsx", "Widget"),
        comments: "remove",
      },
      { kind: "module.remove", path: "app/widget.tsx" },
    ],
    expected: "kept",
  },
  {
    name: "B a same-module read of the removed value",
    files: { "app/m.tsx": "const base = 1;\nexport function use() {\n  return base;\n}\n" },
    operations: (at) => [{ kind: "declaration.remove", target: at.decl("app/m.tsx", "base") }],
    expected: "KST_REMOVED_MEMBER_STILL_REFERENCED",
  },
  {
    name: "C a same-module type reference",
    files: {
      "app/m.ts":
        "type Item = { id: string };\nexport function id(item: Item): string {\n  return item.id;\n}\n",
    },
    operations: (at) => [{ kind: "declaration.remove", target: at.decl("app/m.ts", "Item") }],
    expected: "KST_REMOVED_MEMBER_STILL_REFERENCED",
  },
  {
    name: "D a typeof query",
    files: { "app/m.ts": "const conf = { a: 1 };\nexport type Conf = typeof conf;\n" },
    operations: (at) => [{ kind: "declaration.remove", target: at.decl("app/m.ts", "conf") }],
    expected: "KST_REMOVED_MEMBER_STILL_REFERENCED",
  },
  {
    name: "E an inner declaration shadowing a module one",
    files: {
      "app/m.tsx":
        'const label = "outer";\nexport function App() {\n  const label = "inner";\n  return <p>{label}</p>;\n}\n',
    },
    operations: (at) => [
      {
        kind: "declaration.remove",
        target: at.node(
          "app/m.tsx",
          (n) =>
            n.kind === "VarDecl" &&
            n.children.some((child) => child.kind === "StrLit" && child.atoms[0] === "inner"),
        ),
      },
    ],
    expected: "KST_REMOVED_MEMBER_STILL_REFERENCED",
  },
  {
    name: "F an export another module imports",
    files: PAGES,
    operations: (at) => [
      { kind: "declaration.remove", target: at.decl("app/widget.tsx", "Widget") },
    ],
    expected: "KST_REMOVED_MEMBER_STILL_REFERENCED",
  },
  {
    name: "G the only declaration",
    files: {
      "app/h.ts": 'import { helper } from "./u";\nexport const x = helper(1);\n',
      "app/u.ts": "export function helper(n: number) {\n  return n;\n}\n",
    },
    operations: (at) => [{ kind: "declaration.remove", target: at.decl("app/h.ts", "x") }],
    expected: "kept",
  },
  {
    name: "H a fragment left with one child",
    files: {
      "app/m.tsx":
        "export function App() {\n  return (\n    <>\n      <p>a</p>\n      <b>b</b>\n    </>\n  );\n}\n",
    },
    operations: (at) => [{ kind: "jsx.remove", target: at.el("app/m.tsx", "b") }],
    expected: "kept",
  },
  {
    name: "H2 an element left empty",
    files: { "app/m.tsx": "export function App() {\n  return <div><span>x</span></div>;\n}\n" },
    operations: (at) => [{ kind: "jsx.remove", target: at.el("app/m.tsx", "span") }],
    expected: "kept",
  },
  {
    name: "I an element between text runs",
    files: { "app/m.tsx": "export function App() {\n  return <p>a <b>x</b> c</p>;\n}\n" },
    operations: (at) => [{ kind: "jsx.remove", target: at.el("app/m.tsx", "b") }],
    expected: "KST_SOURCE_OPERATION_INAPPLICABLE",
  },
  {
    name: "J an attribute",
    files: { "app/m.tsx": 'export function App() {\n  return <p class="x" id="y">a</p>;\n}\n' },
    operations: (at) => [
      { kind: "jsx.property.remove", target: at.el("app/m.tsx", "p"), name: "class" },
    ],
    expected: "kept",
  },
  {
    name: "K a commented declaration with its comments",
    files: {
      "app/m.ts":
        "// about a\nexport const a = 1; // trailing a\n\n/** about b */\nexport const b = 2;\n" +
        "// about c\nexport const c = 3;\n",
    },
    operations: (at) => [
      { kind: "declaration.remove", target: at.decl("app/m.ts", "b"), comments: "remove" },
    ],
    expected: "kept",
  },
  {
    name: "L a server function whose helper client code still reads",
    files: {
      "app/ops.tsx":
        'function secret() {\n  return "s";\n}\n' +
        'export async function read() {\n  "use server";\n  return secret();\n}\n' +
        "export function App() {\n  return <p>{secret()}</p>;\n}\n",
    },
    operations: (at) => [{ kind: "declaration.remove", target: at.decl("app/ops.tsx", "read") }],
    expected: "kept",
  },
  {
    name: "M the last function of a server module",
    files: { "app/actions.ts": '"use server";\n\nexport async function act() {\n  return 1;\n}\n' },
    operations: (at) => [{ kind: "declaration.remove", target: at.decl("app/actions.ts", "act") }],
    expected: "kept",
  },
  {
    name: "N the only writer of a module let",
    files: {
      "app/m.ts":
        "let count = 0;\nexport function bump() {\n  count += 1;\n}\n" +
        "export function read() {\n  return count;\n}\n",
    },
    operations: (at) => [{ kind: "declaration.remove", target: at.decl("app/m.ts", "bump") }],
    expected: "kept",
  },
  {
    name: "O the last value use of an import a type still names",
    files: {
      "app/card.tsx": CARD,
      "app/m.tsx":
        'import { Card } from "./card";\nexport type P = Parameters<typeof Card>[0];\n' +
        'export function App() {\n  return <div><Card title="a" /><i>x</i></div>;\n}\n',
    },
    operations: (at) => [{ kind: "jsx.remove", target: at.el("app/m.tsx", "Card") }],
    expected: "kept",
  },
  {
    name: "P a route component its row still names",
    files: { "app/m.tsx": ROUTES },
    operations: (at) => [{ kind: "declaration.remove", target: at.decl("app/m.tsx", "About") }],
    expected: "KST_REMOVED_MEMBER_STILL_REFERENCED",
  },
  {
    name: "Q the last component of a module",
    files: {
      "app/badge.tsx":
        "export const label = process.env.LABEL;\nexport function Badge() {\n  return <b>x</b>;\n}\n",
    },
    operations: (at) => [{ kind: "declaration.remove", target: at.decl("app/badge.tsx", "Badge") }],
    expected: "kept",
  },
  {
    name: "R an element after a JSX comment",
    files: {
      "app/m.tsx":
        "export function App() {\n  return (\n    <div>\n      {/* note */}\n" +
        "      <span>x</span>\n      <i>y</i>\n    </div>\n  );\n}\n",
    },
    operations: (at) => [{ kind: "jsx.remove", target: at.el("app/m.tsx", "span") }],
    expected: "kept",
  },
  {
    name: "S a component a surviving tag names",
    files: {
      "app/m.tsx":
        "function Pill() {\n  return <i>p</i>;\n}\n" +
        "export function App() {\n  return <div><Pill /></div>;\n}\n",
    },
    operations: (at) => [{ kind: "declaration.remove", target: at.decl("app/m.tsx", "Pill") }],
    expected: "KST_REMOVED_MEMBER_STILL_REFERENCED",
  },
  {
    name: "T an export a dynamic import member-reads",
    files: {
      "app/u.ts": "export function helper() {\n  return 1;\n}\nexport const keep = 2;\n",
      "app/v.ts":
        'export async function load() {\n  const m = await import("./u");\n  return m.helper();\n}\n',
    },
    operations: (at) => [{ kind: "declaration.remove", target: at.decl("app/u.ts", "helper") }],
    expected: "kept",
  },
  {
    name: "AB a namespace import member",
    files: {
      "app/m.tsx":
        'import * as icons from "lucide-solid";\n' +
        "export function App() {\n  return <div><icons.Plus /><span><icons.Minus /></span></div>;\n}\n",
    },
    operations: (at) => [{ kind: "jsx.remove", target: at.el("app/m.tsx", "span") }],
    expected: "kept",
  },
  {
    name: "AE a Show left without children",
    files: {
      "app/m.tsx":
        'import { Show } from "solid-js";\nexport function App(props: { on: boolean }) {\n' +
        "  return <div><Show when={props.on}><p>x</p></Show></div>;\n}\n",
    },
    operations: (at) => [{ kind: "jsx.remove", target: at.el("app/m.tsx", "p") }],
    expected: "kept",
  },
  ...(
    [
      ["For", "each"],
      ["Show", "when"],
      ["Show", "fallback"],
    ] as const
  ).map(([tag, name]): Case => ({
    name: `AG a ${tag} ${name}`,
    files: { "app/m.tsx": CONTROL },
    operations: (at) => [{ kind: "jsx.property.remove", target: at.el("app/m.tsx", tag), name }],
    expected: "kept",
  })),
  {
    name: "AK a route and its component",
    files: { "app/m.tsx": ROUTES },
    operations: (at) => [
      { kind: "route.remove", component: { kind: "component", path: "app/m.tsx", name: "About" } },
      { kind: "declaration.remove", target: at.decl("app/m.tsx", "About") },
    ],
    expected: "kept",
  },
  {
    name: "AL an area tag",
    files: { "app/m.tsx": "/** @area crm */\nexport function A() {\n  return <p>a</p>;\n}\n" },
    operations: (at) => [
      { kind: "jsdoc.tag.remove", target: at.decl("app/m.tsx", "A"), tag: "area" },
    ],
    expected: "kept",
  },
  {
    name: "AM a fragment left empty",
    files: {
      "app/m.tsx":
        "export function App() {\n  return (\n    <>\n      <p>a</p>\n    </>\n  );\n}\n",
    },
    operations: (at) => [{ kind: "jsx.remove", target: at.el("app/m.tsx", "p") }],
    expected: "kept",
  },
  {
    name: "AN a directive a use: attribute names",
    files: {
      "app/m.tsx":
        "function tooltip(el: HTMLElement) {\n  void el;\n}\n" +
        "export function App() {\n  return <div use:tooltip>x</div>;\n}\n",
    },
    operations: (at) => [{ kind: "declaration.remove", target: at.decl("app/m.tsx", "tooltip") }],
    expected: "KST_REMOVED_MEMBER_STILL_REFERENCED",
  },
  {
    name: "AP an element before an inline server function",
    files: {
      "app/m.tsx":
        "export function App() {\n  return (\n    <div>\n      <span>first</span>\n" +
        '      <button onClick={() => (async () => {\n        "use server";\n        return 1;\n' +
        "      })()}>go</button>\n    </div>\n  );\n}\n",
    },
    operations: (at) => [{ kind: "jsx.remove", target: at.el("app/m.tsx", "span") }],
    expected: "kept",
  },
  {
    name: "AQ a declaration and an element around an inline server function",
    files: {
      "app/m.tsx":
        'import { query } from "@solidjs/router";\nfunction Extra() {\n  return <p>x</p>;\n}\n' +
        'export const load = query(async () => {\n  "use server";\n  return 1;\n}, "load");\n' +
        "export function App() {\n  return <div><i>a</i><b>b</b></div>;\n}\n",
    },
    operations: (at) => [
      { kind: "declaration.remove", target: at.decl("app/m.tsx", "Extra") },
      { kind: "jsx.remove", target: at.el("app/m.tsx", "i") },
    ],
    expected: "kept",
  },
  {
    name: "the declaration before a string statement",
    files: { "app/m.ts": 'export const a = 1;\n"hello";\nexport const b = 2;\n' },
    operations: (at) => [{ kind: "declaration.remove", target: at.decl("app/m.ts", "a") }],
    expected: "kept",
  },
  {
    // N: the JSX comment left as the spread element's only content renders nothing, so cold
    // normalization refuses it (KST_JSX_TEXT_NOT_PRINTABLE `spread-content`), and so does the executor's finish.
    name: "the only element child under a spread",
    files: {
      "app/m.tsx":
        "export function App(props: { rest: Record<string, string> }) {\n" +
        "  return (\n    <div {...props.rest}>\n      {/* note */}\n      <b>x</b>\n    </div>\n  );\n}\n",
    },
    operations: (at) => [{ kind: "jsx.remove", target: at.el("app/m.tsx", "b") }],
    expected: "KST_JSX_TEXT_NOT_PRINTABLE",
    written: {
      "app/m.tsx":
        "export function App(props: { rest: Record<string, string> }) {\n" +
        "  return (\n    <div {...props.rest}>\n      {/* note */}\n    </div>\n  );\n}\n",
    },
  },
  {
    // Without a comment the splice still keeps the tags and the line break between them, which
    // cold normalization refuses; a whole print self-closes the element, which it admits. The batch
    // is `direct`, so cold normalization of the written text decides.
    name: "the only element child under a spread, no comment",
    files: {
      "app/m.tsx":
        "export function App(props: { rest: Record<string, string> }) {\n" +
        "  return (\n    <div {...props.rest}>\n      <b>x</b>\n    </div>\n  );\n}\n",
    },
    operations: (at) => [{ kind: "jsx.remove", target: at.el("app/m.tsx", "b") }],
    expected: "direct",
  },
  {
    // N: removing the statement before a `"use strict"` string makes it the prologue of a
    // component whose parameter is destructured, which cold normalization refuses (KST_UNSUPPORTED_SOURCE_FORM).
    name: "a statement before a string that becomes a strict prologue",
    files: {
      "app/m.tsx":
        "export function C({ a }: { a: string }) {\n  const x = 1;\n" +
        '  "use strict";\n  return <b>{a}</b>;\n}\n',
    },
    operations: (at) => [
      {
        kind: "declaration.remove",
        target: at.node("app/m.tsx", (n) => n.kind === "VarDecl"),
      },
    ],
    expected: "KST_UNSUPPORTED_SOURCE_FORM",
    written: {
      "app/m.tsx":
        'export function C({ a }: { a: string }) {\n  "use strict";\n  return <b>{a}</b>;\n}\n',
    },
  },
  {
    // KST_SERVER_FUNCTION_INVALID placement: the helper's `karst/db` read loses the server function that owned it.
    name: "a server function that was a karst/db helper's only owner",
    files: { "src/helper.ts": HELPER, "src/operations.ts": OPERATIONS },
    operations: (at) => [
      { kind: "declaration.remove", target: at.decl("src/operations.ts", "listItems") },
    ],
    expected: "KST_SERVER_FUNCTION_INVALID",
  },
  {
    // N: moving the only element child out from under a spread leaves a comment as its only
    // content (KST_JSX_TEXT_NOT_PRINTABLE `spread-content`).
    name: "jsx.move of the only element child out from under a spread",
    files: {
      "app/m.tsx":
        "export function App(props: { rest: Record<string, string> }) {\n" +
        "  return (\n    <main>\n      <div {...props.rest}>\n        {/* note */}\n" +
        "        <b>x</b>\n      </div>\n      <section>s</section>\n    </main>\n  );\n}\n",
    },
    operations: (at) => [
      {
        kind: "jsx.move",
        target: at.el("app/m.tsx", "b"),
        parent: at.el("app/m.tsx", "section"),
        placement: { kind: "last" },
      },
    ],
    expected: "KST_JSX_TEXT_NOT_PRINTABLE",
    written: {
      "app/m.tsx":
        "export function App(props: { rest: Record<string, string> }) {\n" +
        "  return (\n    <main>\n      <div {...props.rest}>\n        {/* note */}\n" +
        "      </div>\n      <section>s<b>x</b></section>\n    </main>\n  );\n}\n",
    },
  },
  {
    // S: a 760-deep element moved to the bottom of another 760-deep one nests past MAX_NF_DEPTH
    // (1,500), which cold normalization refuses (KST_SOURCE_NESTING_DEPTH_EXCEEDED).
    name: "jsx.move past the depth bound",
    files: {
      "app/m.tsx":
        "export function App() {\n  return (\n    <main>\n" +
        `      <article>${nested("p", 759, "<i>a</i>")}</article>\n      ${nested("q", 760, "<u>b</u>")}\n` +
        "    </main>\n  );\n}\n",
    },
    operations: (at) => [
      {
        kind: "jsx.move",
        target: at.el("app/m.tsx", "article"),
        parent: at.el("app/m.tsx", "u"),
        placement: { kind: "last" },
      },
    ],
    expected: "KST_SOURCE_NESTING_DEPTH_EXCEEDED",
    written: {
      "app/m.tsx":
        "export function App() {\n  return (\n    <main>\n" +
        `      ${nested("q", 760, `<u>b<article>${nested("p", 759, "<i>a</i>")}</article></u>`)}\n` +
        "    </main>\n  );\n}\n",
    },
  },
  {
    // S: past half the bound the batch is `direct`; normalization of its text decides.
    name: "jsx.move past half the depth bound",
    files: {
      "app/m.tsx":
        "export function App() {\n  return (\n    <main>\n" +
        `      <article>${nested("p", 399, "<i>a</i>")}</article>\n      ${nested("q", 400, "<u>b</u>")}\n` +
        "    </main>\n  );\n}\n",
    },
    operations: (at) => [
      {
        kind: "jsx.move",
        target: at.el("app/m.tsx", "article"),
        parent: at.el("app/m.tsx", "u"),
        placement: { kind: "last" },
      },
    ],
    expected: "direct",
  },
];

// Group 2: refactors and import edits.
const UTIL = "export function scale(n: number, factor: number): number {\n  return n;\n}\n";
const USES =
  'import { scale } from "./util";\nimport { Card } from "./card";\n' +
  "export function App() {\n  return <Card title={String(scale(1, 2))} />;\n}\n";
CASES.push(
  {
    name: "rename of a component two modules use",
    files: { "app/card.tsx": CARD, "app/use.tsx": USES, "app/util.ts": UTIL },
    operations: (at) => [{ kind: "rename", target: at.decl("app/card.tsx", "Card"), name: "Tile" }],
    expected: "kept",
  },
  {
    // R: the new name is bound where a use is.
    name: "rename onto a name a use's module binds",
    files: { "app/card.tsx": CARD, "app/use.tsx": USES, "app/util.ts": UTIL },
    operations: (at) => [
      { kind: "rename", target: at.decl("app/card.tsx", "Card"), name: "scale" },
    ],
    expected: "KST_EDIT_OPERATION_REFUSED",
  },
  {
    name: "parameter.remove of an unread parameter at every call",
    files: { "app/card.tsx": CARD, "app/use.tsx": USES, "app/util.ts": UTIL },
    operations: (at) => [
      { kind: "parameter.remove", target: at.decl("app/util.ts", "scale"), name: "factor" },
    ],
    expected: "kept",
  },
  {
    name: "module.import.ensure of a project export",
    files: { "app/card.tsx": CARD, "app/use.tsx": USES, "app/util.ts": UTIL },
    operations: () => [
      {
        kind: "module.import.ensure",
        module: { kind: "module", path: "app/card.tsx" },
        binding: {
          kind: "project",
          declaration: { kind: "declaration", scope: "module", path: "app/util.ts", name: "scale" },
        },
      },
    ],
    expected: "kept",
  },
  {
    // V: KST_NODE_BUILTIN_IMPORT refuses an authored Node builtin value import unless the project enables it.
    // Nothing reads this binding, so it is a type binding, admitted as `import type` is; the
    // test below shows cold normalization refusing the value read.
    name: "module.import.ensure of node:fs into a client module, unread",
    files: { "app/card.tsx": CARD },
    operations: () => [
      {
        kind: "module.import.ensure",
        module: { kind: "module", path: "app/card.tsx" },
        binding: { kind: "package", packageName: "node:fs", exportName: "readFileSync" },
      },
    ],
    expected: "kept",
  },
);

// Group 3: created modules, routes, area tags and records.
const ROUTED = { "app/routes.tsx": ROUTES, "app/card.tsx": CARD };
const about = { kind: "component", path: "app/routes.tsx", name: "About" } as const;
CASES.push(
  {
    name: "module.create holding an area record",
    files: { "app/card.tsx": CARD },
    operations: () => [
      { kind: "module.create", path: "app/areas.ts", as: "areas" },
      {
        kind: "area.record.set",
        module: { kind: "module", path: "app/areas.ts" },
        record: { slug: "crm", name: "CRM" },
      },
    ],
    expected: "kept",
  },
  {
    // A path that differs from another module's only by extension: the executor refuses it before
    // V's twin rule would.
    name: "module.create of a twin path",
    files: { "app/card.tsx": CARD },
    operations: () => [
      { kind: "module.create", path: "app/card.ts", as: "twin" },
      {
        kind: "area.record.set",
        module: { kind: "module", path: "app/card.ts" },
        record: { slug: "crm" },
      },
    ],
    expected: "KST_EDIT_OPERATION_REFUSED",
  },
  {
    name: "route.create of a component the table does not name",
    files: ROUTED,
    operations: () => [
      {
        kind: "route.create",
        path: "/card",
        component: { kind: "component", path: "app/card.tsx", name: "Card" },
      },
    ],
    expected: "kept",
  },
  {
    name: "route.record of a routed component",
    files: ROUTED,
    operations: () => [{ kind: "route.record", component: about, record: "clients" }],
    expected: "kept",
  },
  {
    name: "route.layout of a component that renders its children",
    files: {
      ...ROUTED,
      "app/shell.tsx":
        "export function Shell(props: { children?: unknown }) {\n  return <main>{props.children}</main>;\n}\n",
    },
    operations: () => [
      {
        kind: "route.layout",
        component: { kind: "component", path: "app/shell.tsx", name: "Shell" },
      },
    ],
    expected: "kept",
  },
  {
    name: "route.link of a routed page into the navigation",
    files: {
      "app/routes.tsx":
        'import { createRouter } from "@solidjs/router";\n' +
        'import { AppNav } from "karst/catalog";\n' +
        "function Shell(props: { children?: unknown }) {\n" +
        '  return (\n    <div>\n      <AppNav title="App" items={[{ label: "Home", href: "/" }, { label: "About", href: "/about" }]} currentPath={() => "/"} />\n      <main>{props.children}</main>\n    </div>\n  );\n}\n' +
        "function Home() {\n  return <p>home</p>;\n}\n" +
        "function About() {\n  return <p>about</p>;\n}\n" +
        "function Team() {\n  return <p>team</p>;\n}\n" +
        'export const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/", component: Home }, { path: "/about", component: About }, { path: "/team", component: Team }] }] });\n',
    },
    operations: () => [
      {
        kind: "route.link",
        component: { kind: "component", path: "app/routes.tsx", name: "Team" },
        label: "Team",
      },
    ],
    expected: "kept",
  },
  {
    name: "jsdoc.tag.set and area.record.set",
    files: { "app/card.tsx": CARD },
    operations: (at) => [
      { kind: "jsdoc.tag.set", target: at.decl("app/card.tsx", "Card"), tag: "area", value: "crm" },
      {
        kind: "area.record.set",
        module: { kind: "module", path: "app/card.tsx" },
        record: { slug: "crm", description: "A */ described area" },
      },
    ],
    expected: "kept",
  },
);

// Group 4: extraction. The host composes the new component from the element, its captures and
// the type lookup's answers.
const COUNTER =
  'import { createSignal } from "solid-js";\n' +
  "export function App() {\n  const [count, setCount] = createSignal(0);\n" +
  "  return (\n    <div>\n      <p onClick={() => setCount(count() + 1)}>{count()}</p>\n" +
  "    </div>\n  );\n}\n";
CASES.push(
  {
    name: "component.extract of an element that reads a signal, to a new module",
    files: { "app/main.tsx": COUNTER },
    operations: (at) => [
      {
        kind: "component.extract",
        target: at.el("app/main.tsx", "p"),
        name: "Counter",
        destination: { kind: "new-module", path: "app/counter.tsx" },
      },
    ],
    expected: "kept",
  },
  {
    name: "component.extract into its own module",
    files: { "app/main.tsx": COUNTER },
    operations: (at) => [
      {
        kind: "component.extract",
        target: at.el("app/main.tsx", "p"),
        name: "Counter",
        destination: {
          kind: "existing-module",
          module: { kind: "module", path: "app/main.tsx" },
          placement: { kind: "start" },
        },
      },
    ],
    expected: "kept",
  },
  {
    // A prop type the request writes is caller text: the batch is `direct`.
    name: "component.extract with a written prop type",
    files: { "app/main.tsx": COUNTER },
    operations: (at) => [
      {
        kind: "component.extract",
        target: at.el("app/main.tsx", "p"),
        name: "Counter",
        destination: { kind: "new-module", path: "app/counter.tsx" },
        types: { count: "() => number" },
      },
    ],
    expected: "direct",
  },
);

// Review fixes. Binder names (KST_RESERVED_BINDING_NAME): a value binder or import local that normalization's
// binder rule refuses (`bindingNameRefusalV1`), checked by the gate over every changed module.
const BASE = "export const base = 1;\nexport function read() {\n  return base;\n}\n";
CASES.push(
  {
    name: "rename of a component to a platform control name",
    files: PAGES,
    operations: (at) => [{ kind: "rename", target: at.decl("app/card.tsx", "Card"), name: "Show" }],
    expected: "KST_RESERVED_BINDING_NAME",
  },
  {
    name: "rename of a parameter to a platform control name",
    files: { "app/card.tsx": CARD, "app/use.tsx": USES, "app/util.ts": UTIL },
    operations: (at) => [
      {
        kind: "rename",
        target: at.decl("app/util.ts", "scale"),
        parameter: "factor",
        name: "For",
      },
    ],
    expected: "KST_RESERVED_BINDING_NAME",
  },
  {
    name: "rename of a module const to a platform control name",
    files: { "app/m.ts": BASE },
    operations: (at) => [{ kind: "rename", target: at.decl("app/m.ts", "base"), name: "Show" }],
    expected: "KST_RESERVED_BINDING_NAME",
  },
  {
    name: "module.import.ensure with a platform control localName from another package",
    files: { "app/card.tsx": CARD },
    operations: () => [
      {
        kind: "module.import.ensure",
        module: { kind: "module", path: "app/card.tsx" },
        binding: {
          kind: "package",
          packageName: "@solidjs/router",
          exportName: "query",
          localName: "Show",
        },
      },
    ],
    expected: "KST_RESERVED_BINDING_NAME",
  },
  {
    name: "module.import.ensure of a project component with a platform control localName",
    files: { "app/card.tsx": CARD, "app/m.ts": BASE },
    operations: () => [
      {
        kind: "module.import.ensure",
        module: { kind: "module", path: "app/m.ts" },
        binding: {
          kind: "project",
          declaration: { kind: "component", path: "app/card.tsx", name: "Card" },
          localName: "Switch",
        },
      },
    ],
    expected: "KST_RESERVED_BINDING_NAME",
  },
  {
    // Solid's own control keeps its name.
    name: "module.import.ensure of Show from solid-js",
    files: { "app/card.tsx": CARD },
    operations: () => [
      {
        kind: "module.import.ensure",
        module: { kind: "module", path: "app/card.tsx" },
        binding: { kind: "package", packageName: "solid-js", exportName: "Show" },
      },
    ],
    expected: "kept",
  },
);

// A prop renamed onto `on[A-Z]` makes each use's value an event handler: a literal or JSX value
// refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD in the executor, as normalization refuses the written use.
const TAKES =
  "export function Card(props: { cb: unknown }) {\n  return <h1>{String(props.cb)}</h1>;\n}\n";
const passing = (value: string, prop = "cb"): string =>
  'import { Card } from "./card";\n' +
  `export function App() {\n  return <Card ${prop}=${value} />;\n}\n`;
const handlerRename = (value: string): Case => ({
  name: `rename of a prop to onTap where a use passes ${value}`,
  files: { "app/card.tsx": TAKES, "app/use.tsx": passing(value) },
  operations: (at) => [
    { kind: "rename", target: at.decl("app/card.tsx", "Card"), prop: "cb", name: "onTap" },
  ],
  expected: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
  written: {
    "app/card.tsx": TAKES.replaceAll("cb", "onTap"),
    "app/use.tsx": passing(value, "onTap"),
  },
  executor: true,
});
CASES.push(handlerRename("{1}"), handlerRename('"a"'), handlerRename("{<b />}"), {
  name: "rename of a prop to onTap where a use passes a function",
  files: { "app/card.tsx": TAKES, "app/use.tsx": passing("{() => 1}") },
  operations: (at) => [
    { kind: "rename", target: at.decl("app/card.tsx", "Card"), prop: "cb", name: "onTap" },
  ],
  expected: "kept",
});

// A package import without localName binds the export's own name, which must pass
// normalization's import-alias rule: the executor refuses KST_RESERVED_BINDING_NAME before writing it. Cold
// normalization of the text it would write refuses `class` and `default` as a parse error.
const UNALIASED = [
  { packageName: "pkg", exportName: "__t_x", cold: "KST_RESERVED_BINDING_NAME" },
  { packageName: "pkg", exportName: "await", cold: "KST_RESERVED_BINDING_NAME" },
  { packageName: "@solidjs/router", exportName: "Show", cold: "KST_RESERVED_BINDING_NAME" },
  { packageName: "pkg", exportName: "class", cold: "KST_PARSE_ERROR" },
  { packageName: "pkg", exportName: "default", cold: "KST_PARSE_ERROR" },
];

// Extraction with a type answer other than `unknown`: the lookup's text is not proven against
// normalization of the written text, so the batch is `direct`.
CASES.push({
  name: "component.extract with a typed prop",
  files: { "app/main.tsx": COUNTER },
  operations: (at) => [
    {
      kind: "component.extract",
      target: at.el("app/main.tsx", "p"),
      name: "Counter",
      destination: { kind: "new-module", path: "app/counter.tsx" },
    },
  ],
  typeOf: () => ({ kind: "type", text: "() => number", imports: [] }),
  expected: "direct",
});

// Caller content checked whole at its one position: a text child (`jsxTextRefusal`) and collection
// field entries (the decoder's descriptor rules, then canonical form).
const HEADING =
  "export function App() {\n  return (\n    <main>\n      <h1>Old</h1>\n      <p></p>\n" +
  "      <style>b</style>\n    </main>\n  );\n}\n";
const PEOPLE =
  'import { collection } from "karst/db";\n\n' +
  'export const People = collection("people", { name: { type: "text" } });\n';
const ORGS =
  'import { collection } from "karst/db";\n\n' +
  'export const Orgs = collection("orgs", { label: { type: "text" } });\n';
const COLLECTIONS = { "app/people.ts": PEOPLE, "app/orgs.ts": ORGS };
const addFields = (
  fields: Extract<NfOperationV1, { kind: "collection.field.add" }>["fields"],
): NfOperationV1 => ({
  kind: "collection.field.add",
  module: { kind: "module", path: "app/people.ts" },
  collection: "people",
  fields,
});
const setText = (target: NfNodeHandleV1, text: string): NfOperationV1 => ({
  kind: "jsx.content.set",
  target,
  content: { kind: "text", text },
});
/** `n` array elements: `n + 6` AST nodes, past 125,000 characters, so the gate counts them. */
const dataOf = (elements: number) => `export const data = [${"0,".repeat(elements)}];\n`;
CASES.push(
  {
    name: "jsx.content.set of a heading's text",
    files: { "app/m.tsx": HEADING },
    operations: (at) => [setText(at.el("app/m.tsx", "h1"), "New title")],
    expected: "kept",
  },
  {
    name: "jsx.content.set of JSX syntax characters into an empty element",
    files: { "app/m.tsx": HEADING },
    operations: (at) => [setText(at.el("app/m.tsx", "p"), " a < b & {c}  d ")],
    expected: "kept",
  },
  {
    name: "jsx.content.set beside an operation outside the set",
    files: { "app/m.tsx": HEADING },
    operations: (at) => [
      setText(at.el("app/m.tsx", "h1"), "New title"),
      {
        kind: "jsx.insert",
        parent: at.el("app/m.tsx", "main"),
        placement: { kind: "last" },
        source: "<b>new</b>",
      },
    ],
    expected: "direct",
  },
  // A whitespace-only text beside a JSX comment: the executor's comment row would sit on the other
  // side (`printJsxSide`) from cold normalization's, so the batch is `direct`.
  ...[
    "<p>old{/* note */}</p>",
    "<p>\n        old\n        {/* note */}\n      </p>",
    "<Comp>old{/* note */}</Comp>",
    "<p>{/* c */}a{/* d */}</p>",
    "<p>old{/* a */}{/* b */}</p>",
  ].map((jsx): Case => ({
    name: `jsx.content.set of a space in ${jsx}`,
    files: {
      "app/m.tsx":
        "function Comp(props: { children?: unknown }) {\n  return <b />;\n}\n" +
        `export function App() {\n  return (\n    <main>\n      ${jsx}\n    </main>\n  );\n}\n`,
    },
    operations: (at) => [
      setText(
        at.node("app/m.tsx", (n) => n.kind === "Element" && ["p", "Comp"].includes(n.atoms[0]!)),
        " ",
      ),
    ],
    expected: "direct",
  })),
  {
    // The text child the empty element gains is the AST node past the bound (KST_PROJECT_TOO_LARGE).
    name: "jsx.content.set into an empty element past the AST node bound",
    files: {
      "app/e.tsx": "export function E() {\n  return <p></p>;\n}\n",
      "app/data.ts": dataOf(249_983),
    },
    operations: (at) => [setText(at.el("app/e.tsx", "p"), "x")],
    expected: "KST_PROJECT_TOO_LARGE",
  },
  {
    name: "collection.field.add of a relationship, an enum and a defaulted number",
    files: COLLECTIONS,
    operations: () => [
      addFields([
        { name: "org", type: "relationship", collection: "orgs" },
        { name: "tier", type: "enum", values: ["a", "*/"], colors: { a: "blue" } },
        { name: "score", type: "number", required: true, default: 0 },
      ]),
    ],
    expected: "kept",
  },
  {
    name: "collection.field.add beside an operation outside the set",
    files: COLLECTIONS,
    operations: () => [
      addFields([{ name: "phone", type: "text" }]),
      {
        kind: "declaration.create",
        owner: { kind: "module", path: "app/orgs.ts" },
        placement: { kind: "start" },
        source: "export const fresh = 1;",
      },
    ],
    expected: "direct",
  },
  {
    name: "collection.field.add past the AST node bound",
    files: { "app/people.ts": PEOPLE, "app/data.ts": dataOf(249_973) },
    operations: () => [addFields([{ name: "phone", type: "text" }])],
    expected: "KST_PROJECT_TOO_LARGE",
  },
);

// The executor refuses a field descriptor the collection decoder refuses with the operation's typed
// repair (KST_COLLECTION_FIELD_ADD_REFUSED), where cold normalization of the written text gives KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE
// `entity-field-not-representable`; it never applies, so it is no false admit.
test("collection.field.add of an unrepresentable field refuses KST_COLLECTION_FIELD_ADD_REFUSED before writing", () => {
  expect(
    verdictOf(COLLECTIONS, () => [addFields([{ name: "bad", type: "nope" }])], { executor: true }),
  ).toBe("KST_COLLECTION_FIELD_ADD_REFUSED");
  expect(
    coldCode({
      ...COLLECTIONS,
      "app/people.ts": PEOPLE.replace("} });", '}, bad: { type: "nope" } });'),
    }),
  ).toBe("KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE");
});

// The executor refuses text under a raw-text element that prints with a character reference with
// its own KST_EDIT_OPERATION_REFUSED `unsupported-construct`, where cold normalization of the text it would write
// (`&#123;`) gives KST_JSX_TEXT_NOT_PRINTABLE `raw-text-element`; it never applies, so it is no false admit.
test("jsx.content.set of a brace under a raw-text element refuses KST_EDIT_OPERATION_REFUSED before writing", () => {
  expect(
    verdictOf({ "app/m.tsx": HEADING }, (at) => [setText(at.el("app/m.tsx", "style"), "{")], {
      executor: true,
    }),
  ).toBe("KST_EDIT_OPERATION_REFUSED");
  expect(
    coldCode({ "app/m.tsx": HEADING.replace("<style>b</style>", "<style>&#123;</style>") }),
  ).toBe("KST_JSX_TEXT_NOT_PRINTABLE");
});

describe("module.import.ensure without localName", () => {
  test.each(UNALIASED)("$packageName $exportName", ({ packageName, exportName, cold }) => {
    const binding = { kind: "package", packageName, exportName } as const;
    const operations = (): readonly NfOperationV1[] => [
      { kind: "module.import.ensure", module: { kind: "module", path: "app/card.tsx" }, binding },
    ];
    expect(verdictOf({ "app/card.tsx": CARD }, operations, { executor: true })).toBe(
      "KST_RESERVED_BINDING_NAME",
    );
    const written = `import { ${exportName} } from "${packageName}";\n${CARD}`;
    expect(coldCode({ "app/card.tsx": written })).toBe(cold);
  });
});

test("a read node:fs binding in a client module refuses KST_NODE_BUILTIN_IMPORT; an unread one is admitted", () => {
  const binding = 'import { readFileSync } from "node:fs";\n';
  expect(coldCode({ "app/card.tsx": `${binding}export const read = readFileSync;\n${CARD}` })).toBe(
    "KST_NODE_BUILTIN_IMPORT",
  );
  expect(coldCode({ "app/card.tsx": `${binding}${CARD}` })).toBe("admitted");
});

describe("checked batches", () => {
  test.each(CASES)("$name", ({ files, operations, expected, written, typeOf, executor }) => {
    expect(verdictOf(files, operations, { ...(typeOf && { typeOf }), executor })).toBe(expected);
    if (written !== undefined) expect(coldCode(written)).toBe(expected);
  });
});

// The gate's checks of kept NF that no content-free operation reaches today; each is shown on the
// normal form of a project whose text cold normalization refuses with the same code.
describe("kept-NF gate checks", () => {
  const gateCode = (files: readonly NormFile[], sources: Files, options = OPTIONS): string => {
    try {
      checkKeptProjectNfV1(files, options, {
        changedPaths: new Set(files.map((file) => file.path)),
        sources: Object.entries(sources).map(([path, source]) => ({ path, source })),
      });
      return "kept";
    } catch (error) {
      const code = (error as { readonly code?: unknown }).code;
      if (typeof code !== "string") throw error;
      return code;
    }
  };
  const normOf = (files: Files, options = OPTIONS) =>
    normalizeProjectModulesSync(
      Object.entries(files).map(([path, source]) => ({ path, source })),
      options,
    ).files;

  // E: an element reference no import, declaration or ambient of its tier binds. Normalized where
  // the name is a deferred capability namespace, then checked where it is not.
  test("E: an unbound JSX reference refuses KST_UNRESOLVED_IDENTIFIER", () => {
    const files = {
      "app/m.tsx": 'export function App() {\n  return <b>{escape("x")}</b>;\n}\n',
    };
    const deferring = {
      ...OPTIONS,
      isDeferredCapabilityNamespace: (name: string): boolean => name === "escape",
    };
    const nf = normOf(files, deferring);
    expect(gateCode(nf, files, deferring)).toBe("kept");
    expect(gateCode(nf, files)).toBe("KST_UNRESOLVED_IDENTIFIER");
    expect(coldCode(files)).toBe("KST_UNRESOLVED_IDENTIFIER");
  });

  // KST_PROJECT_TOO_LARGE `ast-nodes` over every source, changed or not: an unchanged module near the bound and
  // a changed one that a few nodes push over it. `data` has `n + 6` nodes and CARD 21; the import
  // `module.import.ensure` writes adds 6.
  test("the AST node bound counts every source", () => {
    const data = `export const data = [${"0,".repeat(249_970)}];\n`;
    const card = normOf({ "app/card.tsx": CARD });
    const before = { "app/card.tsx": CARD, "app/data.ts": data };
    const after = {
      "app/card.tsx": `import { createMemo } from "solid-js";\n${CARD}`,
      "app/data.ts": data,
    };
    expect(gateCode(card, before)).toBe("kept");
    expect(gateCode(card, after)).toBe("KST_PROJECT_TOO_LARGE");
    expect(coldCode(after)).toBe("KST_PROJECT_TOO_LARGE");
  });

  // T: a value import of a name its target re-exports only as a type. The importer's NF comes
  // from a project where the re-export is a value one.
  test("T: a value import of a type-only re-export refuses KST_UNRESOLVED_IMPORT", () => {
    const a = "export const X = 1;\nexport type X = number;\n";
    const main = 'import { X } from "./barrel";\nexport const y = X;\n';
    const value = normOf({
      "app/a.ts": a,
      "app/barrel.ts": 'export { X } from "./a";\n',
      "app/main.ts": main,
    });
    const typed = {
      "app/a.ts": a,
      "app/barrel.ts": 'export type { X } from "./a";\n',
      "app/main.ts": main,
    };
    const barrel = normOf({ "app/a.ts": a, "app/barrel.ts": typed["app/barrel.ts"] }).find(
      (file) => file.path === "app/barrel.ts",
    )!;
    const files = value.map((file) => (file.path === barrel.path ? barrel : file));
    expect(gateCode(value, { ...typed, "app/barrel.ts": 'export { X } from "./a";\n' })).toBe(
      "kept",
    );
    expect(gateCode(files, typed)).toBe("KST_UNRESOLVED_IMPORT");
    expect(coldCode(typed)).toBe("KST_UNRESOLVED_IMPORT");
  });

  // V by changed module: the checks run on the changed modules and on each module whose imports
  // reach one through any chain; a module reaching none passed them in the basis.
  describe("V on the changed modules and their importers", () => {
    const VALIDATED = "nf.kept-check.validated-modules";
    /** The gate's verdict when only `changed` changed, and how many modules V checked. */
    const changedGate = (
      files: readonly NormFile[],
      sources: Files,
      changed: readonly string[],
    ) => {
      let validated = 0;
      const global = globalThis as { __karstWorkSinkV1?: unknown };
      const prior = global.__karstWorkSinkV1;
      global.__karstWorkSinkV1 = {
        count: (counter: string, amount: number) => {
          if (counter === VALIDATED) validated += amount;
        },
        span: () => {},
        mark: () => {},
      };
      try {
        checkKeptProjectNfV1(files, OPTIONS, {
          changedPaths: new Set(changed),
          sources: Object.entries(sources).map(([path, source]) => ({ path, source })),
        });
        return { verdict: "kept", validated };
      } catch (error) {
        const code = (error as { readonly code?: unknown }).code;
        if (typeof code !== "string") throw error;
        return { verdict: code, validated };
      } finally {
        global.__karstWorkSinkV1 = prior;
      }
    };
    const basis = {
      "app/a.ts": "export const X = 1;\nexport const Y = 2;\n",
      "app/barrel.ts": 'export { X } from "./a";\n',
      "app/main.ts": 'import { X } from "./barrel";\nexport const y = X;\n',
      "app/other.ts": "export const z = 3;\n",
    };

    test("a changed module's removed export refuses KST_UNRESOLVED_IMPORT at an importer through a re-export", () => {
      const files = normOf(basis);
      const without = { ...basis, "app/a.ts": "export const Y = 2;\n" };
      const a = normOf({ "app/a.ts": without["app/a.ts"] })[0]!;
      const candidate = files.map((file) => (file.path === a.path ? a : file));
      expect(changedGate(candidate, without, ["app/a.ts"]).verdict).toBe("KST_UNRESOLVED_IMPORT");
      expect(coldCode(without)).toBe("KST_UNRESOLVED_IMPORT");
    });

    test("an importer reached only through a type binding is checked", () => {
      const typed = {
        "app/a.ts": "export const X = 1;\n",
        "app/main.ts": 'import { X } from "./a";\nexport type Y = typeof X;\n',
      };
      const files = normOf(typed);
      expect(files.find((file) => file.path === "app/main.ts")!.imports).toEqual([]);
      const without = { ...typed, "app/a.ts": "export const Z = 1;\n" };
      const a = normOf({ "app/a.ts": without["app/a.ts"] })[0]!;
      const candidate = files.map((file) => (file.path === a.path ? a : file));
      expect(changedGate(candidate, without, ["app/a.ts"])).toEqual({
        verdict: "KST_UNRESOLVED_IMPORT",
        validated: 2,
      });
      expect(coldCode(without)).toBe("KST_UNRESOLVED_IMPORT");
    });

    test("a module whose imports reach no changed module is not checked", () => {
      const files = normOf(basis);
      const edited = { ...basis, "app/a.ts": "export const X = 1;\nexport const Y = 4;\n" };
      const a = normOf({ "app/a.ts": edited["app/a.ts"] })[0]!;
      const candidate = files.map((file) => (file.path === a.path ? a : file));
      // `app/a.ts`, `app/barrel.ts` and `app/main.ts`; not `app/other.ts`.
      expect(changedGate(candidate, edited, ["app/a.ts"])).toEqual({
        verdict: "kept",
        validated: 3,
      });
      expect(changedGate(candidate, edited, ["app/other.ts"])).toEqual({
        verdict: "kept",
        validated: 1,
      });
    });
  });
});

// Past 125,000 characters the gate counts AST nodes, parsing only the texts it has no count for:
// an unchanged module's file carries the count normalization made of its exact text, and a changed
// module's executor-issued file keeps the count the gate made. `data` has `n + 6` nodes and CARD
// 21; the import `module.import.ensure` writes adds 6.
describe("the AST node bound from remembered counts", () => {
  const dataOf = (elements: number) => `export const data = [${"0,".repeat(elements)}];\n`;
  const sourcesOf = (files: Files) =>
    Object.entries(files).map(([path, source]) => ({ path, source }));
  /** The gate's refusal code (and its parameters) or `kept`, and how many texts it parsed. */
  const gate = (files: readonly NormFile[], sources: Files, changed: readonly string[]) => {
    let parsed = 0;
    try {
      observeSourceParsing(
        () => (parsed += 1),
        () =>
          checkKeptProjectNfV1(files, OPTIONS, {
            changedPaths: new Set(changed),
            sources: sourcesOf(sources),
          }),
      );
      return { verdict: "kept", parsed };
    } catch (error) {
      const { code, repair } = error as { readonly code?: unknown; readonly repair?: unknown };
      if (typeof code !== "string") throw error;
      return { verdict: code, parsed, params: (repair as { params?: unknown }).params };
    }
  };

  test("an unchanged module's count and a changed module's parse refuse as cold does", () => {
    const before = { "app/card.tsx": CARD, "app/data.ts": dataOf(249_970) };
    const accepted = normalizeProjectModulesSync(sourcesOf(before), OPTIONS).files;
    // Every text has normalization's count: nothing is parsed.
    expect(gate(accepted, before, [])).toEqual({ verdict: "kept", parsed: 0 });
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files: accepted,
      operations: [
        {
          kind: "module.import.ensure",
          module: { kind: "module", path: "app/card.tsx" },
          binding: { kind: "package", packageName: "solid-js", exportName: "createMemo" },
        },
      ],
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome.diagnostic));
    expect(outcome.verification).toBe("checked");
    const after = Object.fromEntries(
      nfOutcomeWrittenSourcesV1(outcome, sourcesOf(before)).map((file) => [file.path, file.source]),
    );
    let cold: { readonly code?: string; readonly repair?: { readonly params?: unknown } } = {};
    try {
      normalizeProjectModulesSync(sourcesOf(after), OPTIONS);
    } catch (error) {
      cold = error as typeof cold;
    }
    expect(cold.code).toBe("KST_PROJECT_TOO_LARGE");
    // Only the changed card is parsed, and the refusal is cold normalization's, parameters included.
    const refused = { verdict: cold.code, params: cold.repair!.params };
    expect(gate(outcome.files, after, ["app/card.tsx"])).toEqual({ ...refused, parsed: 1 });
    // The card's executor-issued file now holds the count the gate made of its text.
    expect(gate(outcome.files, after, ["app/card.tsx"])).toEqual({ ...refused, parsed: 0 });
  });

  test("a count made of another text is not used", () => {
    const stale = normalizeProjectModulesSync(
      sourcesOf({ "app/card.tsx": CARD, "app/data.ts": dataOf(10) }),
      OPTIONS,
    ).files;
    const sources = { "app/card.tsx": CARD, "app/data.ts": dataOf(249_980) };
    // The data file's count is of the 10-element text; the gate parses this one and refuses.
    expect(gate(stale, sources, [])).toMatchObject({ verdict: "KST_PROJECT_TOO_LARGE", parsed: 1 });
    expect(coldCode(sources)).toBe("KST_PROJECT_TOO_LARGE");
  });
});
