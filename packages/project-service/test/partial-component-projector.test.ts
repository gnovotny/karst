import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import ts from "@typescript/typescript6";
import {
  createPartialComponentProjectorV1,
  createPartialImportStandInsV1,
  verifyPartialComponentManifestV1,
  partialComponentDestinationPathV1,
  partialComponentExecutionHeaderV1,
  partialComponentRevealV1,
  partialComponentSiteV1,
  type PartialComponentBindingV1,
  type PartialComponentProjectionV1,
} from "../src/partial-component-projector.js";
import type { AuthoredSiteRef, AuthoredSiteRosterRow } from "@karst/atlas";

/** The stand-in a streamed preview renders for component `name`: a dashed outline labelled with it. */
const outline = (name: string) =>
  `return <div data-karst-stand-in="${name}" style={{ border: "1px dashed currentColor", "border-radius": "6px", opacity: "0.4", padding: "12px", margin: "4px 0", font: "12px ui-monospace, monospace" }}>${name}</div>;`;

const binding: PartialComponentBindingV1 = {
  callId: "call-1",
  target: { kind: "program", programId: "demo" },
  basis: { kind: "program", intent: "create", head: null },
  destination: "karst-programs/demo/Main.tsx",
  workingSourceId: "working-source-1",
  draftGeneration: 2,
};
function candidate(value: PartialComponentProjectionV1) {
  expect(value.kind).toBe("candidate");
  if (value.kind !== "candidate") throw new Error(JSON.stringify(value));
  const parsed = ts.createSourceFile(
    "main.tsx",
    value.source,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TSX,
  );
  expect(
    (parsed as ts.SourceFile & { parseDiagnostics: readonly unknown[] }).parseDiagnostics,
  ).toEqual([]);
  return value;
}
const project = (source: string) => createPartialComponentProjectorV1(binding).project(source);

