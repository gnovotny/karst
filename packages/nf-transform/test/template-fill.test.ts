/**
 * Template filling and placement.
 *
 * Every placed fill is checked by a round trip: the executor's printed modules are
 * normalized again in the test and must reproduce the executor's NF, ids included. Production
 * attaches operands directly; this comparison proves the filler emitted canonical NF.
 */
import * as ts from "@typescript/typescript6";
import { describe, expect, test } from "vitest";
import type { JsonValue, NormNode } from "@karst/nf-core";
import { ComponentDecl, Element } from "@karst/nf-core/nodes";

import {
  normalizeProjectModulesSync,
  validateNormalizedProjectV1,
  type NormProject,
  type ProjectSource,
} from "../src/project";
import { assignIdsSync } from "../src/hash";
import { parseModuleToProto } from "../src/normalize";
import {
  applyNfOperationsV1,
  type NfOperandV1,
  type NfOperationsOutcomeV1,
  type NfOperationV1,
} from "../src/nf-operations/index";
import { isTrustedNfOperandV1 } from "../src/nf-operations/trusted";
import {
  admitBuildPreparedTemplateTableV1,
  prepareTemplate,
  type TemplateSlotTable,
} from "../src/template/prepare";
import {
  fillTemplate,
  lowerTemplateExpressionSourceV1,
  templateInstanceRouterKeyV1,
  templateStoredInertFillsDroppedV1,
  TemplateFillRequestError,
  type FilledTemplate,
  type TemplateFillOptions,
  type TemplateFillResult,
  type TemplateFillValue,
} from "../src/template/fill";
import {
  placeFilledTemplate,
  templatePlacementSiteV1,
  type FilledTemplatePlacement,
} from "../src/template/place";
import { typeText } from "./support/type-text";
import { forEachChild, nodeAtPath } from "@karst/nf-core";
import { StrLit, VarDecl } from "@karst/nf-core/nodes";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const OPTIONS = {
  admitsVehicleSpecifier: () => true,
  authorImportableMembership: new Map<string, ReadonlySet<string>>([
    ["karst/db", new Set(["CollectionName"])],
    ["karst/catalog", new Set(["pageTitle", "RecordListView"])],
  ]),
};
const normalize = (files: ProjectSource): NormProject =>
  normalizeProjectModulesSync(files, { catalogRecords: EMPTY_CATALOG_RECORDS, ...OPTIONS });

const BADGE = `export function Badge(props: { text: string; count?: number; data?: unknown }) {
  return <b title={props.text}>{props.count}</b>;
}
`;

const DATA = `export function listNames(): string[] {
  return ["a"];
}

export function listNames2(): string[] {
  return ["b"];
}

const hidden = 1;
`;

const HEADER = `import { For } from "solid-js";
import { hole } from "karst/templates";
import type { CollectionName } from "karst/db";
import { Badge } from "../badge";
`;

/** One template per module: preparation refuses a hole outside the prepared declaration. */
const TEMPLATES: Readonly<Record<string, string>> = {
  RowList: `export function RowList(props: { heading: string; rows: { name: string; done: boolean }[] }) {
  const label: string = hole<string>("label");
  return (
    <section title={props.heading} data-label={label} data-sub={hole<string>("subtitle", { required: false })}>
      {hole<string>("intro", { required: false })}
      <For each={props.rows}>{(row: { name: string; done: boolean }) => <div>{hole<JSX.Element>("cell")}</div>}</For>
      <Badge text={hole<{ heading: string }>("source", { kind: "scope-binding" }).heading} data={hole<() => string[]>("names", { kind: "external-reference" })} />
    </section>
  );
}
`,
  NameCell: `export function NameCell() {
  return <span title={hole<string>("tip")}>{hole<{ name: string; done: boolean }>("row", { kind: "scope-binding" }).name}</span>;
}
`,
  Filtered: `export function Filtered(props: { items: { name: string; status: "open" | "done" }[]; query: string }) {
  const keep = hole<(item: { name: string; status: "open" | "done" }) => boolean>("filter");
  return (
    <ul data-keep={keep}>
      <For each={props.items}>{(item: { name: string; status: "open" | "done" }) => <li data-hide={hole<boolean>("hide")}>{item.name}</li>}</For>
    </ul>
  );
}
`,
  Literals: `export function Literals() {
  const offset: number = hole<number>("offset");
  const flag: boolean = hole<boolean>("flag");
  const none: string | null = hole<string | null>("none");
  const config: { size: number; tags: string[] } = hole<{ size: number; tags: string[] }>("config");
  return <p title={hole<"a" | "b">("mode")} data-level={hole<number>("level", { required: false })} data-o={offset} data-f={flag} data-n={none} data-c={config}>{hole<string>("text")}</p>;
}
`,
  Widening: `export function Widening() {
  const tones = hole<readonly { readonly tone: "a" | "b" }[]>("tones");
  const typed: readonly { readonly tone: "a" | "b" }[] = hole<readonly { readonly tone: "a" | "b" }[]>("typed");
  const names = hole<readonly { readonly name: string }[]>("names");
  return <p data-t={tones} data-y={typed} data-n={names} data-f={hole<readonly { readonly input: "x" | "y" }[]>("fields").concat([])} data-c={hole<readonly { readonly input: "x" | "y" }[]>("direct")} data-s={JSON.stringify(hole<readonly { readonly input: "x" | "y" }[]>("argument"))}>x</p>;
}
`,
  ScalarReads: `export function ScalarReads() {
  const title = hole<string>("title") ?? "";
  const note = hole<string | null>("note") ?? "";
  let label = "none";
  switch (title) {
    case "":
      label = "empty";
      break;
    default:
      label = title;
  }
  const sort = hole<string>("sort") ?? "name";
  const key: "name" | "date" = sort === "date" ? sort : "name";
  const flag = hole<boolean>("flag");
  const shown: true | undefined = flag ? flag : undefined;
  return <p data-l={label} data-n={note.trim()} data-k={key} data-s={shown}>x</p>;
}
`,
  ScalarWidening: `export function ScalarWidening() {
  const title = hole<string>("title") ?? "";
  const count = hole<number>("count");
  const on = hole<boolean>("on");
  const mode = hole<"a" | "b">("mode");
  const fixed: string = hole<string>("fixed");
  let loose = hole<string>("loose");
  const tested = hole<string>("tested") ?? "";
  return <p data-t={title} data-x={tested !== "" ? tested : "none"} data-c={count} data-o={on} data-m={mode} data-f={fixed} data-l={loose}>x</p>;
}
`,
  WideningUnverified: `export function WideningUnverified() {
  const rows = hole<readonly ({ readonly input: "x" } | { readonly input: "r"; readonly load: () => Promise<readonly string[]> })[]>("rows").concat([]);
  return <p data-r={rows}>x</p>;
}
`,
  UnknownLiteral: `export function UnknownLiteral() {
  const config = hole<unknown>("config");
  return <p>{String(config)}</p>;
}
`,
  ShadowedLiteral: `import type { Date } from "../date-type";
export function ShadowedLiteral() {
  const config = hole<Date[]>("config");
  return <p>{String(config)}</p>;
}
`,
  WholeProps: `export function WholeProps(props: { text: string }) {
  return <Badge text={props.text} data={hole<{ text: string }>("whole", { kind: "scope-binding" })} />;
}
`,
  check: `export const check = hole<(name: string) => boolean>("fn");
`,
  greeting: `export const greeting = hole<string>("text");
`,
  Guarded: `import { Show } from "solid-js";
export function Guarded(props: { on: boolean }) {
  return <Show when={props.on} fallback={<i>{hole<string>("alt")}</i>}>x</Show>;
}
`,
  rendered: `export const rendered = <p title={() => hole<string>("tip")}>x</p>;
`,
  Exclaim: `export function Exclaim() {
  return <p title={hole<string>("a") + "!"} data-list={[hole<string>("b")]}>x</p>;
}
`,
  Shout: `import { listNames as items_a } from "../data";

export function Shout(props: { n: number }) {
  const items: string[] = items_a();
  return <b title={String(props.n)} data-items={items}>{hole<string>("t")}</b>;
}
`,
  ServerCell: `export function ServerCell() {
  return <button onClick={() => (async () => {
    "use server";
    return hole<{ name: string }>("row", { kind: "scope-binding" }).name;
  })()}>Go</button>;
}
`,
  ServerPathCell: `export function ServerPathCell() {
  return <button onClick={() => (async () => {
    "use server";
    const c: CollectionName = hole<CollectionName>("c");
    return hole<string>("field", { kind: "field-path", of: "c" });
  })()}>Go</button>;
}
`,
  ShadowCell: `export function ShadowCell() {
  const row = 1;
  return <span data-n={row}>{hole<{ name: string }>("row", { kind: "scope-binding" }).name}</span>;
}
`,
  Assigns: `export function Assigns() {
  const o: { a: string } = { a: "" };
  return <button onClick={() => { hole<{ a: string }>("target", { kind: "scope-binding" }).a = "x"; }}>{o.a}</button>;
}
`,
  ListParent: `export function ListParent() {
  const heading: string = "Outer";
  return <section>{hole<JSX.Element[]>("items", { required: false })}</section>;
}
`,
  ListRequired: `export function ListRequired() {
  return <p>before {hole<JSX.Element[]>("items")} after</p>;
}
`,
  ListNested: `export function ListNested() {
  return <div>{hole<JSX.Element[]>("inner")}</div>;
}
`,
  CheckerScopes: `export function CheckerScopes() {
  const collection: CollectionName = "projects";
  const action: () => string = () => "ready";
  return <button data-callback={hole<() => string>("callback", { kind: "scope-binding" })} data-picked={hole<() => string>("picked", { kind: "scope-binding", required: false })}>{hole<(collection: string) => string>("expression", { required: false })}</button>;
}
`,
  LiteralChild: `export function LiteralChild() { return <span>{hole<string>("label")}</span>; }
`,
  NamedRows: `export function NamedRows(props: { rows: { name: string }[] }) {
  return (
    <ul>
      <For each={props.rows}>{(listNames: { name: string }) => <li title={listNames.name}>{hole<JSX.Element>("cell")}</li>}</For>
    </ul>
  );
}
`,
  SiblingRows: `export function SiblingRows(props: { rows: { name: string }[] }) {
  return (
    <ul>
      <For each={props.rows}>{(listNames: { name: string }) => <li title={listNames.name}>first</li>}</For>
      <For each={props.rows}>{(listNames: { name: string }) => <li title={listNames.name}>{hole<JSX.Element>("cell")}</li>}</For>
    </ul>
  );
}
`,
  NestedRows: `export function NestedRows(props: { rows: { name: string; rows: { name: string }[] }[] }) {
  return (
    <ul>
      <For each={props.rows}>{(listNames: { name: string; rows: { name: string }[] }) => <li title={listNames.name}>
        <For each={listNames.rows}>{(listNames: { name: string }) => <b title={listNames.name}>{hole<JSX.Element>("cell")}</b>}</For>
      </li>}</For>
    </ul>
  );
}
`,
  NamesCell: `export function NamesCell() {
  return <Badge text="names" data={hole<() => string[]>("names", { kind: "external-reference" })} />;
}
`,
  OwnHeading: `export function OwnHeading() {
  return <button onClick={(heading: string) => heading.length} title={hole<string>("heading", { kind: "scope-binding" })}>x</button>;
}
`,
  PropsStateful: `export function PropsStateful() {
  const props: number = 0;
  return <div data-count={props}>{hole<JSX.Element>("body")}</div>;
}
`,
  InlineAction: `export function InlineAction() {
  return <button onClick={(id: string) => hole<string>("heading", { kind: "scope-binding" })}>{hole<string>("label")}</button>;
}
`,
  Selection: `export function Selection() {
  const heading: string = "Outer";
  const unused: number = 1;
  return <section data-unused={unused}>{hole<JSX.Element>("detail")}</section>;
}
`,
  ServerHeading: `export function ServerHeading() {
  const load = async () => {
    "use server";
    return hole<string>("heading", { kind: "scope-binding" });
  };
  return <button onClick={() => load()}>Load</button>;
}
`,
  Stateful: `export function Stateful() {
  const count: number = 0;
  return <div data-count={count}>{hole<JSX.Element>("body")}</div>;
}
`,
  ReadHeading: `export function ReadHeading() {
  return <span>{hole<string>("heading", { kind: "scope-binding" })}</span>;
}
`,
  ReadHeadingProps: `export function ReadHeadingProps(props: { label?: string }) {
  return <span title={props.label}>{hole<string>("heading", { kind: "scope-binding" })}</span>;
}
`,
  RepeatedChild: `export function RepeatedChild() {
  const heading: string = "Outer";
  return <section>{hole<JSX.Element>("detail")}{hole<JSX.Element>("detail")}</section>;
}
`,
  MutableParent: `export function MutableParent() {
  let heading: string = "Outer";
  return <section onClick={() => { heading = "changed"; }}>{hole<JSX.Element>("detail")}</section>;
}
`,
  Mid: `export function Mid() {
  const row = 1;
  return <em data-n={row}>{hole<JSX.Element>("inner")}</em>;
}
`,
  Leaf: `export function Leaf() {
  return <span>{hole<{ name: string }>("row", { kind: "scope-binding" }).name}</span>;
}
`,
  HeadingCell: `export function HeadingCell() {
  return <i>{hole<{ heading: string }>("src", { kind: "scope-binding" }).heading}</i>;
}
`,
  DateValue: `export function DateValue() {
  const due: Date = hole<Date>("due");
  return <time data-due={due.toISOString()}>due</time>;
}
`,
  ServerDate: `export function ServerDate() {
  return <button onClick={() => (async () => {
    "use server";
    const at: Date = hole<Date>("at");
    return at.getTime();
  })()}>Go</button>;
}
`,
  Compare: `export function Compare() {
  return <p data-v={hole<string | number>("value", { of: "subject" })}>{String(hole<() => string | number | null | undefined>("subject", { kind: "scope-binding" })())}</p>;
}
`,
  Counter: `export function Counter() {
  const count: () => number | undefined = () => 1;
  const run: () => void = () => undefined;
  return <div>{hole<JSX.Element>("body")}</div>;
}
`,
  DateCompare: `export function DateCompare() {
  const at: Date = hole<Date>("value", { of: "subject" });
  return <time data-at={at.toISOString()}>{String(hole<() => Date | undefined>("subject", { kind: "scope-binding" })())}</time>;
}
`,
  Dated: `export function Dated() {
  const due: () => Date | undefined = () => undefined;
  return <div>{hole<JSX.Element>("body")}</div>;
}
`,
  ShadowedDate: `import type { Date } from "../date-type";
export function ShadowedDate() {
  const due: () => Date | undefined = () => undefined;
  return <div>{hole<JSX.Element>("body")}</div>;
}
`,
  Clock: `export function Clock() {
  return <p title={String(Date.now())}>{hole<string>("label")}</p>;
}
`,
  KeyedList: `import { instanceKey } from "karst/templates";
export function KeyedList() {
  return <ul data-key={instanceKey()}>{hole<string>("label")}</ul>;
}
`,
  KeyedStateful: `import { instanceKey } from "karst/templates";
export function KeyedStateful() {
  const count: number = 0;
  return <div data-count={count} data-key={instanceKey()}>{hole<JSX.Element>("body")}</div>;
}
`,
  Icons: `import type { LucideIcon as Glyph } from "karst/templates";
export function Icons() {
  const links = hole<readonly { label: string; icon?: Glyph }[]>("links");
  return <nav data-links={links} data-one={hole<Glyph>("one", { required: false })}>x</nav>;
}
`,
  Shown: `export function Shown() {
  return <Badge text={hole<"table" | "cards">("presentation")} data={hole<string>("columns", { required: false, when: "presentation=table" })} />;
}
`,
  Picker: `export function Picker() {
  return <Badge data={hole<CollectionName>("collection")} text={hole<string>("field", { kind: "field-path", of: "collection" })} />;
}
`,
};
const templatePath = (name: string): string => `app/templates/${name}.tsx`;

const MAIN = `import { Badge } from "./badge";

const row = "destination";

export default function App() {
  return (
    <main>
      <Badge text={row} />
    </main>
  );
}
`;

const SOURCES: ProjectSource = [
  { path: "app/badge.tsx", source: BADGE },
  { path: "app/data.ts", source: DATA },
  { path: "app/date-type.ts", source: "export type Date = string;\n" },
  { path: "app/main.tsx", source: MAIN },
  ...Object.entries(TEMPLATES).map(([name, body]) => ({
    path: templatePath(name),
    source: `${HEADER}\n${body}`,
  })),
];
const PROJECT = normalize(SOURCES);
function table(name: string): TemplateSlotTable {
  const prepared = prepareTemplate(
    PROJECT.files.find((file) => file.path === templatePath(name))!,
    name,
  );
  if (!prepared.ok) throw new Error(`preparation refused: ${JSON.stringify(prepared)}`);
  return prepared.table;
}

const ROW_LIST = table("RowList");
const NAME_CELL = table("NameCell");
const FILTERED = table("Filtered");
const LITERALS = table("Literals");
const PICKER = table("Picker");
const WHOLE_PROPS = table("WholeProps");
const CHECK = table("check");
const GREETING = table("greeting");
const EXCLAIM = table("Exclaim");
const SHOUT = table("Shout");
const SHADOW_CELL = table("ShadowCell");
const SERVER_CELL = table("ServerCell");
const SERVER_PATH_CELL = table("ServerPathCell");
const ASSIGNS = table("Assigns");
const MID = table("Mid");
const LEAF = table("Leaf");
const HEADING_CELL = table("HeadingCell");
const ICONS = table("Icons");
const SHOWN = table("Shown");

function fill(
  template: TemplateSlotTable,
  fills: Readonly<Record<string, TemplateFillValue>>,
  options: Partial<TemplateFillOptions> = {},
): TemplateFillResult {
  return fillTemplate(template, fills, {
    instanceKey: "a",
    modules: PROJECT.files,
    ...options,
    program: options.program ?? null,
  });
}

function filled(result: TemplateFillResult): FilledTemplate {
  if (result.kind !== "filled") throw new Error(`expected a fill, got ${JSON.stringify(result)}`);
  return result;
}

const cell = (tip = "row tip"): TemplateFillValue => ({
  kind: "child-template",
  table: NAME_CELL,
  fills: { tip: { kind: "literal", value: tip }, row: { kind: "scope-binding", name: "row" } },
});

const ROW_LIST_FILLS: Readonly<Record<string, TemplateFillValue>> = {
  label: { kind: "literal", value: "Rows" },
  cell: cell(),
  source: { kind: "scope-binding", name: "props" },
  names: { kind: "external-reference", module: "app/data.ts", export: "listNames" },
};

/** Expression fills in the grammar checker's form, as NormNodes. */
let exprCounter = 0;
function expr(
  kind: string,
  atoms: readonly string[] = [],
  children: readonly NormNode[] = [],
): NormNode {
  return { kind, atoms, children, id: `e${exprCounter++}` } as unknown as NormNode;
}
const ident = (name: string): NormNode => expr("Ident", [name]);
const member = (object: NormNode, name: string): NormNode => expr("Member", [name], [object]);
const str = (value: string): NormNode => expr("StrLit", [value]);
const call = (callee: NormNode, ...args: readonly NormNode[]): NormNode =>
  expr("Call", [], [callee, expr("Missing"), ...args]);
const arrow = (params: readonly string[], body: NormNode): NormNode =>
  expr(
    "Arrow",
    [],
    [
      expr(
        "ParamList",
        [],
        params.map((name) => expr("Param", [name], [expr("Missing"), expr("Missing")])),
      ),
      expr("Missing"),
      body,
      expr("Missing"),
    ],
  );
/** An element's attributes and its content children, in order. */
const attrs = (element: NormNode): readonly NormNode[] =>
  Element.is(element) ? Element.attrs(element) : [];
const content = (element: NormNode): readonly NormNode[] =>
  Element.is(element) ? Element.content(element) : [];

type Applied = Extract<NfOperationsOutcomeV1, { kind: "applied" }>;

/** Apply the batch and require `parse(print(g)) ≅ g` for every changed module, ids included. */
function placeAndRoundTrip(operations: readonly NfOperationV1[]): Applied {
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: PROJECT.files,
    operations,
  });
  if (outcome.kind !== "applied") throw new Error(`refused: ${JSON.stringify(outcome)}`);
  const texts = new Map(SOURCES.map((file) => [file.path, file.source]));
  for (const changed of outcome.changed) texts.set(changed.path, changed.text);
  const again = normalize([...texts].map(([path, source]) => ({ path, source })));
  for (const changed of outcome.changed) {
    const file = again.files.find((entry) => entry.path === changed.path)!;
    expect(file.nf).toEqual(changed.file.nf);
    expect(file.imports).toEqual(changed.file.imports);
  }
  return outcome;
}

function placed(
  fills: readonly FilledTemplate[],
  placements: readonly FilledTemplatePlacement[],
): Applied {
  return placeAndRoundTrip(
    fills.flatMap((entry, index) => placeFilledTemplate(entry, placements[index]!)),
  );
}

function find(root: NormNode, predicate: (node: NormNode) => boolean): NormNode[] {
  const found: NormNode[] = [];
  const visit = (current: NormNode): void => {
    if (predicate(current)) found.push(current);
    current.children.forEach(visit);
  };
  visit(root);
  return found;
}

/**
 * The strict-mode type errors of one printed module, alone: JSX is untyped and every import an
 * untyped module, so only the module's own code is checked.
 */
function typeErrors(text: string): string[] {
  const files = new Map([
    ["/screen.tsx", text],
    [
      "/ambient.d.ts",
      'declare namespace JSX { type Element = unknown; interface IntrinsicElements { [name: string]: unknown } }\ndeclare module "*";\n',
    ],
  ]);
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.ES2022,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists } = host;
  host.fileExists = (name) => files.has(name) || fileExists.call(host, name);
  host.getSourceFile = (name, language, ...rest) => {
    const source = files.get(name);
    return source === undefined
      ? getSourceFile.call(host, name, language, ...rest)
      : ts.createSourceFile(name, source, language, true, ts.ScriptKind.TSX);
  };
  const program = ts.createProgram([...files.keys()], options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .map((row) => `TS${row.code} ${ts.flattenDiagnosticMessageText(row.messageText, " ")}`);
}

const strip = (node: NormNode): unknown => [node.kind, ...node.atoms, ...node.children.map(strip)];
const declarationIn = (outcome: Applied, path: string, name: string): NormNode =>
  outcome.changed
    .find((entry) => entry.path === path)!
    .file.nf.children.find((child) => child.atoms[0] === name)!;