describe("qualified partial component source", () => {
  it("exposes received nested children while holding an entire unfinished element", () => {
    const prefix = 'export function App(){ return (<main><h1>Tasks</h1><form><input title="';
    const value = candidate(project(prefix));
    expect(value.source).toBe(
      "export function App(){ return (<main><h1>Tasks</h1><form>{null}</form></main>);\n}",
    );
    expect(value.manifest.pending.some((row) => row.reason.includes("props"))).toBe(true);
    expect(
      value.manifest.synthetic.some(
        (row) => value.source.slice(row.output.start, row.output.end) === "</form>",
      ),
    ).toBe(true);
    for (const row of value.manifest.received) {
      expect(value.source.slice(row.output.start, row.output.end)).toBe(
        prefix.slice(row.input.start, row.input.end),
      );
    }
  });

  it("holds a projection of only empty containers until something renders", () => {
    const projector = createPartialComponentProjectorV1(binding);
    for (const prefix of [
      'export function App(){ return (<main class="page">',
      'export function App(){ return (<main class="page">\n  <div class="wrap"><header>',
      'export function App(){ return (<main class="page">\n  <div class="wrap"><header><p>Pla',
    ])
      expect(projector.project(prefix)).toEqual({
        kind: "pending",
        reason: "Waiting for rendered content",
      });
    // The first received text, expression or self-closing element releases the projection.
    for (const [prefix, shown] of [
      ["export function App(){ return (<main><p>Plans<", "<p>Plans{null}</p>"],
      ["export function App(){ return (<main><div>{title}", "<div>{title}"],
      ["export function App(){ return (<main><div><hr />", "<div><hr />"],
    ] as const)
      expect(candidate(project(prefix)).source).toContain(shown);
  });

  it("counts a component's opening tag as content only where it renders its own markup", () => {
    const header = [
      'import { For, Show as When, createContext } from "solid-js";',
      'import * as Web from "@solidjs/web";',
      'import { Router } from "@solidjs/router";',
      'import { Card } from "karst/catalog";',
      'import Layout from "./Layout";',
      'import * as Parts from "./parts";',
      "const AppContext = createContext();",
      "function Panel() { return <aside>Panel</aside>; }",
      "",
    ].join("\n");
    const opened = (tag: string) => `${header}export function App(){ return (<main>${tag}`;
    // A module's own, a relative import's and a catalog component render their own markup.
    for (const [tag, shown] of [
      ['<Layout title="Pricing">', '<Layout title="Pricing"></Layout>'],
      ["<Parts.Header>", "<Parts.Header></Parts.Header>"],
      ["<Card>", "<Card></Card>"],
      ["<Panel>", "<Panel></Panel>"],
    ] as const)
      expect(candidate(project(opened(tag))).source).toContain(shown);
    // Control flow, package components, providers and unknown names render only their children.
    for (const tag of [
      "<For each={plans}>",
      "<When when={open}>",
      "<Web.Portal>",
      "<Router>",
      "<AppContext.Provider value={1}>",
      "<Unknown>",
      "<div><section>",
    ])
      expect(project(opened(tag))).toEqual({
        kind: "pending",
        reason: "Waiting for rendered content",
      });
  });

  it.each([
    'export default () => <main><h1>Tasks</h1><input title="',
    'export function App(){ return ( /* received comment */ <main><h1>Tasks</h1><input title="',
    'export const App = () => <main><h1>Tasks</h1><input title="',
    'export const App = () => (<main><h1>Tasks</h1><input title="',
    'export const App = () => { const label = "Tasks"; return (<main><h1>{label}</h1><input title="',
    'export const App = function () { const label = "Tasks"; return <main><h1>{label}</h1><input title="',
    'export default function () { return <><h1>Tasks</h1><input title="',
  ])("supports ordinary component forms: %s", (prefix) => {
    expect(candidate(project(prefix)).source).toContain("<h1>");
  });

  it("preserves completed ordinary setup, custom/catalog imports, props and repeated callbacks", () => {
    const prefix = `import { Card, Button } from "karst/catalog";
import { createSignal, createMemo, createEffect } from "solid-js";
import { Row } from "./Row";
function summarize(values) { let count = 0; for (const value of values) { if(value) count++; } return {count}; }
export function App() {
  const [values, setValues] = createSignal([1, 2]);
  const { count } = summarize(values());
  const props = { title: String(count) };
  const total = createMemo(() => values().reduce((a, b) => a + b, 0));
  createEffect(() => console.log(total()));
  return <Card {...props}><Button onClick={() => setValues([3])}>Add</Button>{values().map(value => <Row value={value}/>)}<input title="`;
    const result = candidate(project(prefix));
    expect(result.source).toContain(prefix.slice(0, prefix.indexOf('<input title="')));
    expect(result.source).toContain("{null}</Card>");
  });

  it.each([
    '{"}"',
    "{ /* }",
    "{`text ${value",
    "{foo(/a[b",
    "{ok ? <span/> :",
    "{items.map(item => <Row value={",
  ])(
    "waits for a whole expression including string/comment/template/regexp/JSX delimiters: %s",
    (expression) => {
      const result = candidate(project("function App(){ return <main><h1>Tasks</h1>" + expression));
      expect(result.source).toBe("function App(){ return <main><h1>Tasks</h1>{null}</main>;\n}");
    },
  );

  it("retains complete expressions and quoted props containing delimiter characters", () => {
    const prefix =
      'function App(){return <main><span title="a > b">{`a ${"}"}`}</span>{/}/.test("}") ? "yes" : "no"}<input title="';
    const result = candidate(project(prefix));
    expect(result.source).toContain(
      '<span title="a > b">{`a ${"}"}`}</span>{/}/.test("}") ? "yes" : "no"}',
    );
  });

  it("waits for a real text boundary and emits only distinct executable candidates", () => {
    const projector = createPartialComponentProjectorV1(binding);
    const first = candidate(projector.project("function App(){return <main><hr />Hello"));
    expect(first.source).toContain("<main><hr />{null}</main>");
    expect(projector.project("function App(){return <main><hr />Hello world")).toEqual({
      kind: "unchanged",
    });
    const next = candidate(
      projector.project("function App(){return <main><hr />Hello world<span>"),
    );
    expect(next.source).toContain("Hello world<span></span>");
    expect(projector.work.reusedRegions).toBeGreaterThan(0);
    expect(projector.work.candidates).toBe(2);
  });

  it.each([
    "function App(){return <main><span></wrong>",
    "function App(){return <main><span value==",
    "function App(){return <main>{value + }",
    "function App(){return <main>{value + }</main>",
    "function App(){const value = ; return <main>",
    "function App(){return <main/>))",
    "function App(){return <main><Select<string> value==",
  ])("invalidates definitively malformed received source: %s", (prefix) => {
    expect(project(prefix).kind).toBe("invalid");
  });

  it("does not discard incomplete setup or following scope changes", () => {
    expect(project("function App(){const values = [1,").kind).toBe("pending");
    const projector = createPartialComponentProjectorV1(binding);
    const complete = "function App(){return <main>{helper()}</main>;}";
    expect(candidate(projector.project(complete)).source).toBe(complete);
    expect(projector.project(complete + "\nfunction helper(){").kind).toBe("pending");
    const extended = complete + '\nfunction helper(){ return "available"; }';
    expect(candidate(projector.project(extended)).source).toBe(extended);
    const shadowed = extended + '\nconst name = "new binding";';
    expect(candidate(projector.project(shadowed)).source).toBe(shadowed);
  });

  // A page streamed in a 2026-11-22 run: Home uses Workspace, declared after it.
  const LATER = `import { Errored, Loading } from "solid-js";
export default function Home() {
  return (<Errored fallback={<p>Failed</p>}><Loading fallback={<p>Loading</p>}><Workspace /></Loading></Errored>);
}

function Workspace() {
  const title = "Workspace";
  return (<main><h1>{title}</h1></main>);
}
`;
  const standIns = (value: ReturnType<typeof candidate>) =>
    value.manifest.synthetic
      .filter((row) => row.reason.startsWith("Stand in"))
      .map((row) => value.source.slice(row.output.start, row.output.end));

  it("stands in for a component declared later until its declaration arrives", () => {
    const projector = createPartialComponentProjectorV1(binding);
    const home = LATER.slice(0, LATER.indexOf("\nfunction Workspace"));
    const painted = candidate(projector.project(home));
    expect(painted.source).toBe(
      home + `\nfunction Workspace(_props: unknown) { ${outline("Workspace")} }`,
    );
    expect(standIns(painted)).toEqual([
      `\nfunction Workspace(_props: unknown) { ${outline("Workspace")} }`,
    ]);
    // Workspace's setup holds; its received markup then replaces the stand-in.
    expect(projector.project(LATER.slice(0, LATER.indexOf("return (<main>"))).kind).toBe("pending");
    const real = candidate(projector.project(LATER.slice(0, LATER.indexOf("</h1>"))));
    expect(real.source).toContain("<Workspace />");
    expect(real.source).toContain("<main><h1>{title}</h1></main>);\n}");
    expect(standIns(real)).toEqual([]);
  });

  it("never stands in for a tag any scope declares, a dotted tag or an intrinsic", () => {
    const value = candidate(
      project(`import { Card } from "karst/catalog";
import * as UI from "./ui";
const Panel = () => <aside />;
function App(props: { Icon: unknown }) { const { Item } = props as never;
  return <main><Card /><Panel /><Item /><UI.Header /><span /><Missing /><Card>`),
    );
    expect(standIns(value)).toEqual([
      `\nfunction Missing(_props: unknown) { ${outline("Missing")} }`,
    ]);
  });

  it("streams a later-declared component at every character to the exact final source", () => {
    const projector = createPartialComponentProjectorV1(binding);
    let last: ReturnType<typeof candidate> | undefined;
    for (let end = 1; end <= LATER.length; end++) {
      const value = projector.project(LATER.slice(0, end));
      expect(value.kind, `${end}: ${JSON.stringify(value)}`).not.toBe("invalid");
      if (value.kind !== "candidate") continue;
      last = candidate(value);
      // Every candidate that uses Workspace binds it: the stand-in, then the received declaration.
      if (last.source.includes("<Workspace"))
        expect(last.source, `${end}`).toContain("function Workspace(");
    }
    expect(last?.source).toBe(LATER);
    expect(last?.manifest.synthetic).toEqual([]);
  });

  it("does not mistake imports or setup for a received component", () => {
    expect(project('import { Card } from "karst/catalog";').kind).toBe("pending");
    expect(project('const props = { title: "Tasks" };').kind).toBe("pending");
  });

  it.each([
    "function App(){return <main><span>Text</span   ></main >;}",
    "const App = () => <UI.Card><svg:path /></UI.Card   >;",
    'function App(){return <main>{ /* } ignored */ "text" }</main>;}',
    'function App(){return <main>{/a[b]/.test("ab")}</main>;}',
    "function App(){return <main>{[1,2].map((n: number) => { const x = n + 1; return <span>{x}</span>; })}</main>;}",
    // A type argument's `>` does not close the tag (`<Select<string>` streamed in a 2026-11-22 run).
    'function App(){return <main><Select<string> label="Stage" value={v()}><Pick<Map<string, number>, > /></Select></main>;}',
  ])("preserves valid prefixes at every lexical boundary: %s", (source) => {
    const projector = createPartialComponentProjectorV1(binding);
    for (let end = 1; end <= source.length; end++) {
      const result = projector.project(source.slice(0, end));
      expect(result.kind, `${source.slice(0, end)} ${JSON.stringify(result)}`).not.toBe("invalid");
    }
  });

  it("streams complex setup, spreads, custom lists and real catalog shapes at every character", () => {
    const source = `import { createSignal, createMemo, createEffect, For, Show } from "solid-js";
import { Statistic, Card, CardHeader, CardTitle, CardContent, Button } from "karst/catalog";
import { TaskRow, TaskPanel } from "./task-row";
import { observe, released, runSetup } from "./probe";
function formatTitle(value: string) { return value.trim().toUpperCase(); }
export default function App() {
  const [count, setCount] = createSignal(0);
  const [query, setQuery] = createSignal("");
  const rows = [{id: 1, title: "Ship preview", done: false}, {id: 2, title: "Review design", done: true}];
  let completed = 0;
  for (const row of rows) { if (row.done) completed += 1; }
  const title = formatTitle(" project tasks ");
  const visible = createMemo(() => rows.filter(row => row.title.toLowerCase().includes(query().toLowerCase())));
  const summary = {label: "Completed", value: completed, description: "From a loop and object props"};
  runSetup(title);
  createEffect(() => visible().length, value => { observe("App", value); return () => released("App"); });
  return (<main>
<h1>{title}</h1>
<Statistic {...summary}/>
<TaskPanel title="Custom list"><For each={visible()}>{row => <TaskRow task={row}/>}</For></TaskPanel>
<Card><CardHeader><CardTitle>Filter tasks</CardTitle></CardHeader><CardContent>
<input aria-label="Filter tasks" value={query()} onInput={event => setQuery(event.currentTarget.value)}/>
<Button onClick={() => setCount(count() + 1)}>Add {count()}</Button>
<Show when={query().length > 0}><p>Filtering: {query()}</p></Show>
</CardContent></Card>
</main>);
}`;
    const projector = createPartialComponentProjectorV1(binding);
    let last: PartialComponentProjectionV1 | undefined;
    for (let end = 1; end <= source.length; end++) {
      const result = projector.project(source.slice(0, end));
      expect(result.kind, `${source.slice(0, end)} ${JSON.stringify(result)}`).not.toBe("invalid");
      if (result.kind === "candidate") last = result;
    }
    expect(last).toMatchObject({ kind: "candidate", source });
    expect(projector.work.candidates).toBeLessThan(source.length / 10);
    expect(projector.work.reusedRegions).toBeGreaterThan(100);
  });

  it("survives every character boundary with incremental parser state and exact final source", () => {
    const source = `import { Card } from "karst/catalog";
export const App = () => { const label = "Tasks"; return (<Card title={label}><h1>Tasks</h1>{[1,2].map(n => <span>{n}</span>)}<input title="x > y"/></Card>); };`;
    const projector = createPartialComponentProjectorV1(binding);
    let last: ReturnType<typeof candidate> | undefined;
    for (let length = 1; length <= source.length; length++) {
      const value = projector.project(source.slice(0, length));
      expect(value.kind, `${length}: ${source.slice(0, length)} ${JSON.stringify(value)}`).not.toBe(
        "invalid",
      );
      if (value.kind === "candidate") last = candidate(value);
    }
    expect(last?.source).toBe(source);
    expect(projector.work.incrementalParses).toBe(source.length);
    expect(projector.work.reusedRegions).toBeGreaterThan(0);
    expect(projector.work.candidates).toBeLessThan(source.length / 2);
  });
});

describe("host-authenticated partial projection identity", () => {
  it("binds call, target, settled and working basis, destination, prefix, rule and exact output", () => {
    const source = "function App(){return <main><hr />";
    const result = candidate(project(source));
    expect(result.manifest.id).toMatch(/^pcp1_b3:[a-f0-9]{32}$/u);
    expect(result.manifest.prefixLength).toBe(source.length);
    expect(
      verifyPartialComponentManifestV1(result.manifest, { ...binding, source: result.source }),
    ).toBe(true);
    for (const change of [
      { callId: "other" },
      { destination: "other.tsx" },
      { target: { kind: "project" as const } },
      { workingSourceId: "other" },
      { draftGeneration: 3 },
      { source: result.source + "\n" },
      {
        basis: {
          kind: "program" as const,
          intent: "create" as const,
          head: null,
          persistence: "ephemeral" as const,
        },
      },
    ]) {
      expect(
        verifyPartialComponentManifestV1(result.manifest, {
          ...binding,
          source: result.source,
          ...change,
        }),
      ).toBe(false);
    }
    expect(
      verifyPartialComponentManifestV1(structuredClone(result.manifest), {
        ...binding,
        source: result.source,
      }),
    ).toBe(false);
    expect(Object.isFrozen(result.manifest.target)).toBe(true);
    expect(Object.isFrozen(result.manifest.received[0]!.input)).toBe(true);
  });

  it("permanently invalidates non-append input instead of retargeting an issued projection", () => {
    const projector = createPartialComponentProjectorV1(binding);
    candidate(projector.project("function App(){return <main><hr />"));
    expect(projector.project("function Other(){return <main><hr />").kind).toBe("invalid");
    expect(projector.project("function App(){return <main><hr />Hello").kind).toBe("invalid");
  });
});

/**
 * Element rows of a projected source's top-level function components as the roster gives them:
 * spans in the projected source, the enclosing element as `syntacticParent`, ids per component.
 */
function elementRows(source: string): AuthoredSiteRosterRow[] {
  const file = ts.createSourceFile(
    "a.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const rows: AuthoredSiteRosterRow[] = [];
  for (const statement of file.statements) {
    if (!ts.isFunctionDeclaration(statement) || statement.name === undefined) continue;
    const declaration = {
      scope: "module" as const,
      modulePath: "src/a.tsx",
      localName: statement.name.text,
    } as const;
    const container = { kind: "declaration", declaration } as const;
    let next = 0;
    const visit = (node: ts.Node, parent: AuthoredSiteRef | null): void => {
      let inner = parent;
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) {
        inner = { container, siteId: `s${next++}` };
        const span = { start: node.getStart(file), end: node.end };
        rows.push({ kind: "element", ref: inner, syntacticParent: parent, span } as never);
      }
      ts.forEachChild(node, (child) => visit(child, inner));
    };
    visit(statement, null);
  }
  return rows;
}