describe("fillTemplate", () => {
  test("a root fill binds only the placement site's used bindings and keeps canonical props", () => {
    const placement = {
      kind: "jsx",
      path: templatePath("Selection"),
      parent: { kind: "component", path: templatePath("Selection"), name: "Selection" },
      placement: { kind: "last" },
    } as const;
    const result = filled(
      fill(
        table("ReadHeading"),
        { heading: { kind: "scope-binding", name: "heading" } },
        {
          site: templatePlacementSiteV1(PROJECT.files, placement),
        },
      ),
    );
    expect(result.covered).toBe(true);
    expect(result.props.map(({ name, value }) => [name, strip(value)])).toEqual([
      ["heading", ["Ident", "heading"]],
    ]);
    expect(find(result.declaration, (node) => node.kind === "PropRead").map(strip)).toEqual([
      ["PropRead", "heading"],
    ]);
    expect(placed([result], [placement]).verification).toBe("trusted");
    const existing = filled(
      fill(
        table("ReadHeadingProps"),
        { heading: { kind: "scope-binding", name: "heading" } },
        {
          site: templatePlacementSiteV1(PROJECT.files, placement),
        },
      ),
    );
    expect(placed([existing], [placement]).verification).toBe("trusted");
    expect(find(existing.declaration, (node) => node.kind === "PropRead").map(strip)).toEqual([
      ["PropRead", "label"],
      ["PropRead", "heading"],
    ]);
    const mutable = {
      ...placement,
      path: templatePath("MutableParent"),
      parent: { kind: "component", path: templatePath("MutableParent"), name: "MutableParent" },
    } as const;
    expect(
      fill(
        table("ReadHeading"),
        { heading: { kind: "scope-binding", name: "heading" } },
        {
          site: templatePlacementSiteV1(PROJECT.files, mutable),
        },
      ),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      binding: "heading",
    });
  });

  test("stateful children declare typed boundaries, including an inline grandchild's reads", () => {
    const read: TemplateFillValue = {
      kind: "child-template",
      table: table("ReadHeading"),
      fills: { heading: { kind: "scope-binding", name: "heading" } },
    };
    const child: TemplateFillValue = {
      kind: "child-template",
      table: table("Stateful"),
      fills: { body: read },
    };
    const result = filled(
      fill(table("Selection"), { detail: child }, { name: "ProjectsSelection" }),
    );
    expect(result.covered).toBe(true);
    expect(result.declarations.map(({ slot, name }) => ({ slot, name }))).toEqual([
      { slot: "detail", name: "ProjectsSelectionDetail" },
    ]);
    const declaration = result.declarations[0]!.declaration;
    expect(find(declaration, (current) => current.kind === "PropRead").map(strip)).toEqual([
      ["PropRead", "heading"],
    ]);
    expect(typeText(declaration.children[0]!.children[0]! as NormNode)).toBe("{ heading: string }");
    expect(
      attrs(
        find(
          result.declaration,
          (current) =>
            current.kind === "Element" && current.atoms[0] === result.declarations[0]!.name,
        )[0]!,
      ).map(strip),
    ).toEqual([["Attr", "heading", ["Ident", "heading"]]]);
    for (const placement of [
      { kind: "module", path: "app/screens/selection.tsx" },
      {
        kind: "jsx",
        path: "app/main.tsx",
        parent: { kind: "component", path: "app/main.tsx", name: "App" },
        placement: { kind: "last" },
      },
    ] as const) {
      const outcome = placed([result], [placement]);
      expect(outcome.verification).toBe("trusted");
      expect(outcome.changed[0]!.text).toContain(`function ${result.declarations[0]!.name}(`);
      expect(outcome.changed[0]!.text).not.toContain(
        `export function ${result.declarations[0]!.name}`,
      );
    }
  });

  test("declared grandchildren forward only the boundary bindings they read in pre-order", () => {
    const leaf: TemplateFillValue = {
      kind: "child-template",
      table: table("Stateful"),
      fills: {
        body: {
          kind: "child-template",
          table: table("ReadHeading"),
          fills: { heading: { kind: "scope-binding", name: "heading" } },
        },
      },
    };
    const result = filled(
      fill(table("Selection"), {
        detail: { kind: "child-template", table: table("Stateful"), fills: { body: leaf } },
      }),
    );
    expect(result.declarations.map(({ slot, name }) => ({ slot, name }))).toEqual([
      { slot: "detail", name: "SelectionDetail" },
      { slot: "detail/body", name: "SelectionDetailBody" },
    ]);
    const forwarded = find(
      result.declarations[0]!.declaration,
      (current) => current.kind === "Element" && current.atoms[0] === result.declarations[1]!.name,
    )[0]!;
    expect(attrs(forwarded).map(strip)).toEqual([["Attr", "heading", ["PropRead", "heading"]]]);
    expect(
      placed([result], [{ kind: "module", path: "app/screens/nested.tsx" }]).verification,
    ).toBe("trusted");
  });

  test("repeated declared children receive distinct readable names; derived names skip target and source collisions", () => {
    const child: TemplateFillValue = {
      kind: "child-template",
      table: table("Stateful"),
      fills: {
        body: {
          kind: "child-template",
          table: table("ReadHeading"),
          fills: { heading: { kind: "scope-binding", name: "heading" } },
        },
      },
    };
    const result = filled(
      fill(
        table("RepeatedChild"),
        { detail: child },
        { reservedNames: new Set(["RepeatedChild", "RepeatedChild2Detail"]) },
      ),
    );
    expect(result.name).toBe("RepeatedChild2");
    expect(result.declarations.map(({ key, use }) => ({ key, use }))).toEqual([
      { key: expect.stringMatching(/^c:[a-z2-7]{6}$/u), use: 0 },
      { key: result.declarations[0]!.key, use: 1 },
    ]);
    expect(new Set(result.declarations.map((row) => row.name)).size).toBe(2);
    expect(
      placed([result], [{ kind: "module", path: "app/screens/repeated-children.tsx" }])
        .verification,
    ).toBe("trusted");
    expect(
      fill(
        table("Selection"),
        { detail: child },
        { name: "AlreadyUsed", reservedNames: new Set(["AlreadyUsed"]) },
      ),
    ).toEqual({
      kind: "refused",
      code: "KST_EDIT_OPERATION_REFUSED",
      reason: "name-collision",
      name: "AlreadyUsed",
    });
  });

  test("nested repeated children keep distinct uses per key, and memberNames keeps names and modules", () => {
    const leaf: TemplateFillValue = {
      kind: "child-template",
      key: "c:leaf",
      table: table("Stateful"),
      fills: {
        body: {
          kind: "child-template",
          key: "c:read",
          table: table("ReadHeading"),
          fills: { heading: { kind: "scope-binding", name: "heading" } },
        },
      },
    };
    const child: TemplateFillValue = {
      kind: "child-template",
      key: "c:outer",
      table: table("Stateful"),
      fills: { body: leaf },
    };
    const result = filled(fill(table("RepeatedChild"), { detail: child }));
    expect(result.declarations.map(({ key, use }) => ({ key, use }))).toEqual([
      { key: "c:outer", use: 0 },
      { key: "c:leaf", use: 0 },
      { key: "c:outer", use: 1 },
      { key: "c:leaf", use: 1 },
    ]);
    const memberNames = result.declarations.map(({ key, use }, index) => ({
      key,
      use,
      name: `Renamed${index}`,
      path: `app/kept${index}.tsx`,
    }));
    const renamed = filled(
      fill(table("RepeatedChild"), result.fills, {
        memberNames,
        reservedNames: new Set(memberNames.map((row) => row.name)),
      }),
    );
    expect(
      renamed.declarations.map(({ key, use, name, path }) => ({ key, use, name, path })),
    ).toEqual(memberNames);
    expect(
      find(
        renamed.declaration,
        (node) => node.kind === "Element" && node.atoms[0].startsWith("Renamed"),
      ).map((node) => node.atoms[0]),
    ).toEqual(["Renamed0", "Renamed2"]);
  });

  test("a declared child's server site refuses an outer prop capture before placement", () => {
    const result = fill(table("Selection"), {
      detail: {
        kind: "child-template",
        table: table("ServerHeading"),
        fills: { heading: { kind: "scope-binding", name: "heading" } },
      },
    });
    expect(result).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "detail/heading",
      binding: "heading",
    });
  });

  test.each(["", ": string"])(
    "a child's own initializer binds the parent and keeps its local's name (%s)",
    (annotation) => {
      const path = "app/templates/InitializedHeading.tsx";
      const project = normalize([
        ...SOURCES,
        {
          path,
          source: `${HEADER}
export function InitializedHeading() {
  const heading${annotation} = hole<string>("heading", { kind: "scope-binding" });
  return <section data-heading={heading}>{hole<JSX.Element>("body")}</section>;
}
`,
        },
      ]);
      const prepared = prepareTemplate(
        project.files.find((file) => file.path === path)!,
        "InitializedHeading",
      );
      if (!prepared.ok) throw new Error(JSON.stringify(prepared));
      const result = filled(
        fill(table("Selection"), {
          detail: {
            kind: "child-template",
            table: prepared.table,
            fills: {
              heading: { kind: "scope-binding", name: "heading" },
              body: {
                kind: "child-template",
                table: table("ReadHeading"),
                fills: {
                  heading: { kind: "scope-binding", name: "heading" },
                },
              },
            },
          },
        }),
      );
      expect(result.covered).toBe(true);
      const child = result.declarations[0]!.declaration;
      const local = find(child, (current) => current.kind === "VarDecl")[0]!;
      expect(strip(local.children[2]!)).toEqual(["PropRead", "heading"]);
      // The local reads the parent through the props parameter, so nothing it shadows is read.
      expect(local.children[0]!.atoms[0]).toBe("heading");
      expect(
        content(
          find(child, (current) => current.kind === "Element" && current.atoms[0] === "span")[0]!,
        ).map(strip),
      ).toEqual([["Ident", "heading"]]);
      expect(
        placed([result], [{ kind: "module", path: "app/screens/initialized.tsx" }]).verification,
      ).toBe("trusted");
    },
  );

  test.each([
    'const other = hole<string>("heading", { kind: "scope-binding" }); const heading: string = "Child"; return <span data-other={other}>{heading}</span>;',
    'const heading: string = String(hole<string>("heading", { kind: "scope-binding" })); return <span>{heading}</span>;',
    'const load = async () => { "use server"; const heading: string = hole<string>("heading", { kind: "scope-binding" }); return heading; }; return <button onClick={() => load()}>Load</button>;',
  ])(
    "an initializer fill retains other-local shadowing and server capture refusals (%s)",
    (body) => {
      const path = "app/templates/ShadowedHeading.tsx";
      const project = normalize([
        ...SOURCES,
        { path, source: `${HEADER}\nexport function ShadowedHeading() { ${body} }\n` },
      ]);
      const prepared = prepareTemplate(
        project.files.find((file) => file.path === path)!,
        "ShadowedHeading",
      );
      if (!prepared.ok) throw new Error(JSON.stringify(prepared));
      expect(
        fill(table("Selection"), {
          detail: {
            kind: "child-template",
            table: prepared.table,
            fills: { heading: { kind: "scope-binding", name: "heading" } },
          },
        }),
      ).toMatchObject({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
        slot: "detail/heading",
        binding: "heading",
      });
    },
  );

  test("a reassigned boundary binding refuses instead of taking a stale render-time snapshot", () => {
    const child: TemplateFillValue = {
      kind: "child-template",
      table: table("Stateful"),
      fills: {
        body: {
          kind: "child-template",
          table: table("ReadHeading"),
          fills: { heading: { kind: "scope-binding", name: "heading" } },
        },
      },
    };
    expect(fill(table("MutableParent"), { detail: child })).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "detail",
      binding: "heading",
      reason: "a reassigned binding cannot be passed to a declared child",
    });
  });

  test("two instances of one template coexist in one module without collision", () => {
    const first = filled(fill(ROW_LIST, ROW_LIST_FILLS, { instanceKey: "a" }));
    const second = filled(
      fill(
        ROW_LIST,
        { ...ROW_LIST_FILLS, cell: cell("other") },
        { instanceKey: "b", reservedNames: new Set([first.name]) },
      ),
    );
    expect([first.name, second.name]).toEqual(["RowList", "RowList2"]);
    // Each declaration is its own scope, so both keep every private name.
    expect([first.privateNames, second.privateNames]).toEqual([{}, {}]);
    expect(first.covered && second.covered).toBe(true);

    const outcome = placed(
      [first, second],
      [
        { kind: "module", path: "app/screens/rows.tsx", export: "default" },
        { kind: "declaration", path: "app/screens/rows.tsx", export: "named" },
      ],
    );
    expect(outcome.verification).toBe("trusted");
    const text = outcome.changed[0]!.text;
    expect(text).toContain("export default function RowList(props:");
    expect(text).toContain("export function RowList2(props:");
    expect(text).toContain('import { listNames } from "../data";');
    expect(text).toContain('import { Badge } from "../badge";');
    expect(text).not.toContain("hole");
  });

  test("a child template's scope slot binds the parent's binding, not a same-named destination binding", () => {
    const result = filled(fill(ROW_LIST, ROW_LIST_FILLS, { instanceKey: "k1" }));
    // The child's `hole("row").name` is the parent's template binder read, merged into one PropRead.
    const reads = find(
      result.declaration,
      (current) => current.kind === "PropRead" && current.atoms[0] === "row",
    );
    expect(reads.map(strip)).toEqual([["PropRead", "row", "name"]]);
    expect(
      find(
        result.declaration,
        (current) => current.kind === "StrLit" && current.atoms[0] === "row tip",
      ),
    ).toHaveLength(1);

    // Placed next to App in app/main.tsx, which has a module-level `row`.
    const outcome = placed([result], [{ kind: "declaration", path: "app/main.tsx" }]);
    expect(outcome.verification).toBe("trusted");
    const text = outcome.changed[0]!.text;
    // The binder shadows the module's `row` only where nothing reads that `row`.
    expect(text).toContain("(row: {");
    expect(text).toContain("{row.name}");
    const instance = declarationIn(outcome, "app/main.tsx", "RowList");
    expect(
      find(instance, (current) => current.kind === "Ident" && current.atoms[0] === "row"),
    ).toEqual([]);
  });

  test("a missing required slot holds the instance; a child's missing slot is named under its parent slot", () => {
    const { label: _label, ...withoutLabel } = ROW_LIST_FILLS;
    expect(fill(ROW_LIST, withoutLabel)).toEqual({
      kind: "held",
      code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
      missing: ["label"],
    });
    const partialCell: TemplateFillValue = {
      kind: "child-template",
      table: NAME_CELL,
      fills: { tip: { kind: "literal", value: "t" } },
    };
    expect(fill(ROW_LIST, { ...ROW_LIST_FILLS, cell: partialCell })).toEqual({
      kind: "held",
      code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
      missing: ["cell/row"],
    });
  });

  test("a slot with when refuses KST_TEMPLATE_FILL_TYPE_MISMATCH under another value of its named slot", () => {
    const presentation = (value: string): TemplateFillValue => ({ kind: "literal", value });
    const columns: TemplateFillValue = { kind: "literal", value: "name" };
    filled(fill(SHOWN, { presentation: presentation("table"), columns }));
    filled(fill(SHOWN, { presentation: presentation("cards") }));
    expect(fill(SHOWN, { presentation: presentation("cards"), columns })).toEqual({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "columns",
      checker: "grammar",
      reason:
        'columns applies only when presentation is "table"; this fill\'s presentation is "cards"',
    });
    // Stored fills it excludes are dropped, also inside a carried-over child; requested ones stay.
    const shown = { presentation: presentation("cards"), columns };
    expect(templateStoredInertFillsDroppedV1(SHOWN, shown, (at) => at === "root/columns")).toEqual({
      presentation: presentation("cards"),
    });
    expect(templateStoredInertFillsDroppedV1(SHOWN, shown, () => false)).toEqual(shown);
    // A kept child's own carried slot, by its key; a slot given in the child stays.
    const kept = { kind: "child-template" as const, key: "c:kept", table: SHOWN, fills: shown };
    expect(
      templateStoredInertFillsDroppedV1(ROW_LIST, { cell: kept }, (at) => at === "c:kept/columns"),
    ).toEqual({ cell: { ...kept, fills: { presentation: presentation("cards") } } });
    expect(
      templateStoredInertFillsDroppedV1(
        ROW_LIST,
        { cell: { kind: "child-template", table: SHOWN, fills: shown } },
        (at) => at === "root/cell",
      ),
    ).toEqual({
      cell: {
        kind: "child-template",
        table: SHOWN,
        fills: { presentation: presentation("cards") },
      },
    });
    // A required named slot left unfilled holds; a value outside its type refuses at that slot.
    expect(fill(SHOWN, { columns })).toMatchObject({ kind: "held", missing: ["presentation"] });
    expect(fill(SHOWN, { presentation: presentation("grid"), columns })).toMatchObject({
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "presentation",
    });
  });

  test("an instance name that is reserved or no identifier refuses KST_TEMPLATE_FILL_TYPE_MISMATCH, naming a name that works", () => {
    const presentation: TemplateFillValue = { kind: "literal", value: "table" };
    const reason = (name: string) => {
      const result = fill(SHOWN, { presentation }, { name });
      if (result.kind !== "refused") throw new Error(`expected a refusal, got ${result.kind}`);
      expect(result).toMatchObject({ code: "KST_TEMPLATE_FILL_TYPE_MISMATCH", slot: "name" });
      return (result as { reason: string }).reason;
    };
    expect(reason("class")).toBe(
      '"class" is reserved in JavaScript, so it cannot name a declaration. Use another name, such as "classItem", or one that says what it holds',
    );
    // A name with other than ASCII gets no suggestion: its words would lose letters.
    expect(reason("café")).toBe(
      '"café" is not a JavaScript identifier: use only ASCII letters, digits, _ and $, not starting with a digit',
    );
    expect(reason("my list")).toBe(
      '"my list" is not a JavaScript identifier: use only ASCII letters, digits, _ and $, not starting with a digit, such as "myList"',
    );
    expect(reason("2-day")).toContain('such as "_2Day"');
    // Each name it suggests fills.
    for (const name of ["classItem", "myList", "_2Day"])
      filled(fill(SHOWN, { presentation }, { name }));
  });

  test("optional prop and child slots are dropped when omitted and placed when filled", () => {
    const omitted = filled(fill(ROW_LIST, ROW_LIST_FILLS));
    const section = find(
      omitted.declaration,
      (current) => current.kind === "Element" && current.atoms[0] === "section",
    )[0]!;
    expect(attrs(section).map((attr) => attr.atoms[0])).toEqual(["title", "data-label"]);
    expect(content(section).filter((child) => child.kind === "StrLit")).toEqual([]);

    const present = filled(
      fill(ROW_LIST, {
        ...ROW_LIST_FILLS,
        subtitle: { kind: "literal", value: "sub" },
        intro: { kind: "literal", value: "Intro <text> {braces}" },
      }),
    );
    const full = find(
      present.declaration,
      (current) => current.kind === "Element" && current.atoms[0] === "section",
    )[0]!;
    expect(attrs(full).map(strip)).toContainEqual(["Attr", "data-sub", ["StrLit", "sub"]]);
    // A filled string child is JSX text.
    expect(
      content(full)
        .filter((child) => child.kind === "JsxText")
        .map(strip),
    ).toEqual([["JsxText", "Intro <text> {braces}"]]);
    for (const [index, entry] of [omitted, present].entries()) {
      expect(
        placed([entry], [{ kind: "module", path: `app/screens/optional${index}.tsx` }])
          .verification,
      ).toBe("trusted");
    }
  });

  test("optional expressions fold nullish defaults into canonical declarations on the trusted path", () => {
    const path = "app/templates/Defaults.tsx";
    const source = `${HEADER}
export function Defaults() {
  const title = hole<string>("title", { required: false }) ?? "Untitled";
  const keep = hole<(row: { name: string }) => boolean>("filter", { required: false }) ?? ((row: { name: string }) => row.name !== "");
  return <p title={title}>{String(keep)}</p>;
}
`;
    const project = normalize([...SOURCES, { path, source }]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "Defaults",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const variants: Readonly<Record<string, TemplateFillValue>>[] = [
      {},
      { title: { kind: "literal", value: "Named" } },
    ];
    for (const fills of variants) {
      const result = filled(fill(prepared.table, fills));
      expect(result.covered).toBe(true);
      const outcome = placed([result], [{ kind: "module", path: "app/screens/defaults.tsx" }]);
      expect(outcome.verification).toBe("trusted");
      expect(outcome.changed[0]!.text).not.toContain("??");
      expect(outcome.changed[0]!.text).toContain(
        fills.title === undefined ? '"Untitled"' : '"Named"',
      );
      expect(outcome.changed[0]!.text).toContain(
        'const keep = (row: { name: string }) => row.name !== "";',
      );
    }
  });

  test("a string child, filled or defaulted, is JSX text unless it is empty or beside other text", () => {
    const path = "app/templates/Labels.tsx";
    const source = `${HEADER}
export function Labels() {
  return (
    <div>
      <button>{hole<string>("label", { required: false }) ?? "Create"}</button>
      <span>Count: {hole<string>("count")}</span>
      <i>{hole<string>("empty", { required: false }) ?? ""}</i>
    </div>
  );
}
`;
    const project = normalize([...SOURCES, { path, source }]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "Labels",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    for (const label of [undefined, "Fish & <chips> {x}"]) {
      const result = filled(
        fill(prepared.table, {
          count: { kind: "literal", value: "7" },
          ...(label === undefined ? {} : { label: { kind: "literal", value: label } }),
        }),
      );
      const outcome = placed([result], [{ kind: "module", path: "app/screens/labels.tsx" }]);
      const root = outcome.changed[0]!.file.nf;
      const contentOf = (tag: string) =>
        find(root, (node) => Element.is(node) && node.atoms[0] === tag)[0]!
          .children.slice(3)
          .map((child) => [child.kind, ...child.atoms]);
      expect(contentOf("button")).toEqual([["JsxText", label ?? "Create"]]);
      expect(contentOf("span")).toEqual([
        ["JsxText", "Count: "],
        ["StrLit", "7"],
      ]);
      expect(contentOf("i")).toEqual([["StrLit", ""]]);
      expect(outcome.changed[0]!.text).not.toContain(`{"${label ?? "Create"}"}`);
    }
  });

  test("a literal left side of && folds: undefined, null, false and an empty string keep it, a non-empty string or true the right side; an undefined child goes unless text sits on both sides", () => {
    const path = "app/templates/Guards.tsx";
    const source = `${HEADER}
export function Guards() {
  return (
    <div>
      <section>{hole<string>("note", { required: false }) && <p>{hole<string>("note", { required: false })}</p>}</section>
      <span>Hi {hole<string>("mid", { required: false }) && <b>x</b>} there</span>
      <i>{hole<boolean | null>("flag", { required: false }) && <b>on</b>}</i>
      <u>{hole<number>("count", { required: false }) && <b>n</b>}</u>
    </div>
  );
}
`;
    const project = normalize([...SOURCES, { path, source }]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "Guards",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const text = (fills: Readonly<Record<string, TemplateFillValue>>) =>
      placed(
        [filled(fill(prepared.table, fills))],
        [{ kind: "module", path: "app/screens/guards.tsx" }],
      ).changed[0]!;
    /** The module text with each whitespace run as one space. */
    const flat = (fills: Readonly<Record<string, TemplateFillValue>>) =>
      text(fills).text.replaceAll(/\s+/gu, " ");
    const contentOf = (root: ReturnType<typeof text>["file"]["nf"], tag: string) =>
      find(root, (node) => Element.is(node) && node.atoms[0] === tag)[0]!
        .children.slice(3)
        .map((child) => child.kind);
    // Unfilled: the guarded elements go, and the guard between two text runs stays as undefined.
    const empty = text({});
    expect(contentOf(empty.file.nf, "section")).toEqual([]);
    expect(contentOf(empty.file.nf, "i")).toEqual([]);
    expect(flat({})).toContain("<span> Hi {undefined} there </span>");
    // A number is no literal the fold reads: `0 && …` renders 0, so it stays.
    expect(flat({ count: { kind: "literal", value: 0 } })).toContain("{0 && <b> n </b>}");
    // Filled: a non-empty string or true keeps the element; null and false keep themselves.
    const given = flat({
      note: { kind: "literal", value: "Read me" },
      mid: { kind: "literal", value: "y" },
      flag: { kind: "literal", value: true },
    });
    expect(given).toContain("<section> <p> Read me </p> </section>");
    expect(given).toContain("Hi <b> x </b> there");
    expect(given).toContain("<i> <b> on </b> </i>");
    expect(given).not.toContain("&&");
    for (const value of [null, false])
      expect(flat({ flag: { kind: "literal", value } })).toContain(`<i> {${String(value)}} </i>`);
    // An empty string keeps itself: TypeScript refuses `"" && …` as always falsy (TS2873).
    expect(flat({ note: { kind: "literal", value: "" } })).toContain('<section> {""} </section>');
  });

  test("a fill folds what its literal fills decide: known tests take their branch, strings of literals are strings, empty spreads go, then unread constants and imports; a where outside a karst/db call keeps its entries", () => {
    const path = "app/templates/Decided.tsx";
    const source = `${HEADER}
import { listNames } from "../data";
export function Decided() {
  const owner = hole<string>("owner", { required: false });
  const names = owner === undefined ? null : listNames();
  const descending = hole<boolean>("descending", { required: false }) ?? false;
  const direction: "asc" | "desc" = descending ? "desc" : "asc";
  const record = hole<string>("record");
  const stamped = owner === undefined ? record : \`\${record}:\${owner}\`;
  const scoped = [{}, owner === undefined || names === null ? {} : { [owner]: { equals: names.length } }];
  const query = { where: { and: [...scoped, { done: { equals: false } }] } as {} };
  const total = { where: { and: scoped } };
  return (
    <p
      title={\`Set \${hole<string>("field")} to \${JSON.stringify(hole<string>("value"))} in \${String(record)}\`}
      data-d={direction}
      data-s={stamped}
      data-q={JSON.stringify([query, total])}
      data-o={{ ...(owner === undefined ? {} : { owner }), kind: "x" }}
    >
      {owner === undefined ? undefined : <b>{owner}</b>}
    </p>
  );
}
`;
    const project = normalize([...SOURCES, { path, source }]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "Decided",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const base = {
      record: { kind: "literal", value: "r1" },
      field: { kind: "literal", value: "status" },
      value: { kind: "literal", value: "done" },
    } as const;
    const text = (fills: Readonly<Record<string, TemplateFillValue>>) =>
      placed(
        [filled(fill(prepared.table, fills))],
        [{ kind: "module", path: "app/screens/decided.tsx" }],
      ).changed[0]!.text.replaceAll(/\s+/gu, " ");
    const folded = text(base);
    expect(folded).toContain('const direction: "asc" | "desc" = "asc";');
    expect(folded).toContain('const record = "r1" as string;');
    // Not a karst/db call's options: the `{}` entries are data and stay.
    expect(folded).toContain("const scoped = [{}, {}];");
    expect(folded).toContain(
      "const query = { where: { and: [...scoped, { done: { equals: false } }] } as {} };",
    );
    expect(folded).toContain("const total = { where: { and: scoped } };");
    expect(folded).toContain('title="Set status to &quot;done&quot; in r1"');
    // `record` is the only binder of its name, so the alias reads it directly.
    expect(folded).toContain("data-s={record}");
    expect(folded).toContain('data-o={{ kind: "x" }}');
    for (const gone of ["owner", "names", "descending", "stamped", "listNames", "...{}"])
      expect(folded).not.toContain(gone);
    expect(folded).not.toMatch(/\?|&&|\|\||`|String\(|JSON\.stringify\("/u);
    // Filled, the same template keeps every branch a fill now reaches.
    const owned = text({
      ...base,
      owner: { kind: "literal", value: "ownerId" },
      descending: { kind: "literal", value: true },
    });
    expect(owned).toContain('const owner = "ownerId";');
    expect(owned).toContain("const names = listNames();");
    expect(owned).toContain('import { listNames } from "../data";');
    expect(owned).toContain('const direction: "asc" | "desc" = "desc";');
    // Both parts are known: the template literal is the string they build.
    expect(owned).toContain('const stamped = "r1:ownerId";');
    expect(owned).toContain(
      "const scoped = [{}, names === null ? {} : { [owner]: { equals: names.length } }];",
    );
    expect(owned).toContain("and: [...scoped, { done: { equals: false } }]");
    expect(owned).toContain("{ where: { and: scoped } }");
    expect(owned).toContain('data-o={{ ...{ owner: owner }, kind: "x" }}');
    expect(owned).toContain("<b> {owner} </b>");
  });

  test("a fold that removes a branch reading withLiveRefresh keeps its import while a kept query declaration wraps with it", () => {
    const path = "app/templates/LiveBranch.tsx";
    const source = `${HEADER}
import { query } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
export function LiveBranch() {
  const owner = hole<string>("owner", { required: false });
  const byOwner =
    owner === undefined
      ? undefined
      : withLiveRefresh(query(async (value: string) => { "use server"; return value; }, "by-owner"));
  const load = withLiveRefresh(query(async () => { "use server"; return 1; }, "load"));
  return <p data-l={load} data-o={byOwner === undefined ? "none" : "owner"} />;
}
`;
    const project = normalize([...SOURCES, { path, source }]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "LiveBranch",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const text = placed(
      [filled(fill(prepared.table, {}))],
      [{ kind: "module", path: "app/screens/live-branch.tsx" }],
    ).changed[0]!.text;
    expect(text).not.toContain("by-owner");
    expect(text).toContain("const load = withLiveRefresh(query(");
    expect(text).toMatch(/import \{ withLiveRefresh \} from "karst\/reactive-data";/u);
  });

  test("a fold that removes a branch reading withOptimism keeps its import while a kept action declaration wraps with it", () => {
    const path = "app/templates/OptimisticBranch.tsx";
    const source = `${HEADER}
import { action } from "@solidjs/router";
import { withOptimism } from "karst/reactive-data";
export function OptimisticBranch() {
  const owner = hole<string>("owner", { required: false });
  const byOwner =
    owner === undefined
      ? undefined
      : withOptimism(action(async (value: string) => { "use server"; return value; }, "by-owner"), { updates: [] });
  const save = withOptimism(action(async () => { "use server"; return 1; }, "save"), { updates: [] });
  return <p data-s={save} data-o={byOwner === undefined ? "none" : "owner"} />;
}
`;
    const project = normalize([...SOURCES, { path, source }]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "OptimisticBranch",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const text = placed(
      [filled(fill(prepared.table, {}))],
      [{ kind: "module", path: "app/screens/optimistic-branch.tsx" }],
    ).changed[0]!.text;
    expect(text).not.toContain("by-owner");
    expect(text).toContain("const save = withOptimism(action(");
    expect(text).toMatch(/import \{ withOptimism \} from "karst\/reactive-data";/u);
  });

  test("a fill's fold keeps a component alias a JSX tag reads, and folds a comparison of known values to its boolean", () => {
    const path = "app/templates/Aliased.tsx";
    const source = `${HEADER}
export function Aliased() {
  const render = () => <b>x</b>;
  const Render = render;
  const grid = hole<boolean>("grid", { required: false }) ?? false;
  const mode = grid ? "grid" : "list";
  return <p title={hole<string>("t")} data-g={mode === "grid"}><Render /></p>;
}
`;
    const project = normalize([...SOURCES, { path, source }]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "Aliased",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const text = placed(
      [filled(fill(prepared.table, { t: { kind: "literal", value: "x" } }))],
      [{ kind: "module", path: "app/screens/aliased.tsx" }],
    ).changed[0]!.text.replaceAll(/\s+/gu, " ");
    // `<render />` would be an intrinsic element.
    expect(text).toContain("const Render = render;");
    expect(text).toContain("<Render />");
    // `mode` is "list", so `mode === "grid"` would compare disjoint literal types (TS2367).
    expect(text).toContain("data-g={false}");
    expect(text).not.toContain("mode");
  });

  test("a fill's fold keeps the type a remaining switch or comparison reads: a known test that would narrow it to one branch's literal stays", () => {
    const path = "app/templates/Compared.tsx";
    const source = `${HEADER}
export function Compared() {
  const grid = hole<boolean>("grid", { required: false }) ?? false;
  const mode = grid ? "grid" : "list";
  const icon = () => {
    switch (mode) {
      case "grid":
        return "G";
      default:
        return "L";
    }
  };
  const inline = () => {
    switch (grid ? "grid" : "list") {
      case "grid":
        return 1;
      default:
        return 0;
    }
  };
  const isGrid = mode === "grid";
  const flag = () => {
    switch (isGrid) {
      case true:
        return "y";
      default:
        return "n";
    }
  };
  const measured: number = Math.round(1.5);
  const size = grid ? 2 : "auto";
  const other = grid ? 3 : "none";
  const aggregate = hole<"count" | "sum" | "average">("aggregate");
  const total = aggregate === "sum" ? 1 : aggregate === "average" ? 2 : "n/a";
  const wide = hole<boolean>("wide", { required: false }) ?? false;
  const shown = wide ? "all" : "some";
  return (
    <p
      title={hole<string>("t")}
      data-i={icon()}
      data-n={inline()}
      data-f={flag()}
      data-w={measured === size}
      data-d={grid && measured === other}
      data-a={total === measured}
      data-s={shown === "all"}
    />
  );
}
`;
    const project = normalize([...SOURCES, { path, source }]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "Compared",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const text = placed(
      [
        filled(
          fill(prepared.table, {
            t: { kind: "literal", value: "x" },
            aggregate: { kind: "literal", value: "count" },
          }),
        ),
      ],
      [{ kind: "module", path: "app/screens/compared.tsx" }],
    ).changed[0]!.text;
    // Folded, `mode` is "list", `isGrid` false and `size` "auto": TS2678 at each `case "grid":`
    // and `case true:`, TS2367 at `measured === size`.
    expect(typeErrors(text)).toEqual([]);
    const flat = text.replaceAll(/\s+/gu, " ");
    expect(flat).toContain("const grid = false;");
    expect(flat).toContain('const mode = grid ? "grid" : "list";');
    expect(flat).toContain('switch (grid ? "grid" : "list")');
    expect(flat).toContain('const isGrid = mode === "grid";');
    expect(flat).toContain('const size = grid ? 2 : "auto";');
    // A kept rewrite still folds its comparisons of known values: `"count" === "sum"` is TS2367.
    expect(flat).toContain('const total = false ? 1 : false ? 2 : "n/a";');
    expect(flat).not.toContain("aggregate");
    // No switch or open comparison reads `shown`: its comparison folds, and `wide` goes. The
    // comparison with `other` is in the side `grid &&` drops, so `other` folds and goes too.
    expect(flat).toContain("data-s={false}");
    expect(flat).toContain("data-d={false}");
    expect(flat).not.toMatch(/wide|shown|other/u);
  });

  test("a fill's fold keeps an alias const whose target shares its name with another binder: an inner binding of that name would capture the renamed reads", () => {
    const path = "app/templates/Captured.tsx";
    const source = `${HEADER}
import { listNames } from "../data";
export function Captured() {
  const rows = listNames();
  const list = rows;
  const count = (rows: string[]) => list.length + rows.length;
  const each = ["x"].map((rows) => list.concat(rows));
  return <p title={hole<string>("t")} data-c={count(["y"])} data-e={each}>{rows}</p>;
}
`;
    const project = normalize([...SOURCES, { path, source }]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "Captured",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const text = placed(
      [filled(fill(prepared.table, { t: { kind: "literal", value: "x" } }))],
      [{ kind: "module", path: "app/screens/captured.tsx" }],
    ).changed[0]!.text.replaceAll(/\s+/gu, " ");
    expect(text).toContain("const list = rows;");
    expect(text).toContain("list.length + rows.length");
    expect(text).toContain("list.concat(rows)");
  });

  test("a fill's fold keeps an alias whose target's name an inline child's binder or an expression fill's binder also has: either would capture the renamed reads", () => {
    const parent = `${HEADER}
import { listNames } from "../data";
export function AliasHost() {
  const rows: string[] = listNames();
  const list = hole<string[]>("L", { kind: "scope-binding" });
  return <div title={hole<string>("t")} data-r={rows} data-f={hole<(rows: string[]) => number>("f", { required: false })}>{hole<JSX.Element>("body", { required: false })}</div>;
}
`;
    const mapped = `${HEADER}
export function MappedRows() {
  return <ul data-m={[["q"]].map((rows: string[]) => hole<string[]>("v", { kind: "scope-binding" }).length + rows.length)} />;
}
`;
    const each = `${HEADER}
export function EachRows() {
  return <ul><For each={[["q"]]}>{(rows: string[]) => <li data-a={hole<string[]>("v", { kind: "scope-binding" }).length} data-b={rows.length} />}</For></ul>;
}
`;
    const project = normalize([
      ...SOURCES,
      { path: "app/templates/AliasHost.tsx", source: parent },
      { path: "app/templates/MappedRows.tsx", source: mapped },
      { path: "app/templates/EachRows.tsx", source: each },
    ]);
    const tableOf = (name: string) => {
      const prepared = prepareTemplate(
        project.files.find((file) => file.path === `app/templates/${name}.tsx`)!,
        name,
      );
      if (!prepared.ok) throw new Error(JSON.stringify(prepared));
      return prepared.table;
    };
    const base = {
      L: { kind: "scope-binding", name: "rows" },
      t: { kind: "literal", value: "x" },
    } as const;
    const text = (fills: Readonly<Record<string, TemplateFillValue>>) =>
      placed(
        [filled(fill(tableOf("AliasHost"), { ...base, ...fills }))],
        [{ kind: "module", path: "app/screens/alias-host.tsx" }],
      ).changed[0]!.text.replaceAll(/\s+/gu, " ");
    for (const child of ["MappedRows", "EachRows"]) {
      const printed = text({
        body: {
          kind: "child-template",
          table: tableOf(child),
          fills: { v: { kind: "scope-binding", name: "list" } },
        },
      });
      expect(printed, child).toContain("const list = rows;");
      expect(printed, child).toMatch(/list\.length/u);
    }
    const lowered = lowerTemplateExpressionSourceV1(
      "(rows: string[]) => list.length + rows.length",
    );
    if (!lowered.ok) throw new Error(lowered.reason);
    const printed = text({ f: { kind: "expression", nf: lowered.nf } });
    expect(printed).toContain("const list = rows;");
    expect(printed).toContain("(rows: string[]) => list.length + rows.length");
  });

  test("a renamed alias read blocks its target's final name for every binder around it: a retained or reserved name never lets an inline child's binder of another template name capture it", () => {
    const parent = `${HEADER}
import { listNames } from "../data";
export function AliasFinal() {
  const rows: string[] = listNames();
  const list = hole<string[]>("L", { kind: "scope-binding" });
  return <div title={hole<string>("t")} data-r={rows}>{hole<JSX.Element>("body", { required: false })}</div>;
}
`;
    const child = `${HEADER}
export function PairRows() {
  return <ul data-m={[["q"]].map((x: string[]) => [hole<string[]>("v", { kind: "scope-binding" }), x])} />;
}
`;
    const ownAlias = `${HEADER}
export function OwnAlias() {
  return <ul data-m={(() => { const list = hole<string[]>("v", { kind: "scope-binding" }); return [["q"]].map((x: string[]) => [list, x]); })()} />;
}
`;
    const project = normalize([
      ...SOURCES,
      { path: "app/templates/AliasFinal.tsx", source: parent },
      { path: "app/templates/PairRows.tsx", source: child },
      { path: "app/templates/OwnAlias.tsx", source: ownAlias },
    ]);
    const tableOf = (name: string) => {
      const prepared = prepareTemplate(
        project.files.find((file) => file.path === `app/templates/${name}.tsx`)!,
        name,
      );
      if (!prepared.ok) throw new Error(JSON.stringify(prepared));
      return prepared.table;
    };
    const fills = (read: string): Readonly<Record<string, TemplateFillValue>> => ({
      L: { kind: "scope-binding", name: "rows" },
      t: { kind: "literal", value: "x" },
      body: {
        kind: "child-template",
        key: "c:picked",
        table: tableOf("PairRows"),
        fills: { v: { kind: "scope-binding", name: read } },
      },
    });
    const text = (read: string, options: Partial<TemplateFillOptions>) =>
      placed(
        [filled(fill(tableOf("AliasFinal"), fills(read), { modules: project.files, ...options }))],
        [{ kind: "module", path: "app/screens/alias-final.tsx" }],
      ).changed[0]!.text.replaceAll(/\s+/gu, " ");
    // Both binders retained as `y`: the parent's `rows` keeps it, so the child's `x` may not.
    const retained = text("list", {
      privateNames: { "root/0": { rows: "y" }, "c:picked/0": { x: "y" } },
    });
    expect(retained).toContain("const y: string[] = listNames();");
    expect(retained).not.toMatch(/\(y: string\[\]\) => \[y, y\]/u);
    expect(retained).toMatch(/\((\w+): string\[\]\) => \[y, \1\]/u);
    // The control reads `rows` itself, no alias: the same names come out.
    const control = text("rows", {
      privateNames: { "root/0": { rows: "y" }, "c:picked/0": { x: "y" } },
    });
    expect(control.match(/\((\w+): string\[\]\) => \[y, \1\]/u)?.[1]).toBe(
      retained.match(/\((\w+): string\[\]\) => \[y, \1\]/u)?.[1],
    );
    // A reserved `rows` moves the parent's binder to `rows2`, which the child's retained `x` may not take.
    const reserved = text("list", {
      reservedNames: new Set(["rows"]),
      privateNames: { "c:picked/0": { x: "rows2" } },
    });
    expect(reserved).toContain("const rows2: string[] = listNames();");
    expect(reserved).not.toMatch(/\(rows2: string\[\]\) => \[rows2, rows2\]/u);
    expect(reserved).toMatch(/\((\w+): string\[\]\) => \[rows2, \1\]/u);
    // The alias in the child's own block: its renamed reads sit under the child's `x`, the fill
    // (`const list = rows`) does not.
    const own = (key: string, options: Partial<TemplateFillOptions>) =>
      placed(
        [
          filled(
            fill(
              tableOf("AliasFinal"),
              {
                L: { kind: "scope-binding", name: "rows" },
                t: { kind: "literal", value: "x" },
                body: {
                  kind: "child-template",
                  key,
                  table: tableOf("OwnAlias"),
                  fills: { v: { kind: "scope-binding", name: "rows" } },
                },
              },
              { modules: project.files, ...options },
            ),
          ),
        ],
        [{ kind: "module", path: "app/screens/own-alias.tsx" }],
      ).changed[0]!.text.replaceAll(/\s+/gu, " ");
    const ownRetained = own("c:own", {
      privateNames: { "root/0": { rows: "y" }, "c:own/0": { x: "y" } },
    });
    expect(ownRetained).toContain("const y: string[] = listNames();");
    expect(ownRetained).not.toMatch(/\(y: string\[\]\) => \[y, y\]/u);
    expect(ownRetained).toMatch(/\((\w+): string\[\]\) => \[y, \1\]/u);
    const ownReserved = own("c:own", {
      reservedNames: new Set(["rows"]),
      privateNames: { "c:own/0": { x: "rows2" } },
    });
    expect(ownReserved).not.toMatch(/\(rows2: string\[\]\) => \[rows2, rows2\]/u);
    expect(ownReserved).toMatch(/\((\w+): string\[\]\) => \[rows2, \1\]/u);
  });

  test("a fill's fold leaves a tagged template's literal alone: a known part stays a substitution, so the tag still receives it as a value", () => {
    const path = "app/templates/Tagged.tsx";
    const source = `${HEADER}
export function Tagged() {
  return <button onClick={() => (async () => {
    "use server";
    const tag = (parts: TemplateStringsArray, ...values: unknown[]) => parts.join("?") + values.length;
    const a = hole<string>("a");
    const r = String(Date.now());
    return [tag\`x\${a}y\${r}z\`, tag\`x\${a}y\`];
  })()}>Go</button>;
}
`;
    const project = normalize([...SOURCES, { path, source }]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "Tagged",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const text = placed(
      [filled(fill(prepared.table, { a: { kind: "literal", value: "A" } }))],
      [{ kind: "module", path: "app/screens/tagged.tsx" }],
    ).changed[0]!.text.replaceAll(/\s+/gu, " ");
    expect(text).toContain("tag`x${a}y${r}z`");
    expect(text).toContain("tag`x${a}y`");
  });

  test("a fill's fold keeps an alias of the component's props: a renamed `p.a` would be a member read of props, which placement refuses", () => {
    const path = "app/templates/PropsAlias.tsx";
    const source = `${HEADER}
export function PropsAlias(props: { a: string }) {
  const p = props;
  return <div title={p.a} data-x={hole<string>("t")} />;
}
`;
    const project = normalize([...SOURCES, { path, source }]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "PropsAlias",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const text = placed(
      [filled(fill(prepared.table, { t: { kind: "literal", value: "x" } }))],
      [{ kind: "module", path: "app/screens/props-alias.tsx" }],
    ).changed[0]!.text.replaceAll(/\s+/gu, " ");
    expect(text).toContain("const p = props;");
    expect(text).toContain("title={p.a}");
  });

  test("a fill's fold reads an alias of a known binder as known, so one pass folds what a second would", () => {
    const path = "app/templates/Relayed.tsx";
    const source = `${HEADER}
export function Relayed() {
  const typed: "a" | "b" = hole<"a" | "b">("k");
  const t2 = typed;
  return <p data-t={typed} data-x={t2 === "b"} />;
}
`;
    const project = normalize([...SOURCES, { path, source }]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "Relayed",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const text = placed(
      [filled(fill(prepared.table, { k: { kind: "literal", value: "a" } }))],
      [{ kind: "module", path: "app/screens/relayed.tsx" }],
    ).changed[0]!.text.replaceAll(/\s+/gu, " ");
    expect(text).toContain("data-x={false}");
    expect(text).not.toContain("t2");
  });

  // templates-first.tool-library.1 (2026-11-27): CreateLinkedRecordAction with its optional
  // totalField left out printed `if (false) { … [total] … }`, and the gate refused the unreachable
  // block's reads of `const total = undefined` (TS2538, TS2464) as Karst's type error.
  test("a fill's fold removes an if statement its literal fills decide is false, or keeps only its else block; a true test stays", () => {
    const path = "app/templates/IfGuarded.tsx";
    const source = `${HEADER}
export function IfGuarded() {
  const run = async (row: Readonly<Record<string, unknown>>) => {
    const total = hole<string>("total", { required: false });
    if (total !== undefined) {
      const capacity = row[total];
      if (typeof capacity !== "number") return false;
    }
    if (total === undefined) {
      return true;
    } else {
      return row[total] === 0;
    }
  };
  return <button onClick={() => void run({})} />;
}
`;
    const project = normalize([...SOURCES, { path, source }]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "IfGuarded",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const text = (fills: Readonly<Record<string, TemplateFillValue>>) =>
      placed(
        [filled(fill(prepared.table, fills))],
        [{ kind: "module", path: "app/screens/if-guarded.tsx" }],
      ).changed[0]!.text;
    const omitted = text({});
    expect(typeErrors(omitted)).toEqual([]);
    expect(omitted.replaceAll(/\s+/gu, " ")).toContain(
      "const run = async (row: Readonly<Record<string, unknown>>) => { { return true; } };",
    );
    expect(omitted).not.toContain("total");
    const given = text({ total: { kind: "literal", value: "capacity" } });
    expect(typeErrors(given)).toEqual([]);
    expect(given.replaceAll(/\s+/gu, " ")).toContain(
      'if (true) { const capacity = row[total]; if (typeof capacity !== "number") { return false; } } { return row[total] === 0; }',
    );
  });

  test("nullish folding keeps an evaluated fallback and skips it for non-null primitives", () => {
    const path = "app/templates/PrimitiveDefaults.tsx";
    const project = normalize([
      ...SOURCES,
      {
        path,
        source: `${HEADER}
export function PrimitiveDefaults() {
  const text = hole<string | null>("text", { required: false }) ?? String(Date.now());
  const count = hole<number>("count", { required: false }) ?? Date.now();
  const flag = hole<boolean>("flag", { required: false }) ?? Boolean(Date.now());
  return <p data-count={count} data-flag={flag}>{text}</p>;
}
`,
      },
    ]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "PrimitiveDefaults",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const absent = filled(fill(prepared.table, { text: { kind: "literal", value: null } }));
    const absentText = placed([absent], [{ kind: "module", path: "app/screens/absent.tsx" }])
      .changed[0]!.text;
    expect(absentText).not.toContain("??");
    expect(absentText.match(/Date.now\(\)/gu)).toHaveLength(3);
    const present = filled(
      fill(prepared.table, {
        text: { kind: "literal", value: "" },
        count: { kind: "literal", value: 0 },
        flag: { kind: "literal", value: false },
      }),
    );
    const presentText = placed([present], [{ kind: "module", path: "app/screens/present.tsx" }])
      .changed[0]!.text;
    expect(presentText).not.toContain("Date.now");
    expect(presentText).toContain('const text = "" as string;');
    expect(presentText).toContain("const count = 0 as number;");
    expect(presentText).toContain("const flag = false as boolean;");
  });

  test("nullish folding keeps object and array literal effects and spreads, and drops their defaults", () => {
    const path = "app/templates/StructuredDefaults.tsx";
    const project = normalize([
      ...SOURCES,
      {
        path,
        source: `${HEADER}
export function StructuredDefaults() {
  const value = hole<string>("value", { required: false }) ?? "default";
  const object = { value: Date.now(), nested: hole<string>("nested", { required: false }) ?? "inner", ...{ kept: true } } ?? { value: Math.random(), ...{ dropped: true } };
  const array = [Date.now(), ...[1]] ?? [Math.random(), ...[2]];
  return <p>{value}{object.value}{array[0]}</p>;
}
`,
      },
    ]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "StructuredDefaults",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const result = filled(fill(prepared.table, { value: { kind: "literal", value: "set" } }));
    const outcome = placed(
      [result],
      [{ kind: "module", path: "app/screens/structured-defaults.tsx" }],
    );
    expect(outcome.verification).toBe("trusted");
    const text = outcome.changed[0]!.text;
    expect(text).not.toContain("??");
    expect(text.match(/Date.now\(\)/gu)).toHaveLength(2);
    expect(text).not.toContain("Math.random()");
    expect(text.match(/\.\.\./gu)).toHaveLength(2);
    expect(text).toContain("kept");
    expect(text).toContain("inner");
    expect(text).not.toContain("dropped");
  });

  // KST_SERVER_FUNCTION_INVALID: a server function reading a component local cannot run on the
  // server. The fill offers no such binding at a server slot, and the covered path's validation
  // refuses one a trusted operation would write, as normalization does.
  test("a server slot never takes a component local; validation refuses the capture (KST_SERVER_FUNCTION_INVALID)", () => {
    const path = "app/templates/LocalServer.tsx";
    const source = `${HEADER}
export function LocalServer() {
  const label: string = "x";
  const load = async () => { "use server"; return hole<string>("value"); };
  return <button data-label={label} onClick={() => load()}>Go</button>;
}
`;
    const project = normalize([...SOURCES, { path, source }]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "LocalServer",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    expect(
      fill(prepared.table, { value: { kind: "expression", nf: ident("label") } }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "value",
      binding: "label",
    });
    const result = filled(fill(prepared.table, { value: { kind: "literal", value: "fixed" } }));
    expect(result.covered).toBe(true);
    const outcome = placed([result], [{ kind: "module", path: "app/screens/local.tsx" }]);
    expect(outcome.verification).toBe("trusted");
    const changedPaths = new Set(outcome.changed.map((row) => row.path));
    expect(() =>
      validateNormalizedProjectV1(outcome.files, OPTIONS, { changedPaths }),
    ).not.toThrow();
    // The same placed module with the server function returning the (renamed) component local.
    const text = outcome.changed[0]!.text;
    const local = /const (label\w*): string/u.exec(text)![1]!;
    const captured = assignIdsSync(
      parseModuleToProto(text.replace('return "fixed";', `return ${local};`), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }).proto,
    );
    const files = outcome.files.map((file) =>
      file.path === "app/screens/local.tsx" ? { ...file, nf: captured } : file,
    );
    expect(() => validateNormalizedProjectV1(files, OPTIONS, { changedPaths })).toThrow(
      expect.objectContaining({
        code: "KST_SERVER_FUNCTION_INVALID",
        message: expect.stringContaining(JSON.stringify(local)),
      }),
    );
  });

  test("a repeated slot across client text and server effects refuses expression fills", () => {
    const path = "app/templates/Repeated.tsx";
    const source = `${HEADER}
export function Repeated() {
  return <button title={String(hole<string>("value"))} onClick={() => (async () => {
    "use server";
    return hole<string>("value");
  })()}>Go</button>;
}
`;
    const project = normalize([...SOURCES, { path, source }]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "Repeated",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    expect(prepared.table.slots[0]!.occurrences).toHaveLength(2);
    const result = filled(fill(prepared.table, { value: { kind: "literal", value: "fixed" } }));
    expect(result.covered).toBe(true);
    expect(
      placed([result], [{ kind: "module", path: "app/screens/repeated.tsx" }]).verification,
    ).toBe("trusted");
    for (const source of ["String(Date.now())", '"constant"']) {
      const lowered = lowerTemplateExpressionSourceV1(source);
      if (!lowered.ok) throw new Error(lowered.reason);
      expect(fill(prepared.table, { value: { kind: "expression", nf: lowered.nf } })).toMatchObject(
        {
          kind: "refused",
          code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
          slot: "value",
          checker: "grammar",
          reason: expect.stringContaining("repeated slot"),
        },
      );
    }
  });

  test("a props scope fill yields the normalizer's PropRead form", () => {
    const result = filled(fill(ROW_LIST, ROW_LIST_FILLS));
    const badge = find(
      result.declaration,
      (current) => current.kind === "Element" && current.atoms[0] === "Badge",
    )[0]!;
    expect(strip(attrs(badge).find((child) => child.atoms[0] === "text")!)).toEqual([
      "Attr",
      "text",
      ["PropRead", "heading"],
    ]);
  });

  test("an external reference creates its import; unknown or unexported references refuse KST_TEMPLATE_FILL_SCOPE_MISMATCH", () => {
    const result = filled(fill(ROW_LIST, ROW_LIST_FILLS));
    expect(result.imports).toEqual([
      {
        source: { kind: "package", specifier: "solid-js" },
        imported: "For",
        local: "For",
        mode: "value",
      },
      {
        source: { kind: "project", path: "app/badge.tsx" },
        imported: "Badge",
        local: "Badge",
        mode: "value",
      },
      {
        source: { kind: "project", path: "app/data.ts" },
        imported: "listNames",
        local: "listNames",
        mode: "value",
      },
    ]);
    const badge = find(
      result.declaration,
      (current) => current.kind === "Element" && current.atoms[0] === "Badge",
    )[0]!;
    expect(strip(attrs(badge).find((child) => child.atoms[0] === "data")!)).toEqual([
      "Attr",
      "data",
      ["Ident", "listNames"],
    ]);

    const pkg = filled(
      fill(ROW_LIST, {
        ...ROW_LIST_FILLS,
        names: { kind: "external-reference", module: "solid-js", export: "untrack" },
      }),
    );
    expect(pkg.imports).toContainEqual({
      source: { kind: "package", specifier: "solid-js" },
      imported: "untrack",
      local: "untrack",
      mode: "value",
    });

    expect(
      fill(ROW_LIST, {
        ...ROW_LIST_FILLS,
        names: { kind: "external-reference", module: "app/data.ts", export: "hidden" },
      }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "names",
      binding: "app/data.ts#hidden",
    });
    expect(
      fill(ROW_LIST, {
        ...ROW_LIST_FILLS,
        names: { kind: "external-reference", module: "app/missing.ts", export: "x" },
      }),
    ).toMatchObject({ kind: "refused", code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH", slot: "names" });
  });

  test("an icon name fills as its icon import; an unknown name refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED at its member", () => {
    const icons = {
      names: new Set(["house", "mail", "arrow-down-0-1"]),
      renames: { home: "house" },
    };
    const fills: Record<string, TemplateFillValue> = {
      links: {
        kind: "literal",
        value: [
          { label: "Home", icon: "house" },
          { label: "Mail", icon: "mail" },
          { label: "Plain" },
          { label: "Again", icon: "house" },
        ],
      },
      one: { kind: "literal", value: "arrow-down-0-1" },
    };
    const iconImport = (slug: string, local: string) => ({
      source: { kind: "package", specifier: `@lucide/solid/icons/${slug}` },
      imported: "default",
      local,
      mode: "value",
    });
    const result = filled(fill(ICONS, fills, { icons }));
    expect(result.covered).toBe(true);
    expect(result.imports).toEqual([
      iconImport("arrow-down-0-1", "ArrowDown01Icon"),
      iconImport("house", "HouseIcon"),
      iconImport("mail", "MailIcon"),
      {
        source: { kind: "package", specifier: "karst/templates" },
        imported: "LucideIcon",
        local: "Glyph",
        mode: "type",
      },
    ]);
    const links = find(result.declaration, (current) => current.kind === "VarDecl")[0]!;
    // The literal is not contextually typed, so it keeps the declared type, icons included.
    expect(strip(links.children[2]!)).toEqual([
      "AsExpr",
      [
        "ArrayLit",
        [
          "ObjectLit",
          ["Prop", "label", ["StrLit", "Home"]],
          ["Prop", "icon", ["Ident", "HouseIcon"]],
        ],
        [
          "ObjectLit",
          ["Prop", "label", ["StrLit", "Mail"]],
          ["Prop", "icon", ["Ident", "MailIcon"]],
        ],
        ["ObjectLit", ["Prop", "label", ["StrLit", "Plain"]]],
        [
          "ObjectLit",
          ["Prop", "label", ["StrLit", "Again"]],
          ["Prop", "icon", ["Ident", "HouseIcon"]],
        ],
      ],
      expect.anything(),
    ]);
    const nav = find(result.declaration, (current) => current.kind === "Element")[0]!;
    expect(strip(attrs(nav).find((child) => child.atoms[0] === "data-one")!)).toEqual([
      "Attr",
      "data-one",
      ["Ident", "ArrowDown01Icon"],
    ]);
    const outcome = placed([result], [{ kind: "module", path: "app/screens/icons.tsx" }]);
    expect(outcome.verification).toBe("trusted");
    expect(outcome.changed.find((entry) => entry.path === "app/screens/icons.tsx")!.text).toContain(
      'import HouseIcon from "@lucide/solid/icons/house";',
    );
    // A refill writes the same code.
    expect(filled(fill(ICONS, fills, { icons })).declaration).toEqual(result.declaration);

    const refused = (value: JsonValue) =>
      fill(ICONS, { ...fills, links: { kind: "literal", value } }, { icons });
    expect(refused([{ label: "Home", icon: "home" }])).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "links.0.icon",
      reason: '"home" is not a Lucide icon name; it is now "house"',
    });
    expect(refused([{ label: "A" }, { label: "B", icon: 3 }])).toMatchObject({
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "links.1.icon",
    });
    expect(
      fill(ICONS, { ...fills, one: { kind: "literal", value: "nope" } }, { icons }),
    ).toMatchObject({
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "one",
      reason: '"nope" is not a Lucide icon name',
    });
    expect(refused([{ label: "A", extra: "x" }])).toMatchObject({
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "links",
    });

    // Without the icon names only the spelling is checked, and the fill is not covered.
    const unchecked = filled(fill(ICONS, fills));
    expect(unchecked.covered).toBe(false);
    expect(unchecked.declaration).toEqual(result.declaration);
    expect(fill(ICONS, { ...fills, one: { kind: "literal", value: "No Icon" } })).toMatchObject({
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "one",
    });
  });

  test("an icon's local is numbered past a name its destination binds; that icon's own import is reused", () => {
    const icons = { names: new Set(["house"]), renames: {} };
    const fills: Record<string, TemplateFillValue> = {
      links: { kind: "literal", value: [{ label: "Home", icon: "house" }] },
      one: { kind: "literal", value: "house" },
    };
    const project = normalize([
      ...SOURCES,
      { path: "app/declares.tsx", source: "export function HouseIcon() {\n  return null;\n}\n" },
      {
        path: "app/imports.tsx",
        source:
          'import HouseIcon from "@lucide/solid/icons/house";\nexport const used = HouseIcon;\n',
      },
    ]);
    const into = (path: string) =>
      filled(fill(ICONS, fills, { icons, modules: project.files, destination: path }));
    const placedInto = (result: FilledTemplate, path: string) => {
      const outcome = applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: project.files,
        operations: placeFilledTemplate(result, { kind: "declaration", path }),
      });
      if (outcome.kind !== "applied") throw new Error(`refused: ${JSON.stringify(outcome)}`);
      return outcome.changed.find((entry) => entry.path === path)!.text;
    };
    const localOf = (result: FilledTemplate) =>
      result.imports.filter((row) => row.mode === "value").map((row) => row.local);

    // `function HouseIcon` holds the name, so the icon takes the next one, on a refill too.
    const declared = into("app/declares.tsx");
    expect(localOf(declared)).toEqual(["HouseIcon2"]);
    expect(into("app/declares.tsx").declaration).toEqual(declared.declaration);
    const declaredText = placedInto(declared, "app/declares.tsx");
    expect(declaredText).toContain('import HouseIcon2 from "@lucide/solid/icons/house";');
    expect(declaredText).toContain("export function HouseIcon()");

    // The module's own import of that icon is the fill's.
    const imported = into("app/imports.tsx");
    expect(localOf(imported)).toEqual(["HouseIcon"]);
    expect(
      placedInto(imported, "app/imports.tsx").match(/@lucide\/solid\/icons\/house/gu),
    ).toHaveLength(1);
  });

  test("a scope fill naming an invisible binding refuses KST_TEMPLATE_FILL_SCOPE_MISMATCH; a mistyped literal refuses KST_TEMPLATE_FILL_TYPE_MISMATCH", () => {
    expect(
      fill(ROW_LIST, { ...ROW_LIST_FILLS, source: { kind: "scope-binding", name: "row" } }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "source",
      binding: "row",
    });
    expect(
      fill(ROW_LIST, { ...ROW_LIST_FILLS, label: { kind: "literal", value: 3 } }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "label",
      checker: "grammar",
    });
    // A fill of the wrong kind says what the slot takes; a collection slot gives an example.
    expect(
      fill(ROW_LIST, { ...ROW_LIST_FILLS, label: { kind: "scope-binding", name: "row" } }),
    ).toMatchObject({
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      reason: "the slot takes a literal fill, not scope-binding",
    });
    expect(
      fill(SERVER_PATH_CELL, {
        c: { kind: "external-reference", module: "./books", export: "books" },
        field: { kind: "literal", value: "title" },
      }),
    ).toMatchObject({
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "c",
      reason:
        'the slot takes a literal collection name, such as { kind: "literal", value: "books" }, not external-reference',
    });
    expect(
      fill(SERVER_PATH_CELL, {
        c: { kind: "literal", value: "projects" },
        field: { kind: "literal", value: "read" },
      }),
    ).toMatchObject({
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "field",
      reason:
        'the slot takes a field-path fill, such as { kind: "field-path", path: ["read"] }, not literal',
    });
    expect(() =>
      fill(ROW_LIST, { ...ROW_LIST_FILLS, nope: { kind: "literal", value: 1 } }),
    ).toThrow(TemplateFillRequestError);
    // An unknown slot names the template's slots, closest first (a live run sent RecordList `filters`).
    expect(() =>
      fill(ROW_LIST, { ...ROW_LIST_FILLS, labels: { kind: "literal", value: "Rows" } }),
    ).toThrow(/^no slot labels in RowList; its slots are label, /u);
    expect(() => fill(ROW_LIST, ROW_LIST_FILLS, { instanceKey: "a_b" })).toThrow(
      TemplateFillRequestError,
    );
  });

  test("literal kinds lower as the normalizer builds them, including a negative number and JSON", () => {
    const fills: Record<string, TemplateFillValue> = {
      offset: { kind: "literal", value: -3 },
      flag: { kind: "literal", value: false },
      none: { kind: "literal", value: null },
      config: { kind: "literal", value: { size: -1.5, tags: ["x", "y"] } },
      mode: { kind: "literal", value: "b" },
      text: { kind: "literal", value: "plain text" },
    };
    const result = filled(
      fill(LITERALS, fills, {
        installedChecker: () => {
          throw new Error("admitted JSON needs no checker verdict");
        },
      }),
    );
    expect(result.covered).toBe(true);
    expect(result.uncovered).toEqual([]);
    expect(isTrustedNfOperandV1(result.operand)).toBe(true);
    const inits = Object.fromEntries(
      find(result.declaration, (current) => current.kind === "VarDecl").map((decl) => [
        decl.children[0]!.atoms[0]!,
        strip(decl.children[2]!),
      ]),
    );
    expect(inits).toEqual({
      offset: ["Unary", "-", ["NumLit", "3"]],
      flag: ["BoolLit", "false"],
      none: ["NullLit"],
      config: [
        "ObjectLit",
        ["Prop", "size", ["Unary", "-", ["NumLit", "1.5"]]],
        ["Prop", "tags", ["ArrayLit", ["StrLit", "x"], ["StrLit", "y"]]],
      ],
    });
    expect(
      placed([result], [{ kind: "module", path: "app/screens/literals.tsx" }]).verification,
    ).toBe("trusted");

    expect(
      fill(
        LITERALS,
        { ...fills, mode: { kind: "literal", value: "c" } },
        { installedChecker: () => ({ ok: true }) },
      ),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "mode",
      checker: "grammar",
    });
    // Each reason names the member that does not fit and the type the slot takes.
    const takes = "the slot takes { size: number; tags: string[] }";
    const invalid: readonly (readonly [JsonValue, string])[] = [
      [{ size: "wrong", tags: [] }, `size is "wrong", which does not fit; ${takes}`],
      [{ size: 1, tags: [false] }, `tags.0 is false, which does not fit; ${takes}`],
      [{ size: 1, tags: [], extra: true }, `extra is not a member of the slot's type; ${takes}`],
      [{ size: 1 }, `tags is missing; ${takes}`],
      [[1], `${takes}, not [1]`],
    ];
    for (const [value, reason] of invalid) {
      expect(
        fill(
          LITERALS,
          { ...fills, config: { kind: "literal", value } },
          { installedChecker: () => ({ ok: true }) },
        ),
      ).toEqual({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: "config",
        checker: "grammar",
        reason,
      });
    }
  });

  test("an object or array literal keeps its hole's literal types where TypeScript gives it no context", () => {
    const fills: Record<string, TemplateFillValue> = {
      tones: { kind: "literal", value: [{ tone: "a" }] },
      typed: { kind: "literal", value: [{ tone: "b" }] },
      names: { kind: "literal", value: [{ name: "n" }] },
      fields: { kind: "literal", value: [{ input: "x" }] },
      direct: { kind: "literal", value: [{ input: "y" }] },
      argument: { kind: "literal", value: [{ input: "x" }] },
    };
    const result = filled(fill(table("Widening"), fills));
    const asserted = (tone: string) => [
      "AsExpr",
      ["ArrayLit", ["ObjectLit", ["Prop", "tone", ["StrLit", tone]]]],
      [
        "TypeAnn",
        [
          "TypeOperator",
          "readonly",
          [
            "ArrayType",
            [
              "ObjectType",
              [
                "PropertySig",
                "tone",
                "readonly",
                ["UnionType", ["LiteralType", "string", "a"], ["LiteralType", "string", "b"]],
              ],
            ],
          ],
        ],
      ],
    ];
    const inits = Object.fromEntries(
      find(result.declaration, (current) => current.kind === "VarDecl").map((decl) => [
        decl.children[0]!.atoms[0]!,
        strip(decl.children[2]!),
      ]),
    );
    // An unannotated initializer is asserted; an annotated one, or one whose type has no literal, is not.
    expect(inits.tones).toEqual(asserted("a"));
    expect(inits.typed).toEqual(["ArrayLit", ["ObjectLit", ["Prop", "tone", ["StrLit", "b"]]]]);
    expect(inits.names).toEqual(["ArrayLit", ["ObjectLit", ["Prop", "name", ["StrLit", "n"]]]]);
    // A member's object and a call argument are asserted; an attribute value is contextually typed and is not.
    const values = Object.fromEntries(
      find(result.declaration, (current) => current.kind === "Attr").map((attr) => [
        attr.atoms[0]!,
        attr.children[0]!,
      ]),
    );
    expect(JSON.stringify(strip(values["data-f"]!))).toMatch(
      /^\["Call",\["Member","concat",\["AsExpr",\["ArrayLit",\["ObjectLit",\["Prop","input",\["StrLit","x"\]\]\]\],\["TypeAnn"/u,
    );
    expect(strip(values["data-c"]!)).toEqual([
      "ArrayLit",
      ["ObjectLit", ["Prop", "input", ["StrLit", "y"]]],
    ]);
    const text = placed([result], [{ kind: "module", path: "app/screens/widening.tsx" }])
      .changed[0]!.text;
    expect(text).toContain(
      'data-f={([{ input: "x" }] as readonly { readonly input: "x" | "y" }[]).concat([])}',
    );
    expect(text).toContain(
      'data-s={JSON.stringify([{ input: "x" }] as readonly { readonly input: "x" | "y" }[])}',
    );
  });

  test("a scalar literal in an unannotated const no test reads keeps its hole's type (BACKLOG #1613)", () => {
    const fills: Record<string, TemplateFillValue> = {
      title: { kind: "literal", value: "Orders" },
      tested: { kind: "literal", value: "T" },
      count: { kind: "literal", value: 3 },
      on: { kind: "literal", value: true },
      mode: { kind: "literal", value: "a" },
      fixed: { kind: "literal", value: "F" },
      loose: { kind: "literal", value: "L" },
    };
    const result = filled(fill(table("ScalarWidening"), fills));
    expect(result.covered).toBe(true);
    const text = placed([result], [{ kind: "module", path: "app/screens/scalar-widening.tsx" }])
      .changed[0]!.text;
    expect(text).toContain('const title = "Orders" as string;');
    expect(text).toContain("const count = 3 as number;");
    expect(text).toContain("const on = true as boolean;");
    // A literal union stays bare, and so do a const a test reads, an annotated const and a `let`.
    expect(text).toContain('const mode = "a";');
    expect(text).toContain('const tested = "T";');
    expect(text).toContain('const fixed: string = "F";');
    expect(text).toContain('let loose = "L";');
    // The tested const is a known literal: its comparison folds, and the read keeps its name.
    expect(text).toContain("data-x={tested}");
  });

  test("a scalar fill type-checks in a switch and under a folded guard, and `??` drops null from the asserted type", () => {
    // Bare, `title` would be "Orders" and `case ""` TS2678. Asserted, `sort` and `flag` would lose
    // the narrowing of their folded guards (TS2322), so a const a test reads stays bare.
    const result = filled(
      fill(table("ScalarReads"), {
        title: { kind: "literal", value: "Orders" },
        note: { kind: "literal", value: "n" },
        sort: { kind: "literal", value: "date" },
        flag: { kind: "literal", value: true },
      }),
    );
    const text = placed([result], [{ kind: "module", path: "app/screens/scalar-reads.tsx" }])
      .changed[0]!.text;
    expect(text).toContain('const note = "n" as string;');
    expect(typeErrors(text)).toEqual([]);
  });

  test("a literal no checker verified stays bare; a verified one prints its complex type and round-trips", () => {
    const template = table("WideningUnverified");
    const fills = { rows: { kind: "literal" as const, value: [{ input: "x" }] } };
    // A function-typed member has no transport contract, so only a checker verdict verifies the fill.
    const unverified = filled(fill(template, fills));
    expect(unverified.uncovered.map((row) => row.slot)).toEqual(["rows"]);
    expect(
      placed([unverified], [{ kind: "module", path: "app/screens/unverified.tsx" }]).changed[0]!
        .text,
    ).toContain('const rows = [{ input: "x" }].concat([]);');
    const verified = filled(fill(template, fills, { installedChecker: () => ({ ok: true }) }));
    expect(
      placed([verified], [{ kind: "module", path: "app/screens/verified.tsx" }]).changed[0]!.text,
    ).toContain(
      'const rows = ([{ input: "x" }] as readonly ({ readonly input: "x" } | { readonly input: "r"; readonly load: () => Promise<readonly string[]> })[]).concat([]);',
    );
  });

  test.each([{ size: 1 }, ["item"]])(
    "JSON literals with an unsupported type fact keep the checker fallback: %j",
    (value) => {
      const template = table("UnknownLiteral");
      const fills = { config: { kind: "literal" as const, value } };
      const result = filled(fill(template, fills));
      expect(result.covered).toBe(false);
      expect(result.uncovered.map((row) => row.slot)).toEqual(["config"]);
      expect(
        placed([result], [{ kind: "module", path: "app/screens/unknown.tsx" }]).verification,
      ).toBe("direct");
      expect(
        filled(fill(template, fills, { installedChecker: () => ({ ok: true }) })).covered,
      ).toBe(true);
      expect(
        fill(template, fills, {
          installedChecker: () => ({
            ok: false,
            code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
            checker: "tsrs",
          }),
        }),
      ).toMatchObject({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: "config",
        checker: "tsrs",
      });
    },
  );

  test("a shadowed Date inside a JSON literal type keeps its declaring module's checker authority", () => {
    const template = table("ShadowedLiteral");
    const fills = { config: { kind: "literal" as const, value: ["a string alias"] } };
    expect(filled(fill(template, fills)).uncovered.map((row) => row.slot)).toEqual(["config"]);
    const result = filled(fill(template, fills, { installedChecker: () => ({ ok: true }) }));
    expect(result.covered).toBe(true);
    expect(
      placed([result], [{ kind: "module", path: "app/screens/shadowed-literal.tsx" }]).verification,
    ).toBe("trusted");
  });

  test("a date literal lowers to new Date at a client site: a date is local midnight, a date-time as written", () => {
    const relaxed = { profile: "relaxed" } as const;
    const init = (result: FilledTemplate): unknown =>
      strip(find(result.declaration, (current) => current.kind === "VarDecl")[0]!.children[2]!);
    const day = filled(
      fill(table("DateValue"), { due: { kind: "literal", value: "2026-03-01" } }, relaxed),
    );
    expect(day).toMatchObject({ covered: true, uncovered: [] });
    expect(init(day)).toEqual([
      "New",
      ["Ident", "Date"],
      ["Missing"],
      ["StrLit", "2026-03-01T00:00:00"],
    ]);
    expect(placed([day], [{ kind: "module", path: "app/screens/date-day.tsx" }]).verification).toBe(
      "trusted",
    );
    for (const text of [
      "2026-03-01T09:30",
      "2026-03-01T09:30:15Z",
      "2026-03-01T09:30:00-05:00",
      "2026-03-01T09:30:00.250Z",
    ]) {
      const exact = filled(
        fill(table("DateValue"), { due: { kind: "literal", value: text } }, relaxed),
      );
      expect(exact.covered).toBe(true);
      expect(init(exact)).toEqual(["New", ["Ident", "Date"], ["Missing"], ["StrLit", text]]);
    }
    // The same construction as an expression fill stays on the grammar's covered path.
    const lowered = lowerTemplateExpressionSourceV1('new Date("2026-03-01T09:30Z")');
    if (!lowered.ok) throw new Error(lowered.reason);
    expect(
      filled(fill(table("DateValue"), { due: { kind: "expression", nf: lowered.nf } }, relaxed)),
    ).toMatchObject({ covered: true, uncovered: [] });
  });

  test("a strict module takes only YYYY-MM-DDTHH:mm:ss[.sss]Z; with the profile unknown other text is uncovered", () => {
    const strict = { profile: "strict" } as const;
    for (const text of [
      "2026-03-01",
      "2026-03-01T09:30Z",
      "2026-03-01T09:30:00+02:00",
      "2026-03-01T09:30:00",
    ]) {
      expect(
        fill(table("DateValue"), { due: { kind: "literal", value: text } }, strict),
        text,
      ).toMatchObject({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: "due",
        reason: expect.stringContaining("strict interpreter"),
      });
      // The refusal quotes the text as written, not its lowered form.
      expect(
        fill(table("DateValue"), { due: { kind: "literal", value: text } }, strict),
      ).toMatchObject({
        reason: expect.stringMatching(
          new RegExp(
            `^${JSON.stringify(text).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")} is not`,
            "u",
          ),
        ),
      });
    }
    for (const text of ["2026-03-01T09:30:00Z", "2026-03-01T09:30:00.000Z"]) {
      expect(
        filled(fill(table("DateValue"), { due: { kind: "literal", value: text } }, strict)),
      ).toMatchObject({ covered: true, uncovered: [] });
    }
    const strictExpression = lowerTemplateExpressionSourceV1('new Date("2026-03-01")');
    if (!strictExpression.ok) throw new Error(strictExpression.reason);
    expect(
      fill(table("DateValue"), { due: { kind: "expression", nf: strictExpression.nf } }, strict),
    ).toMatchObject({ kind: "refused", code: "KST_TEMPLATE_FILL_TYPE_MISMATCH", slot: "due" });
    expect(
      filled(fill(table("DateValue"), { due: { kind: "literal", value: "2026-03-01" } })).uncovered,
    ).toEqual([{ slot: "due", reason: expect.stringContaining("profile is unknown") }]);
    expect(
      filled(fill(table("DateValue"), { due: { kind: "literal", value: "2026-03-01T00:00:00Z" } }))
        .covered,
    ).toBe(true);
  });

  test("a server site needs Z or an offset; malformed dates refuse KST_TEMPLATE_FILL_TYPE_MISMATCH, in literals and expressions", () => {
    expect(
      fill(table("ServerDate"), { at: { kind: "literal", value: "2026-03-01" } }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "at",
      reason: expect.stringContaining('"use server"'),
    });
    expect(
      fill(table("ServerDate"), { at: { kind: "literal", value: "2026-03-01T09:30" } }),
    ).toMatchObject({ kind: "refused", code: "KST_TEMPLATE_FILL_TYPE_MISMATCH", slot: "at" });
    const zoned = filled(
      fill(table("ServerDate"), { at: { kind: "literal", value: "2026-03-01T00:00:00Z" } }),
    );
    expect(zoned.covered).toBe(true);
    expect(find(zoned.declaration, (current) => current.kind === "New").map(strip)).toEqual([
      ["New", ["Ident", "Date"], ["Missing"], ["StrLit", "2026-03-01T00:00:00Z"]],
    ]);
    expect(
      placed([zoned], [{ kind: "module", path: "app/screens/server-date.tsx" }]).verification,
    ).toBe("trusted");
    for (const text of ["2026-02-30", "March 7, 2026"]) {
      expect(fill(table("DateValue"), { due: { kind: "literal", value: text } })).toMatchObject({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: "due",
        checker: "grammar",
      });
    }
    const expression = (source: string): TemplateFillValue => {
      const lowered = lowerTemplateExpressionSourceV1(source);
      if (!lowered.ok) throw new Error(lowered.reason);
      return { kind: "expression", nf: lowered.nf };
    };
    // Outside the grammar the checker would type an invalid date `Date`; the filler checks the text itself.
    expect(
      fill(
        table("DateValue"),
        { due: expression('new Date("2026-02-30")') },
        { profile: "relaxed", installedChecker: () => ({ ok: true }) },
      ),
    ).toMatchObject({ kind: "refused", code: "KST_TEMPLATE_FILL_TYPE_MISMATCH", slot: "due" });
    expect(
      fill(table("ServerDate"), { at: expression('new Date("2026-03-01T09:30")') }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "at",
      reason: expect.stringContaining('"use server"'),
    });
    // A module "use server" directive makes a client-looking occurrence a server site.
    expect(
      fill(
        table("DateValue"),
        { due: { kind: "literal", value: "2026-03-01" } },
        { profile: "relaxed", serverModule: true },
      ),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "due",
      reason: expect.stringContaining('"use server"'),
    });
  });

  test("a target module binding Date refuses KST_TEMPLATE_FILL_SCOPE_MISMATCH for constructed dates and the template's own Date reads", () => {
    const reservedNames = new Set(["Date"]);
    expect(
      fill(
        table("DateValue"),
        { due: { kind: "literal", value: "2026-03-01T00:00:00Z" } },
        { reservedNames },
      ),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "due",
      binding: "Date",
    });
    const lowered = lowerTemplateExpressionSourceV1('new Date("2026-03-01T00:00:00Z")');
    if (!lowered.ok) throw new Error(lowered.reason);
    expect(
      fill(table("DateValue"), { due: { kind: "expression", nf: lowered.nf } }, { reservedNames }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "due",
      binding: "Date",
    });
    expect(
      fill(table("Clock"), { label: { kind: "literal", value: "now" } }, { reservedNames }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "Clock",
      binding: "Date",
    });
    expect(filled(fill(table("Clock"), { label: { kind: "literal", value: "now" } })).covered).toBe(
      true,
    );
  });

  test("a negative number in a JSX attribute is covered and applies", () => {
    const fills: Record<string, TemplateFillValue> = {
      offset: { kind: "literal", value: 1 },
      flag: { kind: "literal", value: true },
      none: { kind: "literal", value: "s" },
      config: { kind: "literal", value: { size: 1, tags: [] } },
      mode: { kind: "literal", value: "a" },
      text: { kind: "literal", value: "t" },
    };
    const positive = filled(
      fill(
        LITERALS,
        { ...fills, level: { kind: "literal", value: 2 } },
        { installedChecker: () => ({ ok: true }) },
      ),
    );
    expect(positive.covered).toBe(true);
    expect(
      placed([positive], [{ kind: "module", path: "app/screens/level.tsx" }]).verification,
    ).toBe("trusted");
    // Every placed root has an alias, a root without child declarations too, so a later operation of the batch can name it.
    expect(positive.declarations).toEqual([]);
    const tagged = placeAndRoundTrip([
      ...placeFilledTemplate(
        positive,
        { kind: "module", path: "app/screens/level.tsx" },
        { aliasPrefix: "Fill0" },
      ),
      {
        kind: "jsdoc.tag.set",
        target: { kind: "alias", name: "Fill0ParentDeclaration" },
        tag: "area",
        value: "crm",
      },
    ]);
    expect(tagged.aliases.Fill0ParentDeclaration).toEqual(
      tagged.operations.find((row) => row.status === "created" && row.refs?.[0]?.kind === "node")!
        .refs![0],
    );
    expect(tagged.changed[0]!.text).toMatch(/^\/\*\* @area crm \*\/\nexport default function /mu);

    const negative = filled(
      fill(
        LITERALS,
        { ...fills, level: { kind: "literal", value: -2 } },
        { installedChecker: () => ({ ok: true }) },
      ),
    );
    expect(negative.uncovered).toEqual([]);
    expect(negative.covered).toBe(true);
    expect(
      applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: PROJECT.files,
        operations: placeFilledTemplate(negative, {
          kind: "module",
          path: "app/screens/level.tsx",
        }),
      }).kind,
    ).toBe("applied");
  });

  test("an expression fill inside the grammar is covered and canonical: props, template binders, const arrow", () => {
    // (item) => item.status === "done" && item.name.includes(props.query)
    const filter = arrow(
      ["item"],
      expr(
        "Logical",
        ["&&"],
        [
          expr("Binary", ["==="], [member(ident("item"), "status"), str("done")]),
          call(member(member(ident("item"), "name"), "includes"), member(ident("props"), "query")),
        ],
      ),
    );
    const hide = expr("Binary", ["==="], [member(ident("item"), "status"), str("open")]);
    const result = filled(
      fill(FILTERED, {
        filter: { kind: "expression", nf: filter },
        hide: { kind: "expression", nf: hide },
      }),
    );
    expect(result.uncovered).toEqual([]);
    expect(result.covered).toBe(true);
    expect(isTrustedNfOperandV1(result.operand)).toBe(true);
    const block = ComponentDecl.is(result.declaration)
      ? ComponentDecl.body(result.declaration)
      : result.declaration;
    // `const keep = <arrow>` in the component's root block stays a VarDecl holding its Arrow.
    expect(strip(block.children[0]!)).toEqual([
      "VarDecl",
      "const",
      ["Ident", "keep"],
      ["Missing"],
      [
        "Arrow",
        ["ParamList", ["Param", "item", ["Missing"], ["Missing"]]],
        ["Missing"],
        [
          "Logical",
          "&&",
          ["Binary", "===", ["Member", "status", ["Ident", "item"]], ["StrLit", "done"]],
          [
            "Call",
            ["Member", "includes", ["Member", "name", ["Ident", "item"]]],
            ["Missing"],
            ["PropRead", "query"],
          ],
        ],
        ["Missing"],
      ],
      ["Missing"],
    ]);
    // The template binder `item` reads as PropRead.
    expect(
      find(
        result.declaration,
        (current) => current.kind === "Attr" && current.atoms[0] === "data-hide",
      ).map(strip),
    ).toEqual([
      ["Attr", "data-hide", ["Binary", "===", ["PropRead", "item", "status"], ["StrLit", "open"]]],
    ]);
    expect(
      placed([result], [{ kind: "module", path: "app/screens/filtered.tsx" }]).verification,
    ).toBe("trusted");
  });

  test("an expression outside the grammar is uncovered and validated directly", () => {
    // (item) => item.name.length > 2 ? true : false
    const filter = arrow(
      ["item"],
      expr(
        "Cond",
        [],
        [
          expr(
            "Binary",
            [">"],
            [member(member(ident("item"), "name"), "length"), expr("NumLit", ["2"])],
          ),
          expr("BoolLit", ["true"]),
          expr("BoolLit", ["false"]),
        ],
      ),
    );
    const hide = expr("Binary", ["==="], [member(ident("item"), "status"), str("open")]);
    const result = filled(
      fill(FILTERED, {
        filter: { kind: "expression", nf: filter },
        hide: { kind: "expression", nf: hide },
      }),
    );
    expect(result.covered).toBe(false);
    expect(result.uncovered).toEqual([
      { slot: "filter", reason: expect.stringContaining("outside the template grammar") },
    ]);
    expect(isTrustedNfOperandV1(result.operand)).toBe(false);
    expect(
      placed([result], [{ kind: "module", path: "app/screens/filtered.tsx" }]).verification,
    ).toBe("direct");

    // A checker error refuses; an unknown name refuses KST_TEMPLATE_FILL_SCOPE_MISMATCH; a definite grammar type error refuses KST_TEMPLATE_FILL_TYPE_MISMATCH.
    // The refusal names the selected installed checker.
    for (const checker of ["strada", "tsrs"] as const) {
      expect(
        fill(
          FILTERED,
          { filter: { kind: "expression", nf: filter }, hide: { kind: "expression", nf: hide } },
          {
            installedChecker: () => ({
              ok: false,
              code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
              checker,
              reason: "TS2322",
            }),
          },
        ),
      ).toMatchObject({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: "filter",
        checker,
      });
    }
    expect(
      fill(FILTERED, {
        filter: { kind: "expression", nf: arrow(["item"], member(ident("row"), "x")) },
        hide: { kind: "expression", nf: hide },
      }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "filter",
      binding: "row",
    });
    expect(
      fill(FILTERED, {
        filter: { kind: "expression", nf: arrow(["item"], member(ident("item"), "nmae")) },
        hide: { kind: "expression", nf: hide },
      }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "filter",
      checker: "grammar",
    });
  });

  test("checker queries include only free scope reads and keep opaque reads deferred", () => {
    const queries: { slot: string; names: string[] }[] = [];
    const installedChecker: TemplateFillOptions["installedChecker"] = (query) => {
      queries.push({ slot: query.slot, names: query.scope.map((binding) => binding.name) });
      return query.slot === "picked" ? undefined : { ok: true };
    };
    const callback: TemplateFillValue = { kind: "scope-binding", name: "action" };
    const template = table("CheckerScopes");
    expect(filled(fill(template, { callback }, { installedChecker })).covered).toBe(true);
    expect(queries).toEqual([{ slot: "callback", names: ["action"] }]);
    queries.length = 0;
    const opaque = filled(
      fill(
        template,
        { callback, picked: { kind: "scope-binding", name: "action" } },
        { installedChecker },
      ),
    );
    expect(opaque.covered).toBe(false);
    expect(opaque.uncovered).toEqual([
      { slot: "picked", reason: expect.stringContaining("checker verdict") },
    ]);
    expect(queries).toContainEqual({ slot: "picked", names: ["action"] });
    queries.length = 0;
    filled(
      fill(
        template,
        {
          callback,
          expression: { kind: "expression", nf: arrow(["collection"], call(ident("action"))) },
        },
        { installedChecker },
      ),
    );
    expect(queries).toContainEqual({ slot: "expression", names: ["action"] });
    expect(
      fill(
        template,
        { callback, picked: { kind: "scope-binding", name: "action" } },
        {
          installedChecker: (query) =>
            query.slot === "picked"
              ? {
                  ok: false,
                  code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
                  checker: "tsrs",
                  reason: "opaque type mismatch",
                }
              : { ok: true },
        },
      ),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "picked",
      checker: "tsrs",
    });
  });

  test("expression text lowers to the same covered fill as grammar-form NF; non-expressions refuse", () => {
    const lower = (source: string): NormNode => {
      const lowered = lowerTemplateExpressionSourceV1(source);
      if (!lowered.ok) throw new Error(lowered.reason);
      return lowered.nf;
    };
    const fills = (filter: NormNode, hide: NormNode) => ({
      filter: { kind: "expression", nf: filter } as const,
      hide: { kind: "expression", nf: hide } as const,
    });
    const filter = arrow(
      ["item"],
      expr(
        "Logical",
        ["&&"],
        [
          expr("Binary", ["==="], [member(ident("item"), "status"), str("done")]),
          call(member(member(ident("item"), "name"), "includes"), member(ident("props"), "query")),
        ],
      ),
    );
    const hide = expr("Binary", ["==="], [member(ident("item"), "status"), str("open")]);
    const fromText = filled(
      fill(
        FILTERED,
        fills(
          lower('(item) => item.status === "done" && item.name.includes(props.query)'),
          lower('item.status === "open"'),
        ),
      ),
    );
    expect(fromText.covered).toBe(true);
    expect(strip(fromText.declaration)).toEqual(
      strip(filled(fill(FILTERED, fills(filter, hide))).declaration),
    );
    // A name the slot does not offer still lowers, so the filler names it (KST_TEMPLATE_FILL_SCOPE_MISMATCH).
    expect(fill(FILTERED, fills(lower("(item) => row.x"), hide))).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "filter",
      binding: "row",
    });
    for (const text of ["", "item.status ===", '1); alert("x"); (2', "1)}; export const z = (1"]) {
      expect(lowerTemplateExpressionSourceV1(text).ok, text).toBe(false);
    }
  });

  // default.plant-watering.1 (2026-11-27, frames 1070 and 1436): a rowActions fill whose server
  // functions call findById, update and remove refused "server function captures enclosing client
  // binding ...; pass it as an explicit argument (candidate host-fill-source.tsx)": each free name
  // is a parameter of the lowering's wrapper, and an import cannot be passed as an argument.
  test("expression text whose server function reads a name from outside it refuses naming what it reads and the source edit that adds such code", () => {
    const source =
      '(rowId) => <><CreateRecordForm fields={[{ name: "name", label: "Plant", input: "text", required: true }, { name: "lastWatered", label: "Last watered", input: "date", required: true }]} multiline={[]} loadInitialValues={() => (async (id: string) => { "use server"; const record = await findById({ collection: "plants", id, labels: true }); if (!record) throw new Error("The record no longer exists."); return record; })(rowId)} run={(values) => (async (id: string, data: Readonly<Record<string, unknown>>) => { "use server"; await update({ collection: "plants", id, data: data as never }); })(rowId, values)} /><ConfirmedAction label="Watered today" confirmation="Mark this plant as watered today" run={() => (async (id: string) => { "use server"; await update({ collection: "plants", id, data: { lastWatered: new Date() } as never }); })(rowId)} /><ConfirmedAction label="Delete" confirmation="Delete this record from plants" variant="destructive" run={() => (async (id: string) => { "use server"; await remove({ collection: "plants", id }); })(rowId)} /></>';
    const lowered = lowerTemplateExpressionSourceV1(source);
    expect(lowered).toEqual({
      ok: false,
      reason:
        "a server function (\"use server\") in an expression fill can read only its own parameters, its own locals, and globals; this one reads findById. To call an import such as findById, leave this slot's fill out of this write, and once the instance is saved add the server function with its import by source_edit in the instance's module, beside the code the slot fills; a later instance.update keeps that edit unless it changes the same code. If findById is a name the fill defines or receives as a parameter, pass it to the server function as an argument instead",
    });
    // Several names read from outside the server function are listed sorted, in the plural.
    expect(
      lowerTemplateExpressionSourceV1(
        '(rowId) => (async (id: string) => { "use server"; await update({ id }); await remove({ id }); })(rowId)',
      ),
    ).toMatchObject({
      ok: false,
      reason:
        "a server function (\"use server\") in an expression fill can read only its own parameters, its own locals, and globals; this one reads remove, update. To call an import such as remove, leave this slot's fill out of this write, and once the instance is saved add the server function with its import by source_edit in the instance's module, beside the code the slot fills; a later instance.update keeps that edit unless it changes the same code. If those are names the fill defines or receives as parameters, pass them to the server function as arguments instead",
    });
  });

  test("an in-grammar, well-typed expression that is not canonical in isolation is not trusted", () => {
    const filter = arrow(
      ["item"],
      expr("Binary", ["==="], [member(ident("item"), "name"), member(ident("props"), "query")]),
    );
    const length = (literal: string): NormNode =>
      expr(
        "Binary",
        [">"],
        [member(member(ident("item"), "name"), "length"), expr("NumLit", [literal])],
      );
    const canonical = filled(
      fill(FILTERED, {
        filter: { kind: "expression", nf: filter },
        hide: { kind: "expression", nf: length("1") },
      }),
    );
    expect(canonical.covered).toBe(true);
    // The normalizer spells the number 1.0 as "1": the caller's NF is not its normal form.
    const spelled = filled(
      fill(FILTERED, {
        filter: { kind: "expression", nf: filter },
        hide: { kind: "expression", nf: length("1.0") },
      }),
    );
    expect(spelled.uncovered).toEqual([
      { slot: "hide", reason: expect.stringContaining("canonical grammar NF") },
    ]);
    expect(isTrustedNfOperandV1(spelled.operand)).toBe(false);
    const outcome = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: PROJECT.files,
      operations: placeFilledTemplate(spelled, { kind: "module", path: "app/screens/spelled.tsx" }),
    });
    expect(outcome).toMatchObject({
      kind: "refused",
      diagnostic: { code: "KST_EDIT_OPERATION_REFUSED" },
    });
  });

  test("schema-dependent slots: combinations are looked up, unlisted ones refuse KST_TEMPLATE_FILL_COMBINATION_UNLISTED, no lookup leaves them uncovered", () => {
    const lookup: TemplateFillOptions["specialization"] = ({ slot, fills }) => {
      if (slot === "collection")
        return {
          ok: true,
          fact: {
            kind: "candidates",
            candidates: ["projects", "tasks"],
            type: { kind: "literal-union", values: ["projects", "tasks"] },
          },
        };
      if (slot === "field" && fills["collection"] === "projects") {
        return {
          ok: true,
          fact: {
            kind: "candidates",
            candidates: ["status", "title"],
            type: { kind: "literal-union", values: ["status", "title"] },
          },
        };
      }
      return { ok: false };
    };
    const fills = (collection: string, field: string): Record<string, TemplateFillValue> => ({
      collection: { kind: "literal", value: collection },
      field: { kind: "field-path", path: [field] },
    });
    const ok = filled(fill(PICKER, fills("projects", "status"), { specialization: lookup }));
    expect(ok).toMatchObject({ covered: true, combination: "checked" });
    expect(placed([ok], [{ kind: "module", path: "app/screens/picker.tsx" }]).verification).toBe(
      "trusted",
    );
    expect(fill(PICKER, fills("tasks", "status"), { specialization: lookup })).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "field",
      upstream: { collection: "tasks" },
    });
    expect(fill(PICKER, fills("projects", "owner"), { specialization: lookup })).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "field",
    });
    expect(fill(PICKER, fills("people", "status"), { specialization: lookup })).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "collection",
    });
    const skipped = filled(fill(PICKER, fills("tasks", "status")));
    expect(skipped).toMatchObject({ covered: false, combination: "skipped" });
    expect([...new Set(skipped.uncovered.map((row) => row.slot))]).toEqual(["collection", "field"]);
  });

  test("a literal of a scope-binding slot is typed from the bound accessor's result fact", () => {
    const queries: Readonly<Record<string, string>>[] = [];
    const lookup: TemplateFillOptions["specialization"] = ({ slot, fills }) => {
      if (slot !== "value") return undefined;
      queries.push(fills);
      return fills["subject"] === "number | undefined"
        ? { ok: true, fact: { kind: "candidates", type: { kind: "number" } } }
        : { ok: false };
    };
    const counter = (subject: string, value: TemplateFillValue): TemplateFillResult =>
      fill(
        table("Counter"),
        {
          body: {
            kind: "child-template",
            table: table("Compare"),
            fills: { subject: { kind: "scope-binding", name: subject }, value },
          },
        },
        { specialization: lookup },
      );
    // The recorded upstream value is the printed result fact of `() => number | undefined`.
    const result = filled(counter("count", { kind: "literal", value: 2 }));
    expect(queries).toEqual([{ subject: "number | undefined" }]);
    expect(result.uncovered.map((row) => row.slot)).not.toContain("body/value");
    expect(counter("count", { kind: "literal", value: "2" })).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "body/value",
      checker: "grammar",
    });
    // An action's result is no literal's type; an expression fill has no bound result.
    expect(counter("run", { kind: "literal", value: 2 })).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "body/subject",
      reason: expect.stringContaining("run (() => void)"),
    });
    const lowered = lowerTemplateExpressionSourceV1("count");
    if (!lowered.ok) throw new Error(lowered.reason);
    expect(
      fill(table("Counter"), {
        body: {
          kind: "child-template",
          table: table("Compare"),
          fills: {
            subject: { kind: "expression", nf: lowered.nf },
            value: { kind: "literal", value: 2 },
          },
        },
      }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "body/subject",
    });
    // A binding visible nowhere is the scope refusal.
    expect(counter("missing", { kind: "literal", value: 2 })).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "body/subject",
    });
  });

  test("a Date subject types its value as a date literal; a Date its template may shadow types none", () => {
    const queries: string[] = [];
    const lookup: TemplateFillOptions["specialization"] = ({ slot, fills }) => {
      if (slot !== "value") return undefined;
      queries.push(fills["subject"]!);
      return { ok: true, fact: { kind: "candidates", type: { kind: "date" } } };
    };
    const body = {
      kind: "child-template",
      table: table("DateCompare"),
      fills: {
        subject: { kind: "scope-binding", name: "due" },
        value: { kind: "literal", value: "2026-03-01" },
      },
    } as const;
    const dated = filled(
      fill(table("Dated"), { body }, { specialization: lookup, profile: "relaxed" }),
    );
    expect(queries).toEqual(["Date | undefined"]);
    expect(dated.uncovered.filter((row) => row.slot === "body/value")).toEqual([]);
    expect(
      [dated.declaration, ...dated.declarations.map((row) => row.declaration)]
        .flatMap((root) => find(root, (current) => current.kind === "New"))
        .map(strip),
    ).toEqual([["New", ["Ident", "Date"], ["Missing"], ["StrLit", "2026-03-01T00:00:00"]]]);
    // `import type { Date }` in the declaring template: its `() => Date` is not the built-in date.
    expect(fill(table("ShadowedDate"), { body }, { specialization: lookup })).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "body/subject",
      reason: expect.stringContaining("due (() => Date | undefined)"),
    });
  });

  test("a bare props scope fill is uncovered and validated directly", () => {
    const result = filled(fill(WHOLE_PROPS, { whole: { kind: "scope-binding", name: "props" } }));
    expect(result.uncovered).toEqual([
      { slot: "whole", reason: expect.stringContaining("bare props") },
    ]);
    expect(isTrustedNfOperandV1(result.operand)).toBe(false);
    const badge = find(
      result.declaration,
      (current) => current.kind === "Element" && current.atoms[0] === "Badge",
    )[0]!;
    expect(strip(attrs(badge).find((child) => child.atoms[0] === "data")!)).toEqual([
      "Attr",
      "data",
      ["Ident", "props"],
    ]);
    expect(placed([result], [{ kind: "module", path: "app/screens/whole.tsx" }]).verification).toBe(
      "direct",
    );
  });

  test("prepared tables are frozen; a structurally identical copy fills but is never trusted", () => {
    expect(
      Object.isFrozen(ROW_LIST) && Object.isFrozen(ROW_LIST.slots[0]!.occurrences[0]!.path),
    ).toBe(true);
    const copy = structuredClone(ROW_LIST) as TemplateSlotTable;
    const result = filled(fill(copy, ROW_LIST_FILLS));
    expect(result.covered).toBe(false);
    expect(new Set(result.uncovered.map((row) => row.slot))).toEqual(
      new Set(ROW_LIST.slots.map((slot) => slot.id)),
    );
    expect(isTrustedNfOperandV1(result.operand)).toBe(false);
    expect(result.declaration).toEqual(filled(fill(ROW_LIST, ROW_LIST_FILLS)).declaration);
    expect(placed([result], [{ kind: "module", path: "app/screens/copy.tsx" }]).verification).toBe(
      "direct",
    );

    // A copied child-template table makes the parent uncovered too.
    const childCopy: TemplateFillValue = {
      ...(cell() as Extract<TemplateFillValue, { kind: "child-template" }>),
      table: structuredClone(NAME_CELL) as TemplateSlotTable,
    };
    const parent = filled(fill(ROW_LIST, { ...ROW_LIST_FILLS, cell: childCopy }));
    expect(parent.covered).toBe(false);
    expect([...new Set(parent.uncovered.map((row) => row.slot))].sort()).toEqual([
      "cell/row",
      "cell/tip",
    ]);
  });

  test("a module const arrow template stays an arrow; a capitalized name is uncovered", () => {
    const fn = arrow(["name"], expr("Binary", ["==="], [ident("name"), str("x")]));
    const result = filled(
      fill(CHECK, { fn: { kind: "expression", nf: fn } }, { derivedName: "check2" }),
    );
    expect(result.covered).toBe(true);
    expect(strip(result.declaration)).toEqual([
      "VarDecl",
      "const",
      ["Ident", "check2"],
      ["Missing"],
      [
        "Arrow",
        ["ParamList", ["Param", "name", ["Missing"], ["Missing"]]],
        ["Missing"],
        ["Binary", "===", ["Ident", "name"], ["StrLit", "x"]],
        ["Missing"],
      ],
      ["Missing"],
    ]);
    const outcome = placed([result], [{ kind: "module", path: "app/screens/check.ts" }]);
    expect(outcome.verification).toBe("trusted");
    expect(outcome.changed[0]!.text).toContain("export const check2 = (name) =>");

    const capital = filled(fill(CHECK, { fn: { kind: "expression", nf: fn } }, { name: "Check" }));
    expect(capital.covered).toBe(false);
    expect(capital.uncovered).toEqual([
      { slot: "fn", reason: expect.stringContaining("capitalized") },
    ]);
    expect(
      applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: PROJECT.files,
        operations: placeFilledTemplate(capital, { kind: "module", path: "app/screens/check.ts" }),
      }).kind,
    ).toBe("refused");
  });

  test("a fill inside a constant non-literal JSX value is covered and applies", () => {
    const result = filled(
      fill(EXCLAIM, { a: { kind: "literal", value: "hi" }, b: { kind: "literal", value: "x" } }),
    );
    expect(result.uncovered).toEqual([]);
    expect(
      applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: PROJECT.files,
        operations: placeFilledTemplate(result, {
          kind: "module",
          path: "app/screens/exclaim.tsx",
        }),
      }).kind,
    ).toBe("applied");
  });

  test("B2b: a fill in a JSX value under a platform control or a function value outside a component is uncovered", () => {
    const reason = expect.stringContaining("verified by normalization");
    expect(
      filled(fill(table("Guarded"), { alt: { kind: "literal", value: "none" } })).uncovered,
    ).toEqual([{ slot: "alt", reason }]);
    expect(
      filled(fill(table("rendered"), { tip: { kind: "literal", value: "hi" } })).uncovered,
    ).toEqual([{ slot: "tip", reason }]);
  });

  test("an explicit instance name equal to a read or a template local refuses KST_EDIT_OPERATION_REFUSED", () => {
    const fills = { t: { kind: "literal", value: "s" } } as const;
    expect(fill(SHOUT, fills, { name: "String" })).toEqual({
      kind: "refused",
      code: "KST_EDIT_OPERATION_REFUSED",
      reason: "name-collision",
      name: "String",
    });
    expect(fill(SHOUT, fills, { name: "items" })).toEqual({
      kind: "refused",
      code: "KST_EDIT_OPERATION_REFUSED",
      reason: "name-collision",
      name: "items",
    });
    // `items` next to the import local `items_a` keeps its name.
    const result = filled(fill(SHOUT, fills));
    expect(result.covered).toBe(true);
    expect(result.privateNames).toEqual({});
    expect(placed([result], [{ kind: "module", path: "app/screens/shout.tsx" }]).verification).toBe(
      "trusted",
    );
  });

  test("a child scope fill naming a binding the child declares at the slot refuses KST_TEMPLATE_FILL_SCOPE_MISMATCH", () => {
    const shadow: TemplateFillValue = {
      kind: "child-template",
      table: SHADOW_CELL,
      fills: { row: { kind: "scope-binding", name: "row" } },
    };
    expect(fill(ROW_LIST, { ...ROW_LIST_FILLS, cell: shadow })).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "cell/row",
      binding: "row",
    });
  });

  test("a child slot inside the child's own server site never resolves to a parent client binding", () => {
    // `row` is the parent's <For> binder: a client binding. Read inside the child's inline server
    // function it would be a capture (KST_SERVER_FUNCTION_INVALID at normalization), which a covered fill skips.
    const scoped: TemplateFillValue = {
      kind: "child-template",
      table: SERVER_CELL,
      fills: { row: { kind: "scope-binding", name: "row" } },
    };
    expect(fill(ROW_LIST, { ...ROW_LIST_FILLS, cell: scoped })).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "cell/row",
      binding: "row",
    });
    const path: TemplateFillValue = {
      kind: "child-template",
      table: SERVER_PATH_CELL,
      fills: {
        c: { kind: "literal", value: "projects" },
        field: { kind: "field-path", path: ["name"], binding: "row" },
      },
    };
    expect(fill(ROW_LIST, { ...ROW_LIST_FILLS, cell: path })).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "cell/field",
      binding: "row",
    });
  });

  test("<Name /> insertion requires a component without required props", () => {
    const literals = filled(
      fill(
        LITERALS,
        {
          offset: { kind: "literal", value: 1 },
          flag: { kind: "literal", value: true },
          none: { kind: "literal", value: "s" },
          config: { kind: "literal", value: { size: 1, tags: [] } },
          mode: { kind: "literal", value: "a" },
          text: { kind: "literal", value: "t" },
        },
        { installedChecker: () => ({ ok: true }) },
      ),
    );
    const outcome = placed(
      [literals],
      [
        {
          kind: "jsx",
          path: "app/main.tsx",
          parent: { kind: "component", path: "app/main.tsx", name: "App" },
          placement: { kind: "last" },
        },
      ],
    );
    expect(outcome.verification).toBe("trusted");
    expect(outcome.changed[0]!.text).toContain("<Literals />");
    const jsx: FilledTemplatePlacement = {
      kind: "jsx",
      path: "app/main.tsx",
      parent: { kind: "component", path: "app/main.tsx", name: "App" },
      placement: { kind: "last" },
    };
    expect(() => placeFilledTemplate(filled(fill(ROW_LIST, ROW_LIST_FILLS)), jsx)).toThrow(
      TemplateFillRequestError,
    );
    const check = filled(
      fill(CHECK, {
        fn: {
          kind: "expression",
          nf: arrow(["name"], expr("Binary", ["==="], [ident("name"), str("y")])),
        },
      }),
    );
    expect(() => placeFilledTemplate(check, jsx)).toThrow(TemplateFillRequestError);
  });

  test("module placement of a const template exports it by name", () => {
    const result = filled(
      fill(GREETING, { text: { kind: "literal", value: "hello" } }, { derivedName: "greeting2" }),
    );
    const outcome = placed(
      [result],
      [{ kind: "module", path: "app/screens/greeting.ts", export: "default" }],
    );
    expect(outcome.verification).toBe("trusted");
    expect(outcome.changed[0]!.text).toContain('export const greeting2 = "hello" as string;');
  });

  test("type-only package imports used by child declarations retain qualified type roots", () => {
    const path = "app/templates/TypedChild.tsx";
    const project = normalize([
      ...SOURCES,
      {
        path,
        source: `${HEADER}
import type { JSX } from "@solidjs/web";
export function TypedChild() {
  const count: number = 0;
  function body(): JSX.Element { return <span>{hole<string>("label")}</span>; }
  return <div data-count={count}>{body()}</div>;
}
`,
      },
    ]);
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === path)!,
      "TypedChild",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const result = filled(
      fill(table("Selection"), {
        detail: {
          kind: "child-template",
          table: prepared.table,
          fills: { label: { kind: "literal", value: "Typed" } },
        },
      }),
    );
    expect(result.imports).toContainEqual({
      source: { kind: "package", specifier: "@solidjs/web" },
      imported: "JSX",
      local: "JSX",
      mode: "type",
    });
    const outcome = placed([result], [{ kind: "module", path: "app/screens/typed.tsx" }]);
    expect(outcome.verification).toBe("trusted");
    expect(outcome.changed[0]!.text).toContain('import type { JSX } from "@solidjs/web";');
    expect(outcome.changed[0]!.text).toContain(": JSX.Element");
    expect(outcome.changed[0]!.file.imports.some((binding) => binding.local === "JSX")).toBe(false);
  });

  test("an optional child hole between two text runs refuses at preparation", () => {
    const source = `${HEADER}\nexport function Between() {\n  return <p>a {hole<string>("x", { required: false })} b</p>;\n}\n`;
    const file = normalize([...SOURCES, { path: "app/templates/Between.tsx", source }]).files.find(
      (entry) => entry.path === "app/templates/Between.tsx",
    )!;
    expect(prepareTemplate(file, "Between")).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_PREPARATION_FAILED",
      reason: "invalid-hole",
      slot: "x",
    });
  });

  test("a hole used as an assignment target is uncovered", () => {
    const result = filled(fill(ASSIGNS, { target: { kind: "scope-binding", name: "o" } }));
    expect(result.uncovered).toEqual([
      { slot: "target", reason: expect.stringContaining("assignment target") },
    ]);
  });

  test("an admitted build-prepared table fills trusted", () => {
    const copy = admitBuildPreparedTemplateTableV1(structuredClone(ROW_LIST) as TemplateSlotTable);
    expect(Object.isFrozen(copy.slots[0]!.occurrences[0]!.path)).toBe(true);
    const result = filled(fill(copy, ROW_LIST_FILLS));
    expect(result.covered).toBe(true);
    expect(isTrustedNfOperandV1(result.operand)).toBe(true);
    expect(
      placed([result], [{ kind: "module", path: "app/screens/admitted.tsx" }]).verification,
    ).toBe("trusted");
  });

  test("scope at depth: a middle template's binding blocks fallback to the outer binding of its name", () => {
    const leaf: TemplateFillValue = {
      kind: "child-template",
      table: LEAF,
      fills: { row: { kind: "scope-binding", name: "row" } },
    };
    const mid: TemplateFillValue = { kind: "child-template", table: MID, fills: { inner: leaf } };
    expect(fill(ROW_LIST, { ...ROW_LIST_FILLS, cell: mid })).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "cell/inner/row",
      binding: "row",
    });
  });

  test("a typeof of a template-local value in type text refuses at preparation", () => {
    const source = `${HEADER}\nexport function Typed() {\n  const n: number = 1;\n  const m: typeof n = n;\n  return <p data-m={m}>{hole<string>("t")}</p>;\n}\n`;
    const file = normalize([...SOURCES, { path: "app/templates/Typed.tsx", source }]).files.find(
      (entry) => entry.path === "app/templates/Typed.tsx",
    )!;
    expect(prepareTemplate(file, "Typed")).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_PREPARATION_FAILED",
      reason: "unsupported-type",
    });
  });

  test("a child template's member read on the parent's props merges into a PropRead and lands trusted", () => {
    const heading: TemplateFillValue = {
      kind: "child-template",
      table: HEADING_CELL,
      fills: { src: { kind: "scope-binding", name: "props" } },
    };
    const result = filled(fill(ROW_LIST, { ...ROW_LIST_FILLS, cell: heading }));
    expect(result.covered).toBe(true);
    const cell = find(
      result.declaration,
      (current) => current.kind === "Element" && current.atoms[0] === "i",
    )[0]!;
    expect(content(cell).map(strip)).toEqual([["PropRead", "heading"]]);
    expect(
      placed([result], [{ kind: "module", path: "app/screens/heading.tsx" }]).verification,
    ).toBe("trusted");
  });

  test("the template NF is never mutated and a forged covered flag gains no trust", () => {
    const before = JSON.stringify(ROW_LIST.nf);
    const result = filled(fill(ROW_LIST, ROW_LIST_FILLS));
    expect(JSON.stringify(ROW_LIST.nf)).toBe(before);
    const forged: FilledTemplate = {
      ...result,
      operand: { kind: "nf", nodes: (result.operand as Exclude<NfOperandV1, string>).nodes },
      covered: true,
    };
    const operations = placeFilledTemplate(forged, {
      kind: "module",
      path: "app/screens/forged.tsx",
    });
    for (const operation of operations) {
      if ("source" in operation && typeof operation.source !== "string")
        expect(isTrustedNfOperandV1(operation.source)).toBe(false);
    }
    expect(placeAndRoundTrip(operations).verification).toBe("direct");
  });
});