describe("the element a projection's newest bytes render", () => {
  /** The site of `prefix`'s projection, as its component and the tag name of each site. */
  function siteOf(projector: ReturnType<typeof createPartialComponentProjectorV1>, prefix: string) {
    const { source, manifest } = candidate(projector.project(prefix));
    const rows = elementRows(source);
    const site = partialComponentSiteV1(manifest, rows, 32, source);
    if (site === undefined) return undefined;
    const tag = (id: string) => {
      const row = rows.find(
        (other) => other.ref.siteId === id && componentOf(other) === site.component,
      )!;
      return /^<([\w.]*)/u.exec(source.slice(row.span.start))![1];
    };
    return { component: site.component, tags: site.ids.map(tag) };
  }
  const componentOf = (row: AuthoredSiteRosterRow) =>
    row.ref.container.kind === "declaration" ? row.ref.container.declaration.localName : "";

  it("is the innermost element covering the end of the last received range, then its enclosing ones", () => {
    const projector = createPartialComponentProjectorV1(binding);
    const opening = 'export function App(){ return (<main><h1>Tasks</h1><form><input title="';
    // The input's props are not received: the form's opening tag is the newest rendered byte.
    expect(siteOf(projector, opening)).toEqual({ component: "App", tags: ["form", "main"] });
    // A closing tag received last is its own element's end.
    expect(siteOf(projector, `${opening}Name" /></form><p cla`)).toEqual({
      component: "App",
      tags: ["form", "main"],
    });
    expect(siteOf(projector, `${opening}Name" /></form><p class="note">Do`)).toEqual({
      component: "App",
      tags: ["p", "main"],
    });
    // Received text ends inside its element.
    expect(siteOf(projector, `${opening}Name" /></form><p class="note">Done <`)).toEqual({
      component: "App",
      tags: ["p", "main"],
    });
  });

  it("is in the component the bytes are written in, at most `max` sites deep", () => {
    const prefix =
      "function Card() { return <div><b>card</b></div>; }\n" +
      "export function App() { return <main><section><ul><li>One</li><li>Tw";
    const projector = createPartialComponentProjectorV1(binding);
    expect(siteOf(projector, prefix)).toEqual({
      component: "App",
      tags: ["li", "ul", "section", "main"],
    });
    const { manifest, source } = candidate(
      createPartialComponentProjectorV1(binding).project(prefix),
    );
    expect(partialComponentSiteV1(manifest, elementRows(source), 2, source)?.ids).toHaveLength(2);
  });

  it("is none for a prefix that is complete syntax, whose bytes end after every element", () => {
    const { manifest, source } = candidate(
      project("export function App() { return <main><h1>Done</h1></main>; }"),
    );
    expect(manifest.received).toHaveLength(1);
    expect(partialComponentSiteV1(manifest, elementRows(source), 32, source)).toBeUndefined();
  });

  it("stays on the sibling before the whitespace received ahead of an unfinished next tag", () => {
    const projector = createPartialComponentProjectorV1(binding);
    const head = "export function App() {\n  return (\n    <main>\n      <h1>Tasks</h1>";
    const h1 = { component: "App", tags: ["h1", "main"] };
    expect(siteOf(projector, head)).toEqual(h1);
    expect(siteOf(projector, `${head}\n      <p`)).toEqual(h1);
    expect(siteOf(projector, `${head}\n      <p>Plans</p>\n      <Card title={`)).toEqual({
      component: "App",
      tags: ["p", "main"],
    });
  });
});

describe("the catalog disclosure elements enclosing a projection's newest bytes", () => {
  const MODULE = "src/a.tsx";
  type Import = { local: string; imported: string; specifier: string };
  /**
   * `elementRows` with each element's head as the roster gives it: an intrinsic tag, else a
   * component head naming the tag's root binding in this module, or the declaration `project`
   * maps that root to (the roster binds a project import to its declaration), with its members.
   */
  function headedRows(
    source: string,
    project: Readonly<Record<string, { modulePath: string; localName: string }>> = {},
  ): AuthoredSiteRosterRow[] {
    return elementRows(source).map((row) => {
      const [root, ...members] = /^<([\w.]*)/u.exec(source.slice(row.span.start))![1]!.split(".");
      const head =
        root === ""
          ? { kind: "fragment" }
          : /^[a-z]/u.test(root!)
            ? { kind: "intrinsic", tag: root }
            : {
                kind: "component",
                binding: {
                  scope: "module",
                  ...(project[root!] ?? { modulePath: MODULE, localName: root }),
                },
                ...(members.length === 0 ? {} : { members }),
              };
      return { ...row, head } as never;
    });
  }
  /** The tags of the disclosure sites of `prefix`'s projection, innermost first. */
  function revealOf(
    prefix: string,
    imports: readonly Import[],
    project?: Parameters<typeof headedRows>[1],
  ): readonly string[] {
    const { source, manifest } = candidate(
      createPartialComponentProjectorV1(binding).project(prefix),
    );
    const rows = headedRows(source, project);
    const site = partialComponentSiteV1(manifest, rows, 32, source)!;
    return partialComponentRevealV1(site, rows, imports).map((id) => {
      const row = rows.find(
        (other) =>
          other.ref.siteId === id &&
          other.ref.container.kind === "declaration" &&
          other.ref.container.declaration.localName === site.component,
      )!;
      return /^<([\w.]*)/u.exec(source.slice(row.span.start))![1]!;
    });
  }
  const catalog = (...names: string[]): Import[] =>
    names.map((name) => {
      const [imported, local = imported] = name.split(" as ");
      return { local: local!, imported: imported!, specifier: "karst/catalog" };
    });
  // Rendered content first: a projection of only empty containers is held.
  const HEAD = "export function App() { return <main><h1>Page</h1>";

  it("is each enclosing Dialog, Sheet, Drawer and AlertDialog root, innermost first", () => {
    const imports = catalog("Dialog", "DialogContent", "DialogTitle", "Sheet", "SheetContent");
    const dialog = `${HEAD}<Dialog open={open()}><DialogContent><DialogTitle>Edit</DialogTitle>`;
    // Inside the root's content: the root.
    expect(revealOf(`${dialog}<p>Na`, imports)).toEqual(["Dialog"]);
    // A sheet inside the dialog: both; after the sheet, the dialog only; after it, neither.
    expect(revealOf(`${dialog}<Sheet><SheetContent><p>No`, imports)).toEqual(["Sheet", "Dialog"]);
    expect(
      revealOf(`${dialog}<Sheet><SheetContent><p>Notes</p></SheetContent></Sheet><p>Mo`, imports),
    ).toEqual(["Dialog"]);
    expect(revealOf(`${dialog}</DialogContent></Dialog><p>Aft`, imports)).toEqual([]);
    for (const root of ["Sheet", "Drawer", "AlertDialog"])
      expect(revealOf(`${HEAD}<${root}><section><p>Bo`, catalog(root))).toEqual([root]);
  });

  it("names no TabsContent: a stream inside one reveals nothing for it, and an enclosing dialog still", () => {
    const imports = catalog("Dialog", "DialogContent", "Tabs", "TabsContent");
    expect(revealOf(`${HEAD}<Tabs><TabsContent value="b"><p>No`, imports)).toEqual([]);
    expect(
      revealOf(`${HEAD}<Dialog><DialogContent><Tabs><TabsContent value="b"><p>No`, imports),
    ).toEqual(["Dialog"]);
  });

  it("follows the import, not the name: an alias and a namespace member count, a project component does not", () => {
    expect(revealOf(`${HEAD}<Modal><p>Bo`, catalog("Dialog as Modal"))).toEqual(["Modal"]);
    expect(
      revealOf(`${HEAD}<C.Sheet><C.SheetContent><p>Bo`, [
        { local: "C", imported: "*", specifier: "karst/catalog" },
      ]),
    ).toEqual(["C.Sheet"]);
    // Another catalog export, and a catalog name imported from somewhere else.
    expect(revealOf(`${HEAD}<Card><p>Bo`, catalog("Card", "Dialog"))).toEqual([]);
    expect(
      revealOf(`${HEAD}<Dialog><p>Bo`, [
        { local: "Dialog", imported: "Dialog", specifier: "./dialog" },
      ]),
    ).toEqual([]);
    // A component this module declares under that name has no import row.
    expect(
      revealOf(
        `function Dialog(props) { return <div>{props.children}</div>; }\n${HEAD}<Dialog><p>Bo`,
        [],
      ),
    ).toEqual([]);
    // A project import named like the catalog's local binding: its head names its declaration.
    expect(
      revealOf(`${HEAD}<Mine><p>Bo`, catalog("Dialog"), {
        Mine: { modulePath: "src/mine.tsx", localName: "Dialog" },
      }),
    ).toEqual([]);
    // A member of a catalog disclosure is not the disclosure.
    expect(revealOf(`${HEAD}<Dialog.Panel><p>Bo`, catalog("Dialog"))).toEqual([]);
  });
});

describe("received module execution directive header", () => {
  it.each([
    "",
    '"use interpreter',
    '"use interpreter";',
    "/* unfinished",
    '"use interpreter"; /* unfinished',
    '"use interpreter"; /',
    '; ; "use interpreter',
    "; /* unfinished",
  ])("waits for a complete directive prologue: %s", (source) => {
    expect(partialComponentExecutionHeaderV1(source).kind).toBe("pending");
  });
  it.each([
    ['"use interpreter";\nexport function App', '"use interpreter";'],
    ['"use esm"\nfunction App', '"use esm"'],
    [
      '/* header */ "use strict-profile"; "use interpreter";\nimport {',
      '/* header */ "use strict-profile"; "use interpreter";',
    ],
    ["export function App", ""],
    ['// "use esm"\nfunction App', ""],
    ['; "use interpreter"; export function App', '; "use interpreter";'],
    [
      ';; "use esm"; ; /* before profile */ "use strict-profile"; import {',
      ';; "use esm"; ; /* before profile */ "use strict-profile";',
    ],
  ])("returns only received header source: %s", (source, expected) => {
    expect(partialComponentExecutionHeaderV1(source)).toEqual({
      kind: "complete",
      source: expected,
    });
  });
  it("does not accept a string without a real statement boundary", () => {
    expect(partialComponentExecutionHeaderV1('"use interpreter" export function App').kind).toBe(
      "invalid",
    );
  });
});

describe("stand-ins for project modules a streamed call has not written", () => {
  const ROUTE = `import { createSignal } from "solid-js";
import { Header, Footer as Bottom } from "../sections/layout";
import Sidebar from "./Sidebar";
export default function Page() {
  return <main><Header /><Sidebar>side</Sidebar><Bottom /></main>;
}
`;
  const route = { path: "src/routes/index.tsx", source: ROUTE };
  const known = (...paths: string[]) => new Set(paths);

  it("exports an empty component for each name used only as a JSX tag", () => {
    expect(createPartialImportStandInsV1()([route], known())).toEqual([
      {
        path: "src/routes/Sidebar.tsx",
        source: `export default function (_props: unknown) { ${outline("Sidebar")} }\n`,
      },
      {
        path: "src/sections/layout.tsx",
        source:
          `export function Footer(_props: unknown) { ${outline("Footer")} }\n` +
          `export function Header(_props: unknown) { ${outline("Header")} }\n`,
      },
    ]);
  });

  it("gives a module none once the call or working source has it, partly or completely", () => {
    const standIns = createPartialImportStandInsV1();
    expect(standIns([route], known("src/sections/layout.ts")).map((file) => file.path)).toEqual([
      "src/routes/Sidebar.tsx",
    ]);
    expect(standIns([route], known("src/sections/layout.ts", "src/routes/Sidebar.tsx"))).toEqual(
      [],
    );
  });

  it.each([
    ['import { loadRows } from "./data";', "{loadRows()}"],
    ['import { Header } from "./data";', "{Header.name}"],
    ['import { Header } from "./data";', "<Header.Part />"],
    ['import type Header from "./data";', "<p />"],
    ['import type { default as Header } from "./data";', "<p />"],
    ['import { type default as Kind, Header } from "./data";', "<Header />"],
    ['import * as Data from "./data";', "<Data.Header />"],
    ['import "./data";', "<p />"],
    ['import { Header, rows } from "./data";', "<Header rows={rows} />"],
  ])("gives a module imported in another way none: %s %s", (line, body) => {
    const source = `${line}\nexport default function Page() { return <main>${body}</main>; }\n`;
    expect(createPartialImportStandInsV1()([{ path: "src/app.tsx", source }], known())).toEqual([]);
  });

  it("exports `any` for each name imported only as a type, beside the tag stand-ins", () => {
    const source = `import { RecordCreator, type Kind } from "./editor";
import type { Entity } from "./model";
export default function Shell() {
  const kind: Kind = "deal";
  const entity = null as Entity | null;
  return <main><RecordCreator kind={kind} entity={entity} /></main>;
}
`;
    expect(
      createPartialImportStandInsV1()([{ path: "src/components/app-shell.tsx", source }], known()),
    ).toEqual([
      {
        path: "src/components/editor.tsx",
        source:
          "export type Kind = any;\n" +
          `export function RecordCreator(_props: unknown) { ${outline("RecordCreator")} }\n`,
      },
      { path: "src/components/model.tsx", source: "export type Entity = any;\n" },
    ]);
  });

  it("exports both a type and a component for a name one file imports as a type and another as a tag", () => {
    const typed = {
      path: "src/a.tsx",
      source: 'import type { Header } from "./data";\nconst h: Header = 1;\n',
    };
    const tagged = {
      path: "src/b.tsx",
      source: 'import { Header } from "./data";\nconst x = <Header />;\n',
    };
    const both = [
      {
        path: "src/data.tsx",
        source:
          "export type Header = any;\n" +
          `export function Header(_props: unknown) { ${outline("Header")} }\n`,
      },
    ];
    expect(createPartialImportStandInsV1()([typed, tagged], known())).toEqual(both);
    expect(createPartialImportStandInsV1()([tagged, typed], known())).toEqual(both);
  });

  it("gives none when any written module imports it in another way", () => {
    expect(
      createPartialImportStandInsV1()(
        [
          {
            path: "src/app.tsx",
            source: 'import { Header } from "./data";\nconst x = <Header />;\n',
          },
          { path: "src/other.tsx", source: 'import { rows } from "./data";\nconst y = rows;\n' },
        ],
        known(),
      ),
    ).toEqual([]);
  });
});