describe("child-list fills", () => {
  const parent = table("ListParent");
  const required = table("ListRequired");
  const action = (label: string) => ({
    table: table("InlineAction"),
    fills: {
      label: { kind: "literal" as const, value: label },
      heading: { kind: "scope-binding" as const, name: "heading" },
    },
  });

  test("zero, one and duplicate inline items splice ordered siblings, each its own scope", () => {
    for (const items of [[], [action("First")], [action("First"), action("Second")]]) {
      const result = filled(fill(parent, { items: { kind: "child-list", items } }));
      expect(result.covered).toBe(true);
      expect(result.declarations).toEqual([]);
      const buttons = find(
        result.declaration,
        (node) => node.kind === "Element" && node.atoms[0] === "button",
      );
      expect(buttons.map((button) => button.children.at(-1)!.atoms[0])).toEqual(
        items.map((item) => item.fills.label.value),
      );
      // Sibling items bind `id` in disjoint scopes, so each keeps the template's name.
      const params = buttons.flatMap((button) =>
        find(button, (node) => node.kind === "Param").map((node) => node.atoms[0]),
      );
      expect(params).toEqual(items.map(() => "id"));
      expect(result.privateNames).toEqual({});
      expect(
        placed([result], [{ kind: "module", path: "app/screens/list.tsx" }]).verification,
      ).toBe("trusted");
    }
    const omitted = filled(fill(parent, {}));
    const empty = filled(fill(parent, { items: { kind: "child-list", items: [] } }));
    expect(empty.declaration).toEqual(omitted.declaration);
  });

  test("removing the first keyed child leaves the second's declaration and private names unchanged", () => {
    const child = (key: string) => ({
      key,
      table: table("Stateful"),
      fills: {
        body: {
          kind: "child-template" as const,
          key: `c:${key.slice(2)}read`,
          table: table("ReadHeading"),
          fills: { heading: { kind: "scope-binding" as const, name: "heading" } },
        },
      },
    });
    const first = filled(
      fill(parent, { items: { kind: "child-list", items: [child("c:first"), child("c:second")] } }),
    );
    expect(first.declarations.map((row) => row.name)).toEqual([
      "ListParentItems",
      "ListParentItems2",
    ]);
    const memberNames = (result: FilledTemplate) =>
      result.declarations.map(({ key, use, name }) => ({ key, use, name }));
    const next = filled(
      fill(
        parent,
        { items: { kind: "child-list", items: [child("c:second")] } },
        { memberNames: memberNames(first).filter((row) => row.key !== "c:first") },
      ),
    );
    expect(next.declarations[0]!.name).toBe(first.declarations[1]!.name);
    // A new item placed before a retained one numbers past the retained name instead of taking it.
    const alone = filled(
      fill(parent, { items: { kind: "child-list", items: [child("c:second")] } }),
    );
    const grown = filled(
      fill(
        parent,
        { items: { kind: "child-list", items: [child("c:first"), child("c:second")] } },
        { memberNames: memberNames(alone) },
      ),
    );
    expect(grown.declarations.map((row) => [row.key, row.name])).toEqual([
      ["c:first", "ListParentItems2"],
      ["c:second", "ListParentItems"],
    ]);
    expect(next.declarations[0]!.declaration).toEqual(first.declarations[1]!.declaration);
    expect(() =>
      fill(parent, { items: { kind: "child-list", items: [child("c:first"), child("c:first")] } }),
    ).toThrow(TemplateFillRequestError);
    const assigned = filled(
      fill(parent, { items: { kind: "child-list", items: [action("One"), action("Two")] } }),
    );
    expect(assigned.fills).toEqual(
      filled(fill(parent, { items: { kind: "child-list", items: [action("One"), action("Two")] } }))
        .fills,
    );
    const list = assigned.fills.items;
    if (list?.kind !== "child-list") throw new Error("no filled child list");
    expect(new Set(list.items.map((item) => item.key)).size).toBe(2);
  });

  test("required empty lists hold, wrong kinds refuse, and populated lists preserve surrounding text", () => {
    expect(fill(required, { items: { kind: "child-list", items: [] } })).toEqual({
      kind: "held",
      code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
      missing: ["items"],
    });
    expect(fill(parent, { items: { kind: "child-template", ...action("First") } })).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "items",
    });
    // A literal or an expression for a child list (trial ask-first.2's `{ kind: "literal", value: [] }`)
    // gets the child-list form and the append that adds children in an update.
    const CHILD_LIST =
      '. In an instance.update, add a child and keep the current ones with changes.append: { template: <the template that owns the slot>, slot, children: [{ template: { library: "<Template>" }, fills: { … } }] }. A { kind: "child-list", items: [...] } fill replaces all of the slot\'s children with its items';
    for (const value of [
      { kind: "literal" as const, value: [] },
      { kind: "expression" as const, nf: ident("rows") },
    ])
      expect(fill(parent, { items: value })).toMatchObject({
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: "items",
        reason: `the slot takes a child-list fill, not ${value.kind}${CHILD_LIST}`,
      });
    const result = filled(
      fill(required, {
        items: {
          kind: "child-list",
          items: [
            {
              table: table("LiteralChild"),
              fills: { label: { kind: "literal", value: "Middle" } },
            },
          ],
        },
      }),
    );
    expect(result.covered).toBe(true);
    expect(
      placed([result], [{ kind: "module", path: "app/screens/text-list.tsx" }]).verification,
    ).toBe("trusted");
  });

  test("declared items share typed parent scope with independent names and indexed addresses", () => {
    const item = {
      table: table("Stateful"),
      fills: {
        body: {
          kind: "child-template" as const,
          table: table("ReadHeading"),
          fills: { heading: { kind: "scope-binding" as const, name: "heading" } },
        },
      },
    };
    const result = filled(fill(parent, { items: { kind: "child-list", items: [item, item] } }));
    expect(result.covered).toBe(true);
    expect(result.declarations.map(({ slot, name }) => ({ slot, name }))).toEqual([
      { slot: "items[0]", name: "ListParentItems" },
      { slot: "items[1]", name: "ListParentItems2" },
    ]);
    const elements = find(
      result.declaration,
      (node) => node.kind === "Element" && node.atoms[0].startsWith("ListParentItems"),
    );
    expect(elements.map((element) => strip(attrs(element)[0]!))).toEqual([
      ["Attr", "heading", ["Ident", "heading"]],
      ["Attr", "heading", ["Ident", "heading"]],
    ]);
    expect(
      placed([result], [{ kind: "module", path: "app/screens/declared-list.tsx" }]).verification,
    ).toBe("trusted");
  });

  test("nested lists preserve indexed scope refusals", () => {
    const inner = {
      table: table("ListNested"),
      fills: {
        inner: {
          kind: "child-list" as const,
          items: [
            {
              table: table("ReadHeading"),
              fills: { heading: { kind: "scope-binding" as const, name: "missing" } },
            },
          ],
        },
      },
    };
    expect(fill(parent, { items: { kind: "child-list", items: [inner] } })).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: "items[0]/inner[0]/heading",
      binding: "missing",
    });
  });
});