/** Turns 3-5 of the replay `karst-20261208t182711z-f06acb`: a page's write, then two replace edits. */
const REPLAY = JSON.parse(
  readFileSync(
    new URL("./fixtures/partial-component-preview/replay-replace-calls.json", import.meta.url),
    "utf8",
  ),
) as { write: string } & Record<
  "gallery" | "profiles",
  { files: [{ replacements: Replacement[] }] }
>;
const FISH = {
  write: REPLAY.write,
  gallery: REPLAY.gallery.files[0].replacements[0]!,
  profiles: REPLAY.profiles.files[0].replacements,
};
type Replacement = { oldText: string; newText: string };
/** `file` with `oldText`, which occurs once, replaced. */
function replaced(file: string, { oldText, newText }: Replacement): string {
  const m = file.indexOf(oldText);
  expect(m).toBeGreaterThanOrEqual(0);
  expect(file.indexOf(oldText, m + 1)).toBe(-1);
  return file.slice(0, m) + newText + file.slice(m + oldText.length);
}
/**
 * A replacement's splice with its first `c` characters shared: the text before and after the
 * inserted text, and the inserted text `S` (its `newText[c..]` less its longest suffix that is a
 * prefix of `oldText[c..]`).
 */
function spliceOf(file: string, { oldText, newText }: Replacement, c: number) {
  const m = file.indexOf(oldText);
  const kept = oldText.slice(c);
  let inserted = newText.slice(c);
  for (let k = Math.min(inserted.length, kept.length); k > 0; k--)
    if (kept.startsWith(inserted.slice(-k))) {
      inserted = inserted.slice(0, -k);
      break;
    }
  return {
    before: file.slice(0, m) + oldText.slice(0, c),
    after: kept + file.slice(m + oldText.length),
    inserted,
  };
}
const REPLACE = { ...binding, destination: "replace:0:src/routes/index.tsx:0" };
/** Each growing prefix of `text` in `size`-character steps, then all of it. */
function* chunks(text: string, size = 11) {
  for (let end = size; end < text.length; end += size) yield text.slice(0, end);
  yield text;
}

/** Streams `inserted` between `before` and `after`; every projection is checked, candidates returned. */
function stream(before: string, after: string, inserted: string, size = 11) {
  const projector = createPartialComponentProjectorV1({
    ...REPLACE,
    splice: { before, after },
  });
  const painted: { inserted: string; value: ReturnType<typeof candidate> }[] = [];
  for (const prefix of chunks(inserted, size)) {
    const value = projector.project(prefix);
    expect(value.kind, `${prefix.length}: ${JSON.stringify(value)}`).not.toBe("invalid");
    if (value.kind !== "candidate") continue;
    const { source, manifest } = candidate(value);
    // The fixed text stays, as rows of its own, around the projected new text.
    expect(source.startsWith(before) && source.endsWith(after)).toBe(true);
    expect(manifest.kept).toEqual([
      {
        output: { start: 0, end: before.length },
        reason: expect.any(String),
      },
      {
        output: { start: source.length - after.length, end: source.length },
        reason: expect.any(String),
      },
    ]);
    // Received rows cover the new text only: input offsets into it, output in the projection.
    expect(manifest.received.length).toBeGreaterThan(0);
    for (const { input, output } of manifest.received) {
      expect(input.end).toBeLessThanOrEqual(prefix.length);
      expect(output.start).toBeGreaterThanOrEqual(before.length);
      expect(output.end).toBeLessThanOrEqual(source.length - after.length);
      expect(source.slice(output.start, output.end)).toBe(prefix.slice(input.start, input.end));
    }
    expect(manifest.prefixLength).toBe(prefix.length);
    expect(verifyPartialComponentManifestV1(manifest, { ...REPLACE, source })).toBe(true);
    painted.push({
      inserted: prefix,
      value: { kind: "candidate", source, manifest },
    });
  }
  return { projector, painted };
}

describe("a splice of new text between fixed text before and after it", () => {
  it("grows a gallery section above the footer it is inserted before (c = the indentation)", () => {
    const { before, after, inserted } = spliceOf(FISH.write, FISH.gallery, 6);
    expect(inserted.startsWith('<section id="gallery"')).toBe(true);
    expect(after.startsWith('<footer class="flex flex-col justify-between')).toBe(true);
    const { painted } = stream(before, after, inserted);
    // The section paints well before its text has all arrived, and grows with it.
    const early = painted.filter((row) => row.inserted.length < inserted.length / 2);
    expect(early.length).toBeGreaterThan(5);
    // The newest received byte only moves forward through the inserted text.
    const newest = painted.map(({ value }) => value.manifest.received.at(-1)!.input.end);
    expect(newest.slice(1).every((end, index) => end >= newest[index]!)).toBe(true);
    expect(newest.at(-1)).toBe(inserted.length);
    for (const { value } of early)
      expect(value.source.slice(before.length)).toMatch(/^<section id="gallery"[^]*<\/section>/u);
    expect(painted.at(-1)!.value.source).toBe(replaced(FISH.write, FISH.gallery));
    expect(painted.at(-1)!.value.manifest.synthetic).toEqual([]);
  });

  it("grows a profile list inside its card, after the paragraph both texts share", () => {
    const file = replaced(FISH.write, FISH.gallery);
    const [koi] = FISH.profiles;
    const c = koi!.oldText.indexOf("</article>");
    const { before, after, inserted } = spliceOf(file, koi!, c);
    expect(inserted).toMatch(/^<dl [^]*<\/dl>$/u);
    expect(after.startsWith("</article>")).toBe(true);
    const { painted } = stream(before, after, inserted);
    expect(painted.length).toBeGreaterThan(5);
    for (const { value } of painted) {
      const added = value.source.slice(before.length, value.source.length - after.length);
      expect(added).toMatch(/^<dl [^]*<\/dl>$/u);
    }
    expect(painted.at(-1)!.value.source).toBe(replaced(file, koi!));
    // The stream's indicator: the newest received bytes render inside the list, in its card.
    const middle = painted.find((row) => row.inserted.endsWith("Bold patches"));
    const { source, manifest } = (middle ?? painted.find((row) => row.inserted.includes("Bold")))!
      .value;
    const rows = elementRows(source);
    const site = partialComponentSiteV1(manifest, rows, 4, source)!;
    const tag = (id: string) =>
      /^<([\w.]*)/u.exec(source.slice(rows.find((row) => row.ref.siteId === id)!.span.start))![1];
    expect(site.component).toBe("Home");
    expect(site.ids.map(tag)).toEqual(["dd", "div", "dl", "article"]);
  });

  it("holds new text that first closes a tag open before it, and stays held cheaply", () => {
    const file = replaced(FISH.write, FISH.gallery);
    const [koi] = FISH.profiles;
    const c = koi!.oldText.indexOf("</article>");
    const { before, after } = spliceOf(file, koi!, c);
    const projector = createPartialComponentProjectorV1({
      ...REPLACE,
      splice: { before, after },
    });
    const inserted = "</article><aside><p>New</p></aside><article><p>Next</p>";
    let parses: number | undefined;
    for (let end = 1; end <= inserted.length; end++) {
      const value = projector.project(inserted.slice(0, end));
      expect(value.kind, `${end}: ${JSON.stringify(value)}`).toBe("pending");
      if (end === "</article>".length) parses = projector.work.incrementalParses;
    }
    // Once the received text closes what it is inserted in, later text is not parsed again.
    expect(projector.work.incrementalParses).toBe(parses);
    expect(projector.work.candidates).toBe(0);
  });

  it.each([
    ["an opening tag's name", 7],
    ["an attribute's value", 6 + '<footer class="flex'.length],
    ["the module before the component", -1],
  ])("holds every projection when the text before it ends inside %s", (_, c) => {
    const { before, after, inserted } =
      c === -1
        ? {
            before: "export default function Home() {",
            after: FISH.write.slice("export default function Home() {".length),
            inserted: "\n  const x = 1;",
          }
        : spliceOf(FISH.write, FISH.gallery, c);
    const projector = createPartialComponentProjectorV1({
      ...REPLACE,
      splice: { before, after },
    });
    for (const prefix of chunks(inserted))
      expect(projector.project(prefix).kind, prefix).toBe("pending");
    expect(projector.work.incrementalParses).toBe(0);
  });

  it("holds malformed or rewritten new text instead of invalidating it", () => {
    const { before, after } = spliceOf(FISH.write, FISH.gallery, 6);
    const projector = createPartialComponentProjectorV1({
      ...REPLACE,
      splice: { before, after },
    });
    candidate(projector.project("<section><p>One</p>"));
    for (const prefix of ["<section><p>One</p><span></wrong>", "<section><p>Two</p>"])
      expect(projector.project(prefix).kind).toBe("pending");
    expect(projector.project("<section><p>One</p><span></wrong><p>").kind).toBe("pending");
  });

  it("verifies a splice's manifest by its exact source; its kept rows are the text around it", () => {
    const { before, after, inserted } = spliceOf(FISH.write, FISH.gallery, 6);
    const { source, manifest } = candidate(
      createPartialComponentProjectorV1({
        ...REPLACE,
        splice: { before, after },
      }).project(inserted.slice(0, 400)),
    );
    expect(verifyPartialComponentManifestV1(manifest, { ...REPLACE, source })).toBe(true);
    // The source id covers the text around the insertion.
    for (const other of [` ${source}`, source.slice(0, -1)])
      expect(verifyPartialComponentManifestV1(manifest, { ...REPLACE, source: other })).toBe(false);
    expect(manifest).not.toHaveProperty("splice");
    expect(manifest.kept!.map(({ output }) => source.slice(output.start, output.end))).toEqual([
      before,
      after,
    ]);
    const write = candidate(project("function App(){return <main><hr />"));
    expect(write.manifest).not.toHaveProperty("kept");
  });

  it("projects a binding whose splice is explicitly undefined as a write", () => {
    const value = candidate(
      createPartialComponentProjectorV1({ ...binding, splice: undefined }).project(
        "function App(){return <main><hr />",
      ),
    );
    expect(value.source).toBe("function App(){return <main><hr /></main>;\n}");
    expect(value.manifest).not.toHaveProperty("kept");
    expect(
      verifyPartialComponentManifestV1(value.manifest, { ...binding, source: value.source }),
    ).toBe(true);
  });

  it.each(["\n    ", "<div>", "\n    <div><section>\n      "])(
    "holds inserted text that renders nothing yet: %j",
    (inserted) => {
      const { before, after } = spliceOf(FISH.write, FISH.gallery, 6);
      const projector = createPartialComponentProjectorV1({
        ...REPLACE,
        splice: { before, after },
      });
      expect(projector.project(inserted).kind).toBe("pending");
      // A received word renders.
      candidate(projector.project(`${inserted}<p>Fish</p>`));
    },
  );

  it("holds for good a splice whose text closes, even in part, an element open before it", () => {
    const file = `export default function Home() {\n  return (\n    <main>\n      <p>One Two</p>\n    </main>\n  );\n}\n`;
    const at = file.indexOf("Two");
    const projector = createPartialComponentProjectorV1({
      ...REPLACE,
      splice: { before: file.slice(0, at), after: file.slice(at) },
    });
    const reason = "The inserted text closes the markup it is inserted in";
    expect(projector.project("Deux").kind).toBe("pending");
    for (const prefix of ["Deux</p", "Deux</p>", "Deux</p><b>New</b>"])
      expect(projector.project(prefix), prefix).toEqual({ kind: "pending", reason });
  });

  it("splices into a component that is not the module's last", () => {
    const file = `function Home() {
  return (
    <main>
      <p>One</p>
    </main>
  );
}
function Card() {
  return <aside>Card</aside>;
}
`;
    const at = file.indexOf("\n    </main>");
    const before = file.slice(0, at),
      after = file.slice(at);
    const projector = createPartialComponentProjectorV1({ ...REPLACE, splice: { before, after } });
    const value = candidate(projector.project("\n      <Card /><p>Tw"));
    expect(value.source).toBe(`${before}\n      <Card /><p>{null}</p>${after}`);
    // Card is declared after the insertion: no stand-in.
    expect(value.manifest.synthetic.map((row) => row.reason)).toEqual([
      expect.stringContaining("awaiting"),
      "Close the unfinished JSX container",
    ]);
  });

  it("streams an insertion inside a JSX callback's children", () => {
    const file = `import { For } from "solid-js";
export default function List() {
  return <ul><For each={[1, 2]}>{(x) => <li>{x}</li>}</For></ul>;
}
`;
    const at = file.indexOf("{x}</li>");
    const { painted } = stream(file.slice(0, at), file.slice(at), "<b>New</b> ", 3);
    expect(painted.length).toBeGreaterThan(1);
    expect(painted.at(-1)!.value.source).toBe(`${file.slice(0, at)}<b>New</b> ${file.slice(at)}`);
  });

  it("names the destination's file path", () => {
    expect(partialComponentDestinationPathV1("write:0:src/a:b.tsx")).toBe("src/a:b.tsx");
    expect(partialComponentDestinationPathV1("replace:1:src/routes/index.tsx:2")).toBe(
      "src/routes/index.tsx",
    );
    // An apply_patch hunk's first run, and an Add File body.
    expect(partialComponentDestinationPathV1("patch:0:src/routes/index.tsx:0")).toBe(
      "src/routes/index.tsx",
    );
    expect(partialComponentDestinationPathV1("patch-add:1:src/a:b.tsx")).toBe("src/a:b.tsx");
  });
});