describe("private names", () => {
  const NAMED_ROWS = table("NamedRows");
  const names = (exported: string): TemplateFillValue => ({
    kind: "child-template",
    key: "c:names",
    table: table("NamesCell"),
    fills: { names: { kind: "external-reference", module: "app/data.ts", export: exported } },
  });
  const literal: TemplateFillValue = {
    kind: "child-template",
    key: "c:names",
    table: table("LiteralChild"),
    fills: { label: { kind: "literal", value: "x" } },
  };
  /** The `<For>` binder's name and the code that reads it. */
  const binder = (result: FilledTemplate): string =>
    find(result.declaration, (node) => node.kind === "Param")[0]!.atoms[0]!;
  const text = (result: FilledTemplate, file: string): string => {
    const outcome = placed([result], [{ kind: "module", path: `app/screens/${file}.tsx` }]);
    expect(outcome.verification).toBe("trusted");
    return outcome.changed[0]!.text;
  };

  test("a template binding is renamed only when a fill placed in its scope reads its name", () => {
    // The inline child reads the import `listNames` inside the binder's scope: the binder moves aside.
    const captured = filled(fill(NAMED_ROWS, { cell: names("listNames") }));
    expect(binder(captured)).toBe("listNames2");
    expect(captured.privateNames).toEqual({ "root/0": { listNames: "listNames2" } });
    const source = text(captured, "named-rows");
    expect(source).toContain("{(listNames2: { name: string }) => (");
    expect(source).toContain("<li title={listNames2.name}>");
    expect(source).toContain("data={listNames}");
    // Another read leaves the template's name in place.
    const quiet = filled(fill(NAMED_ROWS, { cell: names("listNames2") }));
    expect(binder(quiet)).toBe("listNames");
    expect(quiet.privateNames).toEqual({});
    expect(text(quiet, "named-rows-quiet")).toContain("data={listNames2}");
  });

  test("only the binder whose scope holds the capturing read is renamed, not a same-named sibling", () => {
    const binders = (result: FilledTemplate): string[] =>
      find(result.declaration, (node) => node.kind === "Param").map((node) => node.atoms[0]!);
    const captured = filled(fill(table("SiblingRows"), { cell: names("listNames") }));
    expect(binders(captured)).toEqual(["listNames", "listNames2"]);
    // The second binder of the name is recorded apart from the first.
    expect(captured.privateNames).toEqual({ "root/0": { "listNames@2": "listNames2" } });
    const source = text(captured, "sibling-rows");
    expect(source).toMatch(
      /\{\(listNames: \{ name: string \}\) => \(\s*<li title=\{listNames\.name\}>\s*first/u,
    );
    expect(source).toContain("<li title={listNames2.name}>");
    expect(source).toContain("data={listNames}");
    // A refill that captures nothing keeps the recorded name of the second binder only.
    const refill = filled(
      fill(table("SiblingRows"), { cell: literal }, { privateNames: captured.privateNames }),
    );
    expect(binders(refill)).toEqual(["listNames", "listNames2"]);
    expect(refill.privateNames).toEqual(captured.privateNames);
    expect(binders(filled(fill(table("SiblingRows"), { cell: literal })))).toEqual([
      "listNames",
      "listNames",
    ]);
  });

  test("a shadowed outer binder moves aside with the inner one, which would otherwise unshadow it", () => {
    const binders = (result: FilledTemplate): string[] =>
      find(result.declaration, (node) => node.kind === "Param").map((node) => node.atoms[0]!);
    const captured = filled(fill(table("NestedRows"), { cell: names("listNames") }));
    expect(binders(captured)).toEqual(["listNames2", "listNames2"]);
    expect(captured.privateNames).toEqual({
      "root/0": { listNames: "listNames2", "listNames@2": "listNames2" },
    });
    const source = text(captured, "nested-rows");
    expect(source).toContain("<For each={listNames2.rows}>");
    expect(source).toContain("<b title={listNames2.name}>");
    expect(source).toContain("data={listNames}");
  });

  test("a fill reading a parent binding keeps the name a child binds elsewhere", () => {
    const result = filled(
      fill(table("ListParent"), {
        items: {
          kind: "child-list",
          items: [
            {
              table: table("OwnHeading"),
              fills: { heading: { kind: "scope-binding", name: "heading" } },
            },
          ],
        },
      }),
    );
    const button = find(
      result.declaration,
      (node) => node.kind === "Element" && node.atoms[0] === "button",
    )[0]!;
    expect(find(button, (node) => node.kind === "Param").map((node) => node.atoms[0])).toEqual([
      "heading",
    ]);
    expect(strip(attrs(button).find((attr) => attr.atoms[0] === "title")!)).toEqual([
      "Attr",
      "title",
      ["Ident", "heading"],
    ]);
    expect(result.privateNames).toEqual({});
    expect(text(result, "own-heading")).toContain("title={heading}");
  });

  test("a declared child's added props parameter is props, numbered past the names its declaration uses", () => {
    const body: TemplateFillValue = {
      kind: "child-template",
      table: table("ReadHeading"),
      fills: { heading: { kind: "scope-binding", name: "heading" } },
    };
    const parameter = (result: FilledTemplate): string =>
      find(result.declarations[0]!.declaration, (node) => node.kind === "ComponentPropsParam")[0]!
        .atoms[0]!;
    const plain = filled(
      fill(table("Selection"), {
        detail: {
          kind: "child-template",
          key: "c:detail",
          table: table("Stateful"),
          fills: { body },
        },
      }),
    );
    expect(parameter(plain)).toBe("props");
    expect(plain.privateNames).toEqual({});
    const shadowed = filled(
      fill(table("Selection"), {
        detail: {
          kind: "child-template",
          key: "c:detail",
          table: table("PropsStateful"),
          fills: { body },
        },
      }),
    );
    expect(parameter(shadowed)).toBe("props2");
    expect(shadowed.privateNames).toEqual({ "c:detail/0": { "(props)": "props2" } });
    const source = text(shadowed, "props-stateful");
    expect(source).toContain("(props2: { heading: string })");
    expect(source).toContain("data-count={props}");
    expect(source).toContain("{props2.heading}");
  });

  test("a refill keeps a recorded name while it captures nothing", () => {
    const first = filled(fill(NAMED_ROWS, { cell: names("listNames") }));
    const refill = filled(
      fill(NAMED_ROWS, { cell: literal }, { privateNames: first.privateNames }),
    );
    expect(binder(refill)).toBe("listNames2");
    expect(refill.privateNames).toEqual(first.privateNames);
    text(refill, "named-rows-refill");
    // Without the record the binding returns to its template name.
    expect(binder(filled(fill(NAMED_ROWS, { cell: literal })))).toBe("listNames");
  });

  test("a refill replaces a recorded name that would now capture a read", () => {
    const first = filled(fill(NAMED_ROWS, { cell: names("listNames") }));
    const refill = filled(
      fill(NAMED_ROWS, { cell: names("listNames2") }, { privateNames: first.privateNames }),
    );
    expect(binder(refill)).toBe("listNames");
    expect(refill.privateNames).toEqual({});
    expect(text(refill, "named-rows-recaptured")).toContain("data={listNames2}");
    expect(() =>
      fill(NAMED_ROWS, { cell: literal }, { privateNames: { root: { listNames: "x" } } }),
    ).toThrow(TemplateFillRequestError);
  });
});

describe("instanceKey() literals", () => {
  const KEYED = table("KeyedList");
  /** Every string literal of `data-key` attributes in the fill's declarations, in pre-order. */
  const keys = (result: FilledTemplate): string[] =>
    [result.declaration, ...result.declarations.map((row) => row.declaration)]
      .flatMap((root) => find(root, (node) => node.kind === "Attr" && node.atoms[0] === "data-key"))
      .map((attr) => attr.children[0]!)
      .map((value) => (StrLit.is(value) ? StrLit.value(value) : `<${value.kind}>`));
  const label = { label: { kind: "literal", value: "L" } } as const;
  const keyed = (key?: string): TemplateFillValue => ({
    kind: "child-template",
    ...(key === undefined ? {} : { key }),
    table: KEYED,
    fills: label,
  });

  test("a root's literal names the template, instance and root address; it is not a slot", () => {
    expect(KEYED.slots.map((row) => row.id)).toEqual(["label"]);
    const first = filled(fill(KEYED, label));
    expect(keys(first)).toEqual(["KeyedList i:a/root/0;"]);
    expect(first.covered).toBe(true);
    expect(placed([first], [{ kind: "module", path: "app/screens/keyed.tsx" }]).verification).toBe(
      "trusted",
    );
    expect(keys(filled(fill(KEYED, label, { instanceKey: "b" })))).toEqual([
      "KeyedList i:b/root/0;",
    ]);
    expect(keys(filled(fill(KEYED, label, { program: "notes-app" })))).toEqual([
      "KeyedList notes-app/i:a/root/0;",
    ]);
    expect(() => fill(KEYED, label, { program: "Notes;" })).toThrow(TemplateFillRequestError);
  });

  test("an update or rename of the same instance keeps every literal", () => {
    const first = filled(
      fill(table("RepeatedChild"), {
        detail: { kind: "child-template", table: table("KeyedStateful"), fills: { body: keyed() } },
      }),
    );
    const again = filled(
      fill(table("RepeatedChild"), first.fills, {
        name: "Renamed",
        memberNames: first.declarations.map(({ key, use }, index) => ({
          key,
          use,
          name: `Kept${index}`,
        })),
      }),
    );
    expect(keys(again)).toEqual(keys(first));
  });

  test("each child use and each child of one tree gets a distinct literal", () => {
    const repeated = filled(
      fill(table("RepeatedChild"), {
        detail: {
          kind: "child-template",
          key: "c:outer",
          table: table("KeyedStateful"),
          fills: { body: keyed("c:inner") },
        },
      }),
    );
    // Declared KeyedStateful members, each with its inline KeyedList child: two uses of each key.
    expect(keys(repeated).sort()).toEqual([
      "KeyedList i:a/c:inner/0;",
      "KeyedList i:a/c:inner/1;",
      "KeyedStateful i:a/c:outer/0;",
      "KeyedStateful i:a/c:outer/1;",
    ]);
    const list = filled(
      fill(table("ListParent"), {
        items: {
          kind: "child-list",
          items: [
            { key: "c:one", table: KEYED, fills: label },
            { key: "c:two", table: KEYED, fills: label },
          ],
        },
      }),
    );
    expect(keys(list)).toEqual(["KeyedList i:a/c:one/0;", "KeyedList i:a/c:two/0;"]);
    expect(
      placed([list], [{ kind: "module", path: "app/screens/keyed-list.tsx" }]).verification,
    ).toBe("trusted");
  });

  test("no literal is a prefix of another", () => {
    const of = (instanceKey: string, use: number, key = "root") =>
      templateInstanceRouterKeyV1({
        program: null,
        template: "RecordList",
        instanceKey,
        member: { key, use },
      });
    const literals = [
      of("a", 1),
      of("a", 10),
      of("ab", 1),
      of("a", 1, "c:x"),
      of("a", 1, "c:xy"),
      templateInstanceRouterKeyV1({
        template: "RecordList",
        instanceKey: "a",
        program: "p",
        member: { key: "root", use: 1 },
      }),
    ];
    for (const left of literals) {
      for (const right of literals) if (left !== right) expect(right.startsWith(left)).toBe(false);
    }
    expect(of("a", 1)).not.toContain("~karst~");
  });
});

describe("filled template source maps", () => {
  function prepared(name: string, body: string): TemplateSlotTable {
    const file = normalize([
      SOURCES[0]!,
      { path: templatePath(name), source: `${HEADER}\n${body}` },
    ]).files.find((file) => file.path === templatePath(name))!;
    const result = prepareTemplate(file, name);
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result.table;
  }

  function paths(root: NormNode, predicate: (node: NormNode) => boolean): number[][] {
    const result: number[][] = [];
    const walk = (node: NormNode, path: number[]): void => {
      if (predicate(node)) result.push(path);
      forEachChild(node, (child, index) => walk(child, [...path, index]));
    };
    walk(root, []);
    return result;
  }

  function assertEndpoints(result: FilledTemplate): void {
    for (const entry of [...result.nodeMap, ...result.stateSites]) {
      const root =
        entry.member.key === "root"
          ? result.declaration
          : result.declarations.find(
              (row) => row.key === entry.member.key && row.use === entry.member.use,
            )?.declaration;
      expect(root, JSON.stringify(entry)).toBeDefined();
      expect(nodeAtPath(root!, entry.filledPath), JSON.stringify(entry)).toBeDefined();
    }
  }

  test("lists aliased state calls and component elements without claiming shadowed calls", () => {
    const template = prepared(
      "ResolvedSites",
      `import { createSignal as signal } from "solid-js";
import * as stores from "solid-js/store";
export function ResolvedSites() {
  const [count] = signal(0);
  const [state] = stores.createStore({ count: 0 });
  function shadow(signal: () => number) { return signal(); }
  return <section><Badge text={String(count())} /></section>;
}`,
    );
    expect(template.stateSites.map((site) => site.kind)).toEqual([
      "createSignal",
      "createStore",
      "component",
    ]);
    for (const site of template.stateSites) {
      expect(nodeAtPath(template.nf, site.path)?.kind).toBe(
        site.kind === "component" ? "Element" : "Call",
      );
    }
    expect(Object.isFrozen(template.stateSites[0]!.path)).toBe(true);
  });

  test("ordinary nodes and inline child identities survive optional removal and list insertion", () => {
    const template = prepared(
      "MappedList",
      `export function MappedList() {
  const label: string = "unchanged";
  return <main title={hole<string>("title", { required: false })}>
    {hole<JSX.Element[]>("items", { required: false })}<Badge text={label} />
  </main>;
}`,
    );
    const child = (key: string) => ({
      key,
      table: table("LiteralChild"),
      fills: { label: { kind: "literal" as const, value: key } },
    });
    const before = filled(
      fill(template, {
        title: { kind: "literal", value: "shown" },
        items: { kind: "child-list", items: [child("c:kept")] },
      }),
    );
    const after = filled(
      fill(template, { items: { kind: "child-list", items: [child("c:new"), child("c:kept")] } }),
    );
    assertEndpoints(before);
    assertEndpoints(after);
    const statement = paths(template.nf, (node) => VarDecl.is(node))[0]!;
    expect(
      after.nodeMap.find(
        (row) => row.origin.key === "root" && row.templatePath.join() === statement.join(),
      )?.filledPath,
    ).toEqual(statement);
    const sourceElement = paths(
      table("LiteralChild").nf,
      (node) => Element.is(node) && Element.tag(node) === "span",
    )[0]!;
    const oldSpan = before.nodeMap.find(
      (row) => row.origin.key === "c:kept" && row.templatePath.join() === sourceElement.join(),
    )!;
    const nextSpan = after.nodeMap.find(
      (row) => row.origin.key === "c:kept" && row.templatePath.join() === sourceElement.join(),
    )!;
    expect(nextSpan.member).toEqual({ key: "root", use: 0 });
    expect(nextSpan.origin).toEqual(oldSpan.origin);
    expect(nextSpan.filledPath).not.toEqual(oldSpan.filledPath);
    expect(nodeAtPath(after.declaration, nextSpan.filledPath)).toMatchObject({
      kind: "Element",
      atoms: ["span"],
    });
    const badge = template.stateSites.find((site) => site.kind === "component")!;
    expect(
      after.stateSites.find((row) => row.templatePath.join() === badge.path.join()),
    ).toMatchObject({ kind: "component", role: "node" });
  });

  test("optional first child use leaves the surviving second use and its descendants stable", () => {
    const template = prepared(
      "OptionalUses",
      `import { optionalMember } from "karst/templates";
export function OptionalUses() {
  const parts = [optionalMember(hole<boolean>("first"), <section>{hole<JSX.Element>("child")}</section>),
    <section>{hole<JSX.Element>("child")}</section>];
  return <main>{parts}</main>;
}`,
    );
    const counter = prepared(
      "MappedCounter",
      `import { createSignal } from "solid-js";
export function MappedCounter() {
  const [count] = createSignal(0);
  return <button>{count()}{hole<JSX.Element>("body")}</button>;
}`,
    );
    const child = {
      kind: "child-template" as const,
      key: "c:counter",
      table: counter,
      fills: {
        body: {
          kind: "child-template" as const,
          key: "c:grand",
          table: table("Stateful"),
          fills: {
            body: {
              kind: "child-template" as const,
              key: "c:read",
              table: table("LiteralChild"),
              fills: { label: { kind: "literal" as const, value: "grandchild" } },
            },
          },
        },
      },
    };
    const before = filled(fill(template, { first: { kind: "literal", value: true }, child }));
    expect(before.declarations.map((row) => row.name)).toEqual([
      "OptionalUsesChild",
      "OptionalUsesChildBody",
      "OptionalUsesChild2",
      "OptionalUsesChild2Body",
    ]);
    const after = filled(
      fill(
        template,
        { first: { kind: "literal", value: false }, child },
        { memberNames: before.declarations.map(({ key, use, name }) => ({ key, use, name })) },
      ),
    );
    expect(before.declarations.map((row) => [row.key, row.use])).toEqual([
      ["c:counter", 0],
      ["c:grand", 0],
      ["c:counter", 1],
      ["c:grand", 1],
    ]);
    expect(after.declarations.map((row) => [row.key, row.use])).toEqual([
      ["c:counter", 1],
      ["c:grand", 1],
    ]);
    expect(after.declarations.map((row) => row.declaration)).toEqual(
      before.declarations.slice(2).map((row) => row.declaration),
    );
    expect(after.stateSites.filter((row) => row.kind === "createSignal")).toMatchObject([
      { origin: { key: "c:counter", use: 1 }, member: { key: "c:counter", use: 1 }, role: "node" },
    ]);
    expect(
      after.stateSites.filter((row) => row.role === "mount" && row.origin.key === "c:counter"),
    ).toMatchObject([
      { origin: { key: "c:counter", use: 1 }, member: { key: "root", use: 0 }, templatePath: [] },
    ]);
    assertEndpoints(before);
    assertEndpoints(after);
  });

  test("an optional attribute is removed whole for false and is its bare value for true", () => {
    const path = templatePath("OptionalAttribute");
    const template = prepareTemplate(
      normalize([
        SOURCES[0]!,
        SOURCES[1]!,
        {
          path,
          source: `${HEADER}import { optionalMember } from "karst/templates";
import { listNames } from "../data";
export function OptionalAttribute() {
  return (
    <Badge
      text="kept"
      data={optionalMember(hole<boolean>("names", { required: false }), () => [...listNames(), hole<string>("extra")])}
      count={1}
    />
  );
}`,
        },
      ]).files.find((file) => file.path === path)!,
      "OptionalAttribute",
    );
    if (!template.ok) throw new Error(JSON.stringify(template));
    const { table: attribute } = template;
    const marker = attribute.optionalMembers![0]!.path;
    expect(nodeAtPath(attribute.nf, marker.slice(0, -1))?.kind).toBe("Attr");
    const text = (result: FilledTemplate) =>
      placed([result], [{ kind: "module", path: "app/screens/optional.tsx", export: "default" }])
        .changed[0]!.text;
    // Left out or false: the attribute goes whole, and the slots only its value read are not
    // required.
    const off: readonly Readonly<Record<string, TemplateFillValue>>[] = [
      {},
      { names: { kind: "literal", value: false } },
    ];
    for (const fills of off) {
      const removed = filled(fill(attribute, fills));
      expect(removed.covered).toBe(true);
      const printed = text(removed);
      expect(printed).toContain('<Badge text="kept" count={1} />');
      expect(printed).not.toMatch(/data=|listNames|optionalMember|hole/u);
      assertEndpoints(removed);
    }
    // True: the attribute's value is the marker's value, whose slots are then required, and a
    // fill inside its arrow stays covered.
    expect(fill(attribute, { names: { kind: "literal", value: true } })).toEqual({
      kind: "held",
      code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
      missing: ["extra"],
    });
    const on = filled(
      fill(attribute, {
        names: { kind: "literal", value: true },
        extra: { kind: "literal", value: "b" },
      }),
    );
    expect(on.covered).toBe(true);
    const printed = text(on);
    expect(printed).toContain('<Badge text="kept" data={() => [...listNames(), "b"]} count={1} />');
    expect(printed).toContain('import { listNames } from "../data";');
    expect(printed).not.toMatch(/optionalMember|hole/u);
    assertEndpoints(on);
  });

  // A template module beside the badge and data modules; `marker` writes an optional member.
  const optionalTable = (name: string, body: string): TemplateSlotTable => {
    const path = templatePath(name);
    const source = `${HEADER}import { optionalMember } from "karst/templates";
import { listNames } from "../data";
export function ${name}() {
  return ${body};
}`;
    const prepared = prepareTemplate(
      normalize([SOURCES[0]!, SOURCES[1]!, { path, source }]).files.find(
        (file) => file.path === path,
      )!,
      name,
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    return prepared.table;
  };
  const marker = (name: string, value: string) =>
    `optionalMember(hole<boolean>("${name}", { required: false }), ${value})`;
  const on = { kind: "literal", value: true } as const;
  const placedText = (result: FilledTemplate) =>
    placed([result], [{ kind: "module", path: "app/screens/optional.tsx", export: "default" }])
      .changed[0]!.text;

  test.each<{
    name: string;
    body: string;
    fills: Readonly<Record<string, TemplateFillValue>>;
    printed: string;
  }>([
    {
      name: "two markers on one element, the first removed",
      body: `<Badge text="t" data={${marker("a", '"x"')}} count={${marker("b", "2")}} />`,
      fills: { b: on },
      printed: '<Badge text="t" count={2} />',
    },
    {
      name: "a marker on a platform element",
      body: `<b title={${marker("a", '"x"')}} class="c" />`,
      fills: {},
      printed: '<b class="c" />',
    },
    {
      name: "a marker on a platform element, kept",
      body: `<b title={${marker("a", '"x"')}} class="c" />`,
      fills: { a: on },
      printed: '<b title="x" class="c" />',
    },
    {
      name: "a removal before a later attribute's hole",
      body: `<Badge data={${marker("a", '"x"')}} text={hole<string>("label")} />`,
      fills: { label: { kind: "literal", value: "L" } },
      printed: '<Badge text="L" />',
    },
    {
      name: "an array marker and an attribute marker, the element kept",
      body: `<Badge text="t" data={["a", ${marker("b", '"c"')}]} count={${marker("n", "1")}} />`,
      fills: { b: on },
      printed: '<Badge text="t" data={["a", "c"]} />',
    },
    {
      name: "an array marker and an attribute marker, the attribute kept",
      body: `<Badge text="t" data={["a", ${marker("b", '"c"')}]} count={${marker("n", "1")}} />`,
      fills: { n: on },
      printed: '<Badge text="t" data={["a"]} count={1} />',
    },
  ])("optional attributes: $name", ({ name, body, fills, printed }) => {
    const table = optionalTable(`OptionalCase${name.replaceAll(/\W/gu, "")}`, body);
    const result = filled(fill(table, fills));
    expect(result.covered).toBe(true);
    expect(placedText(result)).toContain(printed);
    assertEndpoints(result);
  });

  test("a removed optional member takes the imports only it read", () => {
    const imported = /import \{[^}]*listNames[^}]*\} from "\.\.\/data"/u;
    // Each body; the members preparation lists for `listNames`; fills and whether it is imported.
    const cases: readonly {
      body: string;
      members?: readonly number[];
      fills: readonly [Readonly<Record<string, TemplateFillValue>>, boolean][];
    }[] = [
      // Read only inside the member.
      {
        body: `<Badge text="t" data={${marker("a", "listNames")}} />`,
        members: [0],
        fills: [
          [{}, false],
          [{ a: on }, true],
        ],
      },
      // Also read outside, as a value and as a `typeof` type.
      {
        body: `<Badge text="t" count={listNames().length} data={${marker("a", "listNames")}} />`,
        fills: [[{}, true]],
      },
      {
        body: `<Badge text="t" data={[] as ReturnType<typeof listNames>} count={${marker("a", "listNames().length")}} />`,
        fills: [[{}, true]],
      },
      // Two members: the import goes with the last of them.
      {
        body: `<Badge text="t" data={${marker("a", "listNames")}} count={${marker("b", "listNames().length")}} />`,
        members: [0, 1],
        fills: [
          [{}, false],
          [{ a: on }, true],
          [{ b: on }, true],
        ],
      },
      // Nested: the inner member reads it, and goes with the outer one.
      {
        body: `<Badge text="t" data={${marker("a", `[${marker("b", "listNames")}]`)}} />`,
        members: [1],
        fills: [
          [{ b: on }, false],
          [{ a: on }, false],
          [{ a: on, b: on }, true],
        ],
      },
    ];
    cases.forEach(({ body, members, fills }, index) => {
      const table = optionalTable(`OptionalImport${String(index)}`, body);
      const row = table.imports.findIndex((entry) => entry.local === "listNames");
      expect(table.optionalImports, body).toEqual(
        members === undefined ? undefined : [{ row, members }],
      );
      for (const [values, kept] of fills)
        expect(imported.test(placedText(filled(fill(table, values)))), body).toBe(kept);
    });
    // A child template importing the same name keeps its own row.
    const child = optionalTable("OptionalChild", '<Badge text="c" data={listNames} />');
    const parent = optionalTable(
      "OptionalParent",
      `<section>{hole<JSX.Element>("child")}<Badge text="p" data={${marker("a", "listNames")}} /></section>`,
    );
    const printed = placedText(
      filled(fill(parent, { child: { kind: "child-template", table: child, fills: {} } })),
    );
    expect(printed).toMatch(imported);
    expect(printed).toContain('<Badge text="c" data={listNames} />');
    expect(printed).toContain('<Badge text="p" />');
  });

  test("nullish unwrapping maps only the selected source subtree", () => {
    const template = prepared(
      "MappedDefault",
      `export function MappedDefault() {
  const label = hole<string>("label", { required: false }) ?? "fallback";
  return <p>{label}</p>;
}`,
    );
    const fallback = paths(
      template.nf,
      (node) => StrLit.is(node) && StrLit.value(node) === "fallback",
    )[0]!;
    const absent = filled(fill(template, {}));
    const present = filled(fill(template, { label: { kind: "literal", value: "chosen" } }));
    const mapped = absent.nodeMap.find((row) => row.templatePath.join() === fallback.join())!;
    expect(StrLit.value(nodeAtPath(absent.declaration, mapped.filledPath) as never)).toBe(
      "fallback",
    );
    expect(present.nodeMap.some((row) => row.templatePath.join() === fallback.join())).toBe(false);
    assertEndpoints(absent);
    assertEndpoints(present);
  });

  test("reserved previous child keys cannot be reminted for a new missing key", () => {
    const parent = table("ListParent");
    const item = {
      table: table("LiteralChild"),
      fills: { label: { kind: "literal" as const, value: "child" } },
    };
    const before = filled(fill(parent, { items: { kind: "child-list", items: [item] } }));
    const old = before.fills.items;
    if (old?.kind !== "child-list") throw new Error("no child list");
    const key = old.items[0]!.key!;
    const next = filled(
      fill(
        parent,
        { items: { kind: "child-list", items: [item] } },
        { reservedChildKeys: new Set([key]) },
      ),
    );
    expect(next.fills.items).not.toEqual(old);
    expect(filled(fill(parent, before.fills, { reservedChildKeys: new Set([key]) })).fills).toEqual(
      before.fills,
    );
  });

  test("inline state calls retain logical child origins below the physical root", () => {
    const inline = prepared(
      "InlineSignal",
      `import { createSignal } from "solid-js";
export function InlineSignal() {
  return <button onClick={() => { const [count] = createSignal(0); return count(); }}>count</button>;
}`,
    );
    const result = filled(
      fill(table("ListParent"), {
        items: {
          kind: "child-list",
          items: [
            { key: "c:one", table: inline, fills: {} },
            { key: "c:two", table: inline, fills: {} },
          ],
        },
      }),
    );
    const calls = result.stateSites.filter((row) => row.kind === "createSignal");
    expect(calls.map((row) => row.origin)).toEqual([
      { key: "c:one", use: 0 },
      { key: "c:two", use: 0 },
    ]);
    expect(calls.map((row) => row.member)).toEqual([
      { key: "root", use: 0 },
      { key: "root", use: 0 },
    ]);
    expect(calls[0]!.templatePath).toEqual(calls[1]!.templatePath);
    expect(calls[0]!.filledPath).not.toEqual(calls[1]!.filledPath);
    assertEndpoints(result);
  });

  test("root boundary props keep the original params and body node paths", () => {
    const template = table("ReadHeadingProps");
    const placement = {
      kind: "jsx",
      path: templatePath("Selection"),
      parent: { kind: "component", path: templatePath("Selection"), name: "Selection" },
      placement: { kind: "last" },
    } as const;
    const result = filled(
      fill(
        template,
        { heading: { kind: "scope-binding", name: "heading" } },
        {
          site: templatePlacementSiteV1(PROJECT.files, placement),
        },
      ),
    );
    assertEndpoints(result);
    const label = paths(template.nf, (node) => node.kind === "PropRead")[0]!;
    expect(
      result.nodeMap.find((row) => row.templatePath.join() === label.join())?.filledPath,
    ).toEqual(label);
    expect(nodeAtPath(result.declaration, label)).toMatchObject({
      kind: "PropRead",
      atoms: ["label"],
    });
  });
});

describe("printed values", () => {
  function prepared(name: string, body: string): TemplateSlotTable {
    const file = normalize([
      SOURCES[0]!,
      { path: templatePath(name), source: `${HEADER}\n${body}` },
    ]).files.find((file) => file.path === templatePath(name))!;
    const result = prepareTemplate(file, name);
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result.table;
  }

  /** Each place as `slot kind node`, the node its path names, by member address. */
  function places(result: FilledTemplate): Record<string, string[]> {
    return Object.fromEntries(
      Object.entries(result.prints.places).map(([address, rows]) => {
        const [key, use] = address.split("/");
        const root =
          key === "root"
            ? result.declaration
            : result.declarations.find((row) => row.key === key && row.use === Number(use))!
                .declaration;
        return [
          address,
          rows.map((row) => {
            const node = nodeAtPath(root, row.path)!;
            return `${row.slot} ${row.kind} ${node.kind}:${node.atoms[0]}`;
          }),
        ];
      }),
    );
  }

  const PRINTED = `import { pageTitle, RecordListView } from "karst/catalog";
export function Printed() {
  const size = hole<"small" | "large">("size", { required: false });
  const unused = hole<string>("note", { required: false });
  const shout = (text: string): string => text.toUpperCase();
  return (
    <main class={size === "large" ? "text-4xl" : "text-2xl"} data-shout={shout(hole<string>("shouted"))}>
      <title>{pageTitle(hole<string>("title", { required: false }) ?? "Home")}</title>
      <h1>{hole<string>("title", { required: false }) ?? "Home"}</h1>
      {hole<string>("eyebrow", { required: false }) && <p>{hole<string>("eyebrow", { required: false })}</p>}
      <a aria-label={hole<string>("label")}>x</a>
      <RecordListView emptyText={hole<string>("label")} createLabel={hole<string>("label")} />
      <Badge text={hole<string>("badge")} />
      <p title={\`\${hole<string>("label")}!\`}>x</p>
      {hole<string>("mode") === "dark" ? <i>dark</i> : <b>light</b>}
    </main>
  );
}`;
  const literal = (value: string): TemplateFillValue => ({ kind: "literal", value });
  /** The package props shown as text, as a caller passes `@karst/catalog`'s table. */
  const SHOWN = {
    "karst/catalog": { RecordListView: { emptyText: "verbatim", createLabel: "formatted" } },
  } as const;
  const FILLS = {
    size: literal("large"),
    note: literal("Kept"),
    title: literal("Your recipes"),
    eyebrow: literal("The recipe box"),
    label: literal("Add recipe"),
    mode: literal("dark"),
    shouted: literal("Loud"),
    badge: literal("New"),
  };

  test("each literal string fill's places: text, prop, expression, formatted; any other use decides", () => {
    const result = filled(fill(prepared("Printed", PRINTED), FILLS, { shownTextProps: SHOWN }));
    expect(places(result)).toEqual({
      "root/0": [
        "title expression StrLit:Your recipes",
        "title text JsxText:Your recipes",
        "eyebrow text JsxText:The recipe box",
        "label prop StrLit:Add recipe",
        "label prop StrLit:Add recipe",
        "label formatted StrLit:Add recipe",
        "label formatted StrLit:Add recipe!",
      ],
    });
    // `RecordListView` shows `createLabel` inside a longer text: `formatted`, not `decides`.
    // `size === "large"` and `mode === "dark"` fold away; a template's own function reads
    // `shouted`, a project component `badge`; `note` is dead code, printed nowhere.
    expect(result.prints.decides).toEqual(["badge", "mode", "shouted", "size"]);
  });

  test("a rename keeps every place; an unfilled slot prints nowhere", () => {
    const template = prepared("Printed", PRINTED);
    const named = filled(fill(template, FILLS, { name: "Other", shownTextProps: SHOWN }));
    expect(named.prints).toEqual(filled(fill(template, FILLS, { shownTextProps: SHOWN })).prints);
    const { title: _title, eyebrow: _eyebrow, ...rest } = FILLS;
    expect(places(filled(fill(template, rest, { shownTextProps: SHOWN })))["root/0"]).toEqual([
      "label prop StrLit:Add recipe",
      "label prop StrLit:Add recipe",
      "label formatted StrLit:Add recipe",
      "label formatted StrLit:Add recipe!",
    ]);
  });

  const CATALOG_IMPORT = `import { RecordListView } from "karst/catalog";\n`;
  /** The places and decided slots of a one-slot template `T` filled with `a`. */
  function printedOf(body: string, value = "Aa") {
    const result = filled(
      fill(
        prepared("T", `${CATALOG_IMPORT}${body}`),
        { a: literal(value) },
        { shownTextProps: SHOWN },
      ),
    );
    return { places: places(result)["root/0"] ?? [], decides: result.prints.decides };
  }
  const A = `hole<string>("a")`;

  test.each([
    ["a list's includes", `{["x", "y"].includes(${A}) ? <i>in</i> : <b>out</b>}`],
    ["a method on the value", `{${A}.startsWith("B") ? <i>B</i> : null}`],
    ["a comparison the fold cannot decide", `{${A}.localeCompare("m") > 0 ? <i /> : null}`],
    ["a member read", `<p>{${A}.length}</p>`],
    ["a regex test", `{/^A/.test(${A}) ? <i>A</i> : null}`],
    ["a computed key", `<p>{({ x: "X" } as Record<string, string>)[${A}]}</p>`],
    ["an object's key", `<p data-m={JSON.stringify({ [${A}]: 1 })}>m</p>`],
    ["a spread object", `<p {...{ title: ${A} }}>s</p>`],
    ["a comparison with an unknown value", `{String(Math.random()) === ${A} ? <i /> : null}`],
    ["a project component's prop", `<Badge text={${A}} />`],
    ["a link's href", `<a href={${A}}>x</a>`],
    ["a class", `<p class={${A}}>x</p>`],
    ["an id", `<p id={${A}}>x</p>`],
    ["a style", `<p style={${A}}>x</p>`],
    ["a label's for", `<label for={${A}}>x</label>`],
    ["a data attribute", `<p data-x={${A}}>x</p>`],
    ["a select's value", `<select value={${A}}><option value="o">o</option></select>`],
    ["an option's value", `<select><option value={${A}}>o</option></select>`],
    ["a style element's content", `<style>{${A}}</style>`],
    ["a package component's prop it does not declare shown", `<RecordListView newHint={${A}} />`],
    ["a package component's children", `<RecordListView>{${A}}</RecordListView>`],
    [
      "a function the template names like a printing call",
      `<title>{((pageTitle: (text: string) => string) => pageTitle(${A}))((text) => text)}</title>`,
    ],
  ])("%s decides", (_name, use) => {
    expect(printedOf(`export function T() { return <div><h1>{${A}}</h1>${use}</div>; }`)).toEqual({
      places: ["a text JsxText:Aa"],
      decides: ["a"],
    });
  });

  test.each([
    ["an object binder", `const label = { text: ${A} };`, `{label.text === "x" ? <i /> : null}`],
    ["a destructured binder", `const { text } = { text: ${A} };`, `{text === "x" ? <i /> : null}`],
    [
      "a let binder, through an alias",
      `let mode = ${A}; const picked = mode;`,
      `{picked === "z" ? <i /> : null}`,
    ],
    [
      "a function the template defines",
      `const isDark = (v: string) => v === "dark";`,
      `{isDark(${A}) ? <i /> : null}`,
    ],
    [
      "a component the template defines",
      `const Inner = (props: { value: string }) => props.value === "q" ? <b>q</b> : <b>{props.value}</b>;`,
      `<Inner value={${A}} />`,
    ],
    [
      "a binder an unknown value is compared with",
      `const t = ${A};`,
      `{String(Math.random()) === t ? <i /> : null}`,
    ],
  ])("%s decides", (_name, binders, use) => {
    expect(
      printedOf(`export function T() { ${binders} return <div><h1>{${A}}</h1>${use}</div>; }`),
    ).toEqual({ places: ["a text JsxText:Aa"], decides: ["a"] });
  });

  test("an HTML element's text attributes and a package component's declared props print", () => {
    expect(
      printedOf(
        `export function T() { return <div><img alt={${A}} /><input placeholder={${A}} /><a title={${A}} aria-label={${A}}>x</a><RecordListView emptyText={${A}} /></div>; }`,
      ),
    ).toEqual({ places: Array(5).fill("a prop StrLit:Aa"), decides: [] });
    // Without the caller's table no package prop prints.
    expect(
      filled(
        fill(
          prepared(
            "T",
            `${CATALOG_IMPORT}export function T() { return <RecordListView emptyText={${A}} />; }`,
          ),
          {
            a: literal("Aa"),
          },
        ),
      ).prints,
    ).toEqual({ places: {}, decides: ["a"] });
  });

  test("a package component's prop declared formatted records a formatted place", () => {
    expect(
      printedOf(`export function T() { return <RecordListView createLabel={${A}} />; }`),
    ).toEqual({ places: ["a formatted StrLit:Aa"], decides: [] });
  });

  test("a truthiness test a binder's value meets prints and decides nothing", () => {
    // A `let` binder is not folded, so each test stays in the code.
    for (const test of [`{t ? <i /> : null}`, `{t && <i />}`])
      expect(
        printedOf(`export function T() { let t = ${A}; return <div><h1>{t}</h1>${test}</div>; }`),
        test,
      ).toEqual({ places: ["a expression StrLit:Aa"], decides: [] });
  });

  test("a value prints through a branch, a binder read only where values print, and a known part of a template literal", () => {
    // A branch's value prints where the branch does; a truthiness test decides nothing.
    expect(
      printedOf(
        `export function T() { const on = Math.random() > 0.5; return <h1 title={on ? ${A} : "b"}>{on && ${A}}{${A} ? <em>has</em> : <em>none</em>}</h1>; }`,
      ),
    ).toEqual({ places: ["a prop StrLit:Aa", "a expression StrLit:Aa"], decides: [] });
    // An `if` true without an `else` stays, its test the value.
    expect(
      printedOf(
        `export function T() { let shown = "n"; if (${A}) shown = "d"; return <h1 data-s={shown}>{${A}}</h1>; }`,
      ),
    ).toEqual({ places: ["a text JsxText:Aa"], decides: [] });
    expect(
      printedOf(`export function T() { const t = ${A}; return <a title={t}>{t}</a>; }`),
    ).toEqual({ places: ["a expression StrLit:Aa"], decides: [] });
    // `props.n` stays unknown: the literal keeps it, with the value joined into its text.
    expect(
      printedOf(
        `export function T() { const props = { n: Math.random() }; return <div><h1>{${A}}</h1><p title={\`\${${A}} (\${props.n})\`}>x</p></div>; }`,
      ),
    ).toEqual({ places: ["a text JsxText:Aa", "a formatted TemplateLit:Aa ("], decides: [] });
    // `t || "x"` is `t`'s value copied in place; the binder, then unread, goes.
    expect(
      printedOf(`export function T() { const t = ${A}; return <h1>{t || "x"}</h1>; }`),
    ).toEqual({ places: ["a text JsxText:Aa"], decides: [] });
  });

  test("a binder's value: its initializer is the place, and a comparison or switch through it decides", () => {
    const template = prepared(
      "Bound",
      `export function Bound() {
  const heading = hole<string>("heading");
  const tone = hole<string>("tone");
  const kind = hole<string>("kind");
  let shown = "";
  switch (kind) {
    case "a":
      shown = "A";
      break;
    default:
      shown = "B";
  }
  return <section data-tone={tone === "dark" ? "d" : "l"} data-s={shown}><h2>{heading}</h2></section>;
}`,
    );
    const result = filled(
      fill(template, {
        heading: literal("Plans"),
        tone: literal("dark"),
        kind: literal("a"),
      }),
    );
    expect(places(result)["root/0"]).toContain("heading expression StrLit:Plans");
    expect(result.prints.decides).toEqual(["kind", "tone"]);
  });

  test("an inline child's places land in its parent; a declared child's under its own address", () => {
    const declared = prepared(
      "DeclaredCard",
      `export function DeclaredCard() {
  const marker: string = "card";
  return <article data-m={marker}><h3>{hole<string>("heading")}</h3></article>;
}`,
    );
    const result = filled(
      fill(table("ListParent"), {
        items: {
          kind: "child-list",
          items: [
            { key: "c:one", table: table("LiteralChild"), fills: { label: literal("Inline") } },
            { key: "c:two", table: declared, fills: { heading: literal("Declared") } },
          ],
        },
      }),
    );
    expect(places(result)).toEqual({
      "root/0": ["items[0]/label text JsxText:Inline"],
      "c:two/0": ["items[1]/heading text JsxText:Declared"],
    });
    expect(result.prints.decides).toEqual([]);
  });
});