describe("a JSX child that is a callback returning JSX, still arriving", () => {
  const CALLBACKS = {
    "a <For> list": `import { For } from "solid-js";
export default function List() {
  return (
    <ul>
      <For each={["a", "b"]}>{(x, i) => <li><b>{i()}</b> {x}</li>}</For>
    </ul>
  );
}
`,
    ".map with parentheses": `export default function List() {
  return (
    <ul>
      {["a", "b"].map((x) => (
        <li><b>{x}</b> item</li>
      ))}
    </ul>
  );
}
`,
    "a block body with a const before its return": `export default function List() {
  return (
    <ul>
      {["a", "b"].map((x) => {
        const label = x.toUpperCase();
        return (
          <li><b>{label}</b> item</li>
        );
      })}
    </ul>
  );
}
`,
    "<Show> with a callback": `import { Show } from "solid-js";
export default function Card(props: { user?: { name: string } }) {
  return (
    <section>
      <Show when={props.user}>{(user) => <p><b>{user().name}</b> joined</p>}</Show>
    </section>
  );
}
`,
    "nested callbacks": `import { For } from "solid-js";
export default function Grid() {
  return (
    <table>
      <For each={[[1, 2], [3]]}>{(row) => (
        <tr>{row.map((cell) => <td><b>{cell}</b> cell</td>)}</tr>
      )}</For>
    </table>
  );
}
`,
  };
  /** The callback's first `<b>…</b>`, which ends inside its JSX. */
  const bold = (file: string) => file.slice(file.indexOf("<b>"), file.indexOf("</b>") + 4);

  it.each(Object.entries(CALLBACKS))(
    "streams %s at every character of a write to the exact final source",
    (_, file) => {
      const projector = createPartialComponentProjectorV1(binding);
      let last: ReturnType<typeof candidate> | undefined;
      for (let end = 1; end <= file.length; end++) {
        const prefix = file.slice(0, end);
        const value = projector.project(prefix);
        expect(value.kind, `${end}: ${JSON.stringify(value)}`).not.toBe("invalid");
        if (value.kind === "candidate") {
          last = candidate(value);
          for (const { input, output } of last.manifest.received)
            expect(last.source.slice(output.start, output.end)).toBe(
              prefix.slice(input.start, input.end),
            );
        }
        // The callback's markup paints before the callback closes.
        if (end === file.indexOf("</b>") + 4) expect(last?.source).toContain(bold(file));
      }
      expect(last?.source).toBe(file);
      expect(last?.manifest.synthetic).toEqual([]);
    },
  );

  it.each(Object.entries(CALLBACKS))(
    "splices new text into %s's callback markup at every character",
    (_, file) => {
      const at = file.indexOf("</b>") + 4;
      const [before, after] = [file.slice(0, at), file.slice(at)];
      const inserted = ' <i>new</i> <em class="x">more</em>';
      const { painted } = stream(before, after, inserted, 1);
      expect(painted.length).toBeGreaterThan(3);
      expect(painted.at(-1)!.value.source).toBe(before + inserted + after);
    },
  );

  it("follows the callback's element sites, else the nearest enclosing one the roster has", () => {
    const file = CALLBACKS["a <For> list"];
    const { source, manifest } = candidate(project(file.slice(0, file.indexOf("</b>") + 2)));
    const rows = elementRows(source);
    const tags = (site: ReturnType<typeof partialComponentSiteV1>) =>
      site!.ids.map(
        (id) =>
          /^<([\w.]*)/u.exec(
            source.slice(rows.find((row) => row.ref.siteId === id)!.span.start),
          )![1],
      );
    expect(tags(partialComponentSiteV1(manifest, rows, 8, source))).toEqual([
      "b",
      "li",
      "For",
      "ul",
    ]);
    // A roster with no site inside the callback: the indicator points at the element around it.
    const callback = source.indexOf("{(x, i)");
    const outside = rows.filter((row) => row.span.start < callback);
    expect(tags(partialComponentSiteV1(manifest, outside, 8, source))).toEqual(["For", "ul"]);
  });

  const LIST = "export default function List() {\n  return <ul><li>One</li>";
  it.each([
    ["no arrow yet", '{["b"].map((x'],
    ["no body yet", '{["b"].map((x) =>'],
    ["a header it cannot read", '{["b"].slice(0, 4 / 2).map((x) => <li>Two'],
    ["JSX that is not a call's callback", '{ok && ["b"].map((x) => <li>Two'],
    ["an opening tag still arriving", '{["b"].map((x) => <li title="'],
  ])("keeps a callback with %s pending in a write", (_, expression) => {
    expect(candidate(project(LIST + expression)).source).toBe(`${LIST}{null}</ul>;\n}`);
  });

  it("keeps a callback whose header is not complete pending in a splice", () => {
    const file = `${LIST}</ul>;\n}\n`;
    const at = file.indexOf("</ul>");
    const [before, after] = [file.slice(0, at), file.slice(at)];
    const projector = createPartialComponentProjectorV1({ ...REPLACE, splice: { before, after } });
    expect(projector.project('{["b"].map((x').kind).toBe("pending");
    const value = candidate(projector.project('{["b"].map((x) => <li>Two</li>)}<li>Three</li>'));
    expect(value.source).toBe(`${before}{["b"].map((x) => <li>Two</li>)}<li>Three</li>${after}`);
    const open = createPartialComponentProjectorV1({ ...REPLACE, splice: { before, after } });
    expect(candidate(open.project('<li>Two</li>{["b"].map((x')).source).toBe(
      `${before}<li>Two</li>{null}${after}`,
    );
  });

  it.each([
    '{["a"].map((x) => <li>{x +}</li>)}</ul>;\n}\n',
    '{["a"].map((x) => { const y = ; return <li>{y}</li>; })}</ul>;\n}\n',
    '{["a"].map((x) => <li>A</li>))}</ul>;\n}\n',
  ])("invalidates a malformed callback in a write and holds it in a splice: %j", (rest) => {
    const projector = createPartialComponentProjectorV1(binding);
    let value: PartialComponentProjectionV1 | undefined;
    for (let end = 1; end <= rest.length; end++)
      value = projector.project(LIST + rest.slice(0, end));
    expect(value?.kind).toBe("invalid");
    const file = `${LIST}</ul>;\n}\n`;
    const at = file.indexOf("</ul>");
    const spliced = createPartialComponentProjectorV1({
      ...REPLACE,
      splice: { before: file.slice(0, at), after: file.slice(at) },
    });
    const inserted = rest.slice(0, rest.indexOf("</ul>"));
    for (let end = 1; end <= inserted.length; end++)
      expect(spliced.project(inserted.slice(0, end)).kind).not.toBe("invalid");
    expect(spliced.project(inserted).kind).not.toBe("candidate");
    expect(spliced.project(`${inserted}<li>Z</li>`).kind).toBe("pending");
  });
});
