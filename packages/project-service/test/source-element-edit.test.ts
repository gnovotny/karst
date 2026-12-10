import { beforeAll, describe, expect, it } from "vitest";
import type { NormFile } from "@karst/nf-transform";
import { applyNfOperationsV1, type NfCollectionFieldV1 } from "@karst/nf-transform/nf-operations";
import { nodeAtPath, type NormNode } from "@karst/nf-core";
import {
  FIXTURE_CATALOG_RECORDS,
  assemblyMarker,
  instanceMarker,
} from "./catalog-record-fixture.js";
import { Attr, Element, StrLit } from "@karst/nf-core/nodes";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import { hashCanonicalId } from "@karst/crypto";
import type { NfOperationResultV1, NfRefactorOperationV1 } from "@karst/nf-transform/nf-operations";
import { ownSourceTargetNfEditV1 } from "@karst/authoring-surface/source-target-contract";
import {
  sourceDeclarationFactsV1,
  sourceElementFactsV1,
  sourceEntryComponentV1,
  sourceExportedComponentRefusalV1,
  sourceFragmentAtV1,
  sourceMovedDeclarationGuardV1,
  sourceNfEditGuardV1,
  sourceRecordReferenceRefusalV1,
  sourceRenamedModuleBindingsV1,
  sourceRenderScopesV1,
  sourceUnreferencedDeclarationsV1,
} from "../src/source-element-edit.js";
import {
  sourceInstanceReadsGuardV1,
  sourceRefactorInstanceGuardV1,
} from "../src/source-instance-guards.js";
import {
  catalogInstanceSealsV1,
  catalogRecordNamesV1,
  createCatalogInstancesV1,
} from "../src/catalog-instance.js";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";

const normalize = async (files: Readonly<Record<string, string>>): Promise<readonly NormFile[]> =>
  (
    await normalizeProjectSourcesForDerive(
      Object.entries(files).map(([path, source]) => ({ path, source })),
      {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        authorImportableMembership: acceptedSourceAuthorImportableMembership(),
        nodeBuiltinImports: "admitted",
      },
    )
  ).files;

/** The first element of `path` that `matches`, as a node handle. */
function find(
  files: readonly NormFile[],
  path: string,
  matches: (element: NormNode & { readonly kind: "Element" }) => boolean,
) {
  const root = files.find((file) => file.path === path)!.nf;
  const walk = (node: NormNode, at: readonly number[]): readonly number[] | undefined => {
    if (Element.is(node) && matches(node)) return at;
    for (const [index, child] of node.children.entries()) {
      const found = walk(child, [...at, index]);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const occurrence = walk(root, []);
  if (occurrence === undefined) throw new Error(`no such element in ${path}`);
  return { kind: "node" as const, path, id: nodeAtPath(root, occurrence)!.id, occurrence };
}
const withId = (id: string) => (element: NormNode & { readonly kind: "Element" }) =>
  Element.attrs(element).some(
    (attr) =>
      Attr.is(attr) &&
      Attr.name(attr) === "id" &&
      StrLit.is(Attr.value(attr)) &&
      StrLit.value(Attr.value(attr) as never) === id,
  );
const withTag = (tag: string) => (element: NormNode & { readonly kind: "Element" }) =>
  Element.tag(element) === tag;

const APP = `import { For, Show } from "solid-js";
import { createRouter } from "@solidjs/router";
import { Button } from "karst/catalog";
import { Twice, OnlyInLoop, Passed, Nested } from "./parts";

const rows = [{ title: "a" }];
function helper() { return <i id="helper">helper</i>; }
function Layout(props: { children?: unknown }) { return <div id="layout">{props.children}</div>; }
function Home() {
  const columns = [{ cell: (row: { title: string }) => <span id="cell">{row.title}</span> }];
  const total = () => { for (const row of rows) { const item = <s id="statement">{row.title}</s>; void item; } return columns.length; };
  return <main id="home" class="a b" hidden {...rows[0]} data-n={total()}>
    <h1 id="title">Hello</h1>
    <p id="mixed">Hello {rows.length}</p>
    <Button id="save" variant="ghost">Save</Button>
    <br />
    <For each={rows}>{(row) => <li id="for">{row.title}</li>}</For>
    {rows.map(row => <em id="map">{row.title}</em>)}
    <Show when={rows[0]}>{(row) => <b id="show">{row().title}</b>}</Show>
    <Twice /><Twice />
    <For each={rows}>{() => <OnlyInLoop />}</For>
    <Nested />
    <Passed />
    {helper()}
  </main>;
}
function Other() {
  const config = { icon: Passed };
  return <section id="other">{config.icon.name}</section>;
}
function Unused() { return <aside id="unused" />; }
export default function Entry() { return <article id="entry" />; }
export const Router = createRouter({ routes: [{ component: Layout, children: [{ path: "/", component: Home }, { path: "/other", component: Other }] }] });
`;
const PARTS = `export function Twice() { return <i id="twice">t</i>; }
export function OnlyInLoop() { return <i id="loop-only">t</i>; }
export function Passed() { return <i id="passed">p</i>; }
export function Nested() { return <div id="nested"><Inner /></div>; }
function Inner() { return <i id="inner">deep</i>; }
`;
/** `APP` and `PARTS` normalized once: four describes read the same constant input. */
let appAndPartsNormalized: Promise<readonly NormFile[]> | undefined;
const appAndParts = () =>
  (appAndPartsNormalized ??= normalize({ "src/app.tsx": APP, "src/parts.tsx": PARTS }));

describe("render scope of an element", () => {
  let files: readonly NormFile[];
  beforeAll(async () => {
    files = await appAndParts();
  });
  const scopeOf = (
    path: string,
    id: string,
    entry?: { readonly path: string; readonly name: string },
  ) =>
    sourceRenderScopesV1({
      catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
      files,
      ...(entry === undefined ? {} : { entry }),
    })(find(files, path, withId(id)));

  it("is once in the body of a component one route row names, and through single mounts up to it", () => {
    expect(scopeOf("src/app.tsx", "title")).toEqual({ scope: "once" });
    // A conditional renders its function child at most once.
    expect(scopeOf("src/app.tsx", "show")).toEqual({ scope: "once" });
    expect(scopeOf("src/app.tsx", "layout")).toEqual({ scope: "once" });
    expect(scopeOf("src/app.tsx", "other")).toEqual({ scope: "once" });
    expect(scopeOf("src/parts.tsx", "nested")).toEqual({ scope: "once" });
    expect(scopeOf("src/parts.tsx", "inner")).toEqual({ scope: "once" });
  });

  it("reads the rows of a createRouter table, in place or in its own module, through defineRoute", async () => {
    const pages = `export function Layout(props: { children?: unknown }) { return <div id="layout">{props.children}</div>; }
export function Home() { return <main id="home" />; }
export function Other() { return <section id="other" />; }
`;
    const table = `createRouter({ routes: [{ component: Layout, children: defineRoutes([defineRoute({ path: "/", component: Home }), { path: "/other", component: Other }]) }] })`;
    const imports = `import { createRouter, defineRoute, defineRoutes } from "@solidjs/router";
import { Layout, Home, Other } from "./pages";
`;
    const entry = `export default function App() { return <Router>{(props) => props.children}</Router>; }\n`;
    for (const project of [
      {
        "src/pages.tsx": pages,
        "src/app.tsx": `${imports}const Router = ${table};\n${entry}`,
      } as Readonly<Record<string, string>>,
      {
        "src/pages.tsx": pages,
        "src/router.tsx": `${imports}export const Router = ${table};\n`,
        "src/app.tsx": `import { Router } from "./router";\n${entry}`,
      },
    ]) {
      const normalized = await normalize(project);
      const scope = sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files: normalized,
      });
      for (const id of ["layout", "home", "other"])
        expect(scope(find(normalized, "src/pages.tsx", withId(id))), id).toEqual({ scope: "once" });
    }
  });

  it("reads For and Show imported from @solidjs/web, which re-exports solid-js's, as solid-js's", async () => {
    const normalized = await normalize({
      "src/app.tsx": `import { For, Show } from "@solidjs/web";
import { createRouter } from "@solidjs/router";
const rows = [{ title: "a" }];
function Home() {
  return <main>
    <For each={rows}>{(row) => <li id="for">{row.title}</li>}</For>
    <Show when={rows[0]}>{(row) => <b id="show">{row().title}</b>}</Show>
    <Show when={rows[0]}><p id="plain">p</p></Show>
  </main>;
}
export const Router = createRouter({ routes: [{ path: "/", component: Home }] });
`,
    });
    const scope = (id: string) =>
      sourceRenderScopesV1({ catalogValues: STATIC_SESSION_CATALOG_VALUES_V1, files: normalized })(
        find(normalized, "src/app.tsx", withId(id)),
      );
    expect(scope("for")).toEqual({ scope: "repeated", reason: "loop" });
    expect(scope("show")).toEqual({ scope: "once" });
    expect(scope("plain")).toEqual({ scope: "once" });
  });

  it("is repeated under a loop and in a component with several uses or one use under a loop", () => {
    expect(scopeOf("src/app.tsx", "for")).toEqual({ scope: "repeated", reason: "loop" });
    expect(scopeOf("src/app.tsx", "map")).toEqual({ scope: "repeated", reason: "loop" });
    expect(scopeOf("src/app.tsx", "statement")).toEqual({ scope: "repeated", reason: "loop" });
    expect(scopeOf("src/parts.tsx", "twice")).toEqual({ scope: "repeated", reason: "uses" });
    expect(scopeOf("src/parts.tsx", "loop-only")).toEqual({ scope: "repeated", reason: "loop" });
  });

  it("is unknown in any other function, outside a component, and for a component used as a value or not at all", () => {
    expect(scopeOf("src/app.tsx", "cell")).toEqual({ scope: "unknown", reason: "callback" });
    expect(scopeOf("src/app.tsx", "helper")).toEqual({
      scope: "unknown",
      reason: "not-in-component",
    });
    expect(scopeOf("src/parts.tsx", "passed")).toEqual({ scope: "unknown", reason: "value-use" });
    expect(scopeOf("src/app.tsx", "unused")).toEqual({ scope: "unknown", reason: "no-use" });
    expect(scopeOf("src/app.tsx", "entry")).toEqual({ scope: "unknown", reason: "no-use" });
    expect(
      sourceRenderScopesV1({ catalogValues: STATIC_SESSION_CATALOG_VALUES_V1, files })({
        path: "src/Missing.tsx",
        occurrence: [0],
      }),
    ).toEqual({ scope: "unknown", reason: "unresolved" });
  });

  it("takes the entry component as a use only when it is given", () => {
    const entry = sourceEntryComponentV1(files, (path) => path === "src/app.tsx");
    expect(entry).toEqual({ path: "src/app.tsx", name: "Entry" });
    expect(sourceEntryComponentV1(files, (path) => path === "src/parts.tsx")).toBeUndefined();
    expect(scopeOf("src/app.tsx", "entry", entry)).toEqual({ scope: "once" });
    expect(scopeOf("src/app.tsx", "unused", entry)).toEqual({ scope: "unknown", reason: "no-use" });
  });

  it("never proves once through a routes lookalike, a value alias, an entry that is also mounted, or a cycle", async () => {
    const lookalike = await normalize({
      "src/app.tsx": `const createRouter = <T,>(options: T): T => options;
function Page() { return <p id="page">page</p>; }
export const Router = createRouter({ routes: [{ path: "/", component: Page }] });
`,
    });
    expect(
      sourceRenderScopesV1({ catalogValues: STATIC_SESSION_CATALOG_VALUES_V1, files: lookalike })(
        find(lookalike, "src/app.tsx", withId("page")),
      ),
    ).toEqual({ scope: "unknown", reason: "value-use" });

    const others = await normalize({
      "src/app.tsx": `import { createRouter } from "@solidjs/router";
function Real() { return <p id="real">real</p>; }
const alias = Real;
function Rec() { return <ul id="rec"><Rec /></ul>; }
function Ping() { return <b id="ping"><Pong /></b>; }
function Pong() { return <b id="pong"><Ping /></b>; }
function Tabbed() { return <p id="tabbed">tab</p>; }
function Page() { const tabs = [{ component: Tabbed }]; return <main id="page"><Real />{tabs.length}{alias.name}</main>; }
export default function Entry() { return <article id="entry"><Entry2 /></article>; }
function Entry2() { return <i id="entry2">e</i>; }
export const Router = createRouter({ routes: [{ path: "/", component: Page }, { path: "/rec", component: Rec }, { path: \`/\${"x"}\`, component: Entry2 }] });
`,
    });
    const scope = (id: string, entry?: { readonly path: string; readonly name: string }) =>
      sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files: others,
        ...(entry === undefined ? {} : { entry }),
      })(find(others, "src/app.tsx", withId(id)));
    expect(scope("page")).toEqual({ scope: "once" });
    // \`const alias = Real\` reads Real as a value beside its one mount.
    expect(scope("real")).toEqual({ scope: "unknown", reason: "value-use" });
    // A route row and its own mount are two uses.
    expect(scope("rec")).toEqual({ scope: "repeated", reason: "uses" });
    expect(scope("ping")).toEqual({ scope: "unknown", reason: "unresolved" });
    expect(scope("pong")).toEqual({ scope: "unknown", reason: "unresolved" });
    // A \`component\` property outside the routes table is a value use.
    expect(scope("tabbed")).toEqual({ scope: "unknown", reason: "value-use" });
    // A row whose path is not a string literal is not a row of the table: its component is a value use beside its mount.
    expect(scope("entry2", { path: "src/app.tsx", name: "Entry" })).toEqual({
      scope: "unknown",
      reason: "value-use",
    });
    // The entry and a JSX mount of it are two uses.
    const mounted = await normalize({
      "src/app.tsx": `export default function Entry() { return <article id="entry" />; }
export function Wrapper() { return <Entry />; }
`,
    });
    expect(
      sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files: mounted,
        entry: { path: "src/app.tsx", name: "Entry" },
      })(find(mounted, "src/app.tsx", withId("entry"))),
    ).toEqual({ scope: "repeated", reason: "uses" });
  });

  it("counts an unchanged module's references against the current modules it reads", async () => {
    const APP_READING_VIEW = `import { View } from "./view";
export default function Entry() { return <article id="entry"><View /></article>; }
export const alias = View;
`;
    const before = await normalize({
      "src/app.tsx": APP_READING_VIEW,
      "src/view.tsx": `export function View() { return <h1 id="view">v</h1>; }\n`,
    });
    // `View` moves to the second statement; the app module is the same object.
    const moved = await normalize({
      "src/app.tsx": APP_READING_VIEW,
      "src/view.tsx": `const pad = 1;\nexport function View() { return <h1 id="view">{pad}</h1>; }\n`,
    });
    const after = [before.find((file) => file.path === "src/app.tsx")!, moved[1]!];
    expect(after[1]!.path).toBe("src/view.tsx");
    const scope = (files: readonly NormFile[]) =>
      sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files,
        entry: { path: "src/app.tsx", name: "Entry" },
      })(find(files, "src/view.tsx", withId("view")));
    // `alias` reads `View` as a value beside its one mount, before and after the move.
    expect(scope(before)).toEqual({ scope: "unknown", reason: "value-use" });
    expect(scope(after)).toEqual({ scope: "unknown", reason: "value-use" });
  });

  it("takes an entry its routes table names at / as rendered once, through its row", async () => {
    // The shape a project's first page fill leaves: the starter's entry component routed at `/`.
    const routed = await normalize({
      "src/app.tsx": `import { createRouter } from "@solidjs/router";
export default function App() { return <main id="app">home</main>; }
function Deals() { return <p id="deals">deals</p>; }
export const Router = createRouter({ routes: [{ path: "/", component: App }, { path: "/deals", component: Deals }] });
`,
    });
    const entry = sourceEntryComponentV1(routed, (path) => path === "src/app.tsx");
    const scope = (files: typeof routed) =>
      sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files,
        ...(entry === undefined ? {} : { entry }),
      })(find(files, "src/app.tsx", withId("app")));
    expect(entry).toEqual({ path: "src/app.tsx", name: "App" });
    expect(scope(routed)).toEqual({ scope: "once" });
    // A program host mounts its entry beside any route row naming it.
    expect(
      sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files: routed,
        ...(entry === undefined ? {} : { entry }),
        mountable: () => true,
      })(find(routed, "src/app.tsx", withId("app"))),
    ).toEqual({ scope: "repeated", reason: "uses" });
    // A route row and a JSX mount of the entry are still two uses.
    const remounted = await normalize({
      "src/app.tsx": `import { createRouter } from "@solidjs/router";
export default function App() { return <main id="app">home</main>; }
function Deals() { return <section><App /></section>; }
export const Router = createRouter({ routes: [{ path: "/", component: App }, { path: "/deals", component: Deals }] });
`,
    });
    expect(scope(remounted)).toEqual({ scope: "repeated", reason: "uses" });
  });
});

describe("JSX handed to a component (render scope rule 2)", () => {
  const HANDED = `import { For, Loading, Match, Show, Switch, splitProps } from "solid-js";
import { Dynamic } from "@solidjs/web";
import { A, createRouter } from "@solidjs/router";
import { Card, CardContent, Presence } from "karst/catalog";

type Slots = { head?: unknown; children?: unknown; class?: string };
const xs = [1];
const ns = { Wrap: "div" };
function Grid(props: Slots) { return <ul><For each={xs}>{() => <li>{props.head}{props.children}</li>}</For></ul>; }
function Once(props: Slots) { return <section><header>{props.head}</header><Show when={xs[0]}>{props.children}</Show></section>; }
function Doubled(props: Slots) { return <div>{props.children}{props.children}</div>; }
function Whole(props: Slots) { const [local, others] = splitProps(props, ["class"]); return <div class={local.class} {...others} />; }
function Destructured({ children }: Slots) { return <div>{children}</div>; }
function Through(props: Slots) { return <Once>{props.children}</Once>; }
function ThroughGrid(props: Slots) { return <Grid>{props.children}</Grid>; }
function Deferred(props: Slots) { const kids = () => props.children; return <div>{kids()}</div>; }
function Self(props: Slots) { return <Self>{props.children}</Self>; }
function Unread() { return <hr />; }
function Page() {
  return <main>
    <Grid head={<b id="grid-prop">h</b>}><span id="grid-child">Edit</span></Grid>
    <Once head={<b id="once-prop">h</b>}><div><span id="once-child">Edit</span></div></Once>
    <Doubled><span id="doubled-child" /></Doubled>
    <Whole><span id="whole-child" /></Whole>
    <Destructured><span id="destructured-child" /></Destructured>
    <Through><span id="through-child" /></Through>
    <ThroughGrid><span id="through-grid-child" /></ThroughGrid>
    <Deferred><span id="deferred-child" /></Deferred>
    <Self><span id="self-child" /></Self>
    <Unread><span id="unread-child" /></Unread>
    <Grid>{() => <span id="grid-function" />}</Grid>
    <Show when={xs[0]} fallback={<p id="show-fallback">None</p>}><p id="show-plain">Some</p></Show>
    <Switch><Match when={xs[0]}><p id="match-plain">A</p></Match><Match when={xs[1]}>{(x) => <p id="match-function">{x()}</p>}</Match></Switch>
    <Loading fallback={<p id="loading-fallback">Wait</p>}><p id="loading-plain">Loaded</p></Loading>
    <For each={xs}><p id="for-plain" /></For>
    <Card><CardContent><p id="card-child">In a card</p></CardContent></Card>
    <Card as="section"><p id="card-as-tag" /></Card>
    <Card as={Grid}><p id="card-as-component" /></Card>
    <Card {...ns}><p id="card-spread" /></Card>
    <Card title={<b id="card-prop">t</b>} />
    <Presence><p id="unlisted-child" /></Presence>
    <A href="/"><span id="package-child" /></A>
    <Dynamic component={ns.Wrap}><span id="dynamic-child" /></Dynamic>
    <ns.Wrap><span id="member-child" /></ns.Wrap>
  </main>;
}
export const Router = createRouter({ routes: [{ path: "/", component: Page }] });
`;
  let files: readonly NormFile[];
  beforeAll(async () => {
    files = await normalize({ "src/app.tsx": HANDED });
  });
  const scopeOf = (id: string) =>
    sourceRenderScopesV1({ catalogValues: STATIC_SESSION_CATALOG_VALUES_V1, files })(
      find(files, "src/app.tsx", withId(id)),
    );
  const handed = { scope: "unknown", reason: "handed" };

  it("is once when the project component reads the prop once at a place that renders once", () => {
    for (const id of ["once-prop", "once-child", "destructured-child", "through-child"])
      expect(scopeOf(id), id).toEqual({ scope: "once" });
  });

  it("is unknown when the project component reads the prop in a loop, twice, never, in a callback, or uses its props whole", () => {
    for (const id of [
      "grid-prop",
      "grid-child",
      "doubled-child",
      "whole-child",
      "through-grid-child",
      "deferred-child",
      "self-child",
      "unread-child",
    ]) {
      expect(scopeOf(id), id).toEqual(handed);
    }
    // The outermost cause is the reason: the use that is handed the function, then the function.
    expect(scopeOf("grid-function")).toEqual(handed);
  });

  it("is once as the plain or function child of a solid-js conditional or boundary, and unknown through any of their props", () => {
    for (const id of ["show-plain", "match-plain", "match-function", "loading-plain"])
      expect(scopeOf(id), id).toEqual({ scope: "once" });
    for (const id of ["show-fallback", "loading-fallback", "for-plain"])
      expect(scopeOf(id), id).toEqual(handed);
  });

  it("is once as the children of a listed catalog component, and unknown through its other props, a spread or a computed host", () => {
    for (const id of ["card-child", "card-as-tag"])
      expect(scopeOf(id), id).toEqual({ scope: "once" });
    for (const id of ["card-as-component", "card-spread", "card-prop", "unlisted-child"])
      expect(scopeOf(id), id).toEqual(handed);
  });

  it("reads the listed catalog components from the session's catalog values", () => {
    const listed = STATIC_SESSION_CATALOG_VALUES_V1.componentsRenderingChildrenOnce;
    expect(listed).toContain("Card");
    expect(listed).not.toContain("Presence");
    const catalogValues = {
      ...STATIC_SESSION_CATALOG_VALUES_V1,
      componentsRenderingChildrenOnce: [...listed.filter((name) => name !== "Card"), "Presence"],
    };
    const sessionScopeOf = (id: string) =>
      sourceRenderScopesV1({ files, catalogValues })(find(files, "src/app.tsx", withId(id)));
    expect(sessionScopeOf("card-as-tag")).toEqual(handed);
    expect(sessionScopeOf("unlisted-child")).toEqual({ scope: "once" });
  });

  it("is unknown under any other component", () => {
    for (const id of ["package-child", "dynamic-child", "member-child"])
      expect(scopeOf(id), id).toEqual(handed);
  });
});

describe("uses the file set cannot show (render scope rule 4)", () => {
  it("is unknown for an exported component of a mountable module other than the entry", async () => {
    const files = await normalize({
      "karst-programs/demo/Main.tsx": `export function Panel() { return <p id="panel">p</p>; }
function Local() { return <p id="local">l</p>; }
export default function Main() { return <main id="main"><Panel /><Local /></main>; }
`,
    });
    const path = "karst-programs/demo/Main.tsx";
    const scope = (id: string, mountable: boolean) =>
      sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files,
        entry: { path, name: "Main" },
        ...(mountable ? { mountable: (module: string) => module === path } : {}),
      })(find(files, path, withId(id)));
    // Each exported component is a client entry the application may also mount.
    expect(scope("panel", true)).toEqual({ scope: "unknown", reason: "external-use" });
    expect(scope("panel", false)).toEqual({ scope: "once" });
    expect(scope("local", true)).toEqual({ scope: "once" });
    expect(scope("main", true)).toEqual({ scope: "once" });
  });

  it("is unknown for an exported component of a module a dynamic import names", async () => {
    const files = await normalize({
      "src/app.tsx": `import { lazy } from "solid-js";
import { Info } from "./cards";
import { Plain } from "./plain";
const Late = lazy(() => import("./cards").then((module) => ({ default: module.Info })));
export default function App() { return <main><Info /><Plain /><Late /></main>; }
`,
      "src/cards.tsx": `export function Info() { return <p id="info"><Inner /></p>; }
function Inner() { return <i id="inner">i</i>; }
`,
      "src/plain.tsx": `export function Plain() { return <p id="plain">p</p>; }
`,
    });
    const scope = (path: string, id: string) =>
      sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files,
        entry: { path: "src/app.tsx", name: "App" },
      })(find(files, path, withId(id)));
    expect(scope("src/cards.tsx", "info")).toEqual({ scope: "unknown", reason: "dynamic-import" });
    // The reason of a component on the way to the element is the element's.
    expect(scope("src/cards.tsx", "inner")).toEqual({ scope: "unknown", reason: "dynamic-import" });
    expect(scope("src/plain.tsx", "plain")).toEqual({ scope: "once" });
  });
  it("takes a page file's default export as mounted once by the generated file-route manifest", async () => {
    const files = await normalize({
      "src/routes/about.tsx": `function Card() { return <p id="card">c</p>; }
export default function About() { return <main id="about"><Card /></main>; }
`,
      "src/routes/twice.tsx": `export default function Twice() { return <section id="twice" />; }
export function Wrap() { return <div><Twice /></div>; }
`,
    });
    const scope = (path: string, id: string, routePages?: ReadonlySet<string>) =>
      sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files,
        ...(routePages === undefined ? {} : { routePages }),
      })(find(files, path, withId(id)));
    const pages = new Set(["src/routes/about.tsx", "src/routes/twice.tsx"]);
    expect(scope("src/routes/about.tsx", "about")).toEqual({ scope: "unknown", reason: "no-use" });
    expect(scope("src/routes/about.tsx", "about", pages)).toEqual({ scope: "once" });
    expect(scope("src/routes/about.tsx", "card", pages)).toEqual({ scope: "once" });
    // A page component its own module also mounts renders twice.
    expect(scope("src/routes/twice.tsx", "twice", pages)).toEqual({
      scope: "repeated",
      reason: "uses",
    });
  });
});

describe("element facts", () => {
  let files: readonly NormFile[];
  beforeAll(async () => {
    files = await appAndParts();
  });
  const facts = (
    path: string,
    matches: Parameters<typeof find>[2],
    owned: Parameters<typeof sourceElementFactsV1>[0]["owned"] = [],
  ) =>
    sourceElementFactsV1({
      files,
      element: find(files, path, matches),
      owned,
      writable: (target) => target === "src/app.tsx",
      executor: path === "src/app.tsx" ? "esm" : "interpreter",
      renderScope: sourceRenderScopesV1({ catalogValues: STATIC_SESSION_CATALOG_VALUES_V1, files }),
    });

  it("reads attributes, the spread, the content, the tag, the module's executor and the render scope", () => {
    const home = find(files, "src/app.tsx", withId("home"));
    expect(facts("src/app.tsx", withId("home"))).toEqual({
      element: home,
      tag: { kind: "intrinsic", tag: "main" },
      attributes: [
        { name: "id", spreadAfter: true, value: "string", text: "home" },
        { name: "class", spreadAfter: true, value: "string", text: "a b" },
        { name: "hidden", spreadAfter: true, value: "boolean", boolean: true },
        { name: "data-n", spreadAfter: false, value: "expression" },
      ],
      spread: true,
      content: { kind: "other" },
      holder: { kind: "other" },
      writable: true,
      executor: "esm",
      renderScope: { scope: "once" },
    });
    expect(facts("src/app.tsx", withId("title"))).toMatchObject({
      spread: false,
      content: { kind: "text", text: "Hello" },
    });
    expect(facts("src/app.tsx", withId("mixed"))).toMatchObject({ content: { kind: "other" } });
    expect(facts("src/app.tsx", withTag("br"))).toMatchObject({
      tag: { kind: "intrinsic", tag: "br" },
      attributes: [],
      content: { kind: "none" },
    });
    expect(facts("src/app.tsx", withId("save"))).toMatchObject({
      tag: { kind: "catalog", tag: "Button", component: "Button" },
      attributes: [
        { name: "id", value: "string", text: "save" },
        { name: "variant", value: "string", text: "ghost" },
      ],
      content: { kind: "text", text: "Save" },
    });
    expect(facts("src/app.tsx", withTag("Twice"))).toMatchObject({
      tag: { kind: "project", tag: "Twice", component: { path: "src/parts.tsx", name: "Twice" } },
    });
    expect(facts("src/app.tsx", withTag("For"))).toMatchObject({
      tag: { kind: "unknown", tag: "For" },
    });
    expect(facts("src/parts.tsx", withId("twice"))).toMatchObject({
      writable: false,
      executor: "interpreter",
      renderScope: { scope: "repeated", reason: "uses" },
    });
  });

  it("names the template instance that owns the element's module-level declaration", () => {
    const title = find(files, "src/app.tsx", withId("title"));
    const owned = [
      { instance: "i:home", path: "src/app.tsx", name: "Home", index: title.occurrence[0]! },
    ];
    expect(facts("src/app.tsx", withId("title"), owned)?.instance).toBe("i:home");
    expect(facts("src/app.tsx", withId("layout"), owned)?.instance).toBeUndefined();
    expect(
      facts("src/parts.tsx", withId("twice"), [{ ...owned[0]!, path: "src/parts.tsx" }])?.instance,
    ).toBeUndefined();
  });

  it("reads nothing for a handle of another revision or a node that is not an element, and tells a fragment", async () => {
    const title = find(files, "src/app.tsx", withId("title"));
    const read = (element: typeof title) =>
      sourceElementFactsV1({
        files,
        element,
        owned: [],
        writable: () => true,
        executor: "esm",
        renderScope: sourceRenderScopesV1({
          catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
          files,
        }),
      });
    expect(read({ ...title, id: `b3:${"0".repeat(32)}` })).toBeUndefined();
    expect(read({ ...title, occurrence: [...title.occurrence, 99] })).toBeUndefined();
    const statement = nodeAtPath(files.find((file) => file.path === "src/app.tsx")!.nf, [
      title.occurrence[0]!,
    ])!;
    expect(
      read({
        kind: "node",
        path: "src/app.tsx",
        id: statement.id,
        occurrence: [title.occurrence[0]!],
      }),
    ).toBeUndefined();
    expect(sourceFragmentAtV1(files, title)).toBe(false);

    const wrapped = await normalize({
      "src/app.tsx": "export default function App() { return <><p>a</p><p>b</p></>; }\n",
    });
    const occurrence = [0, 2, 0, 0];
    const fragment = nodeAtPath(wrapped[0]!.nf, occurrence)!;
    expect(fragment.kind).toBe("Fragment");
    const handle = { kind: "node" as const, path: "src/app.tsx", id: fragment.id, occurrence };
    expect(
      sourceElementFactsV1({
        files: wrapped,
        element: handle,
        owned: [],
        writable: () => true,
        executor: "esm",
        renderScope: sourceRenderScopesV1({
          catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
          files: wrapped,
        }),
      }),
    ).toBeUndefined();
    expect(sourceFragmentAtV1(wrapped, handle)).toBe(true);
    expect(sourceFragmentAtV1(wrapped, { ...handle, id: `b3:${"0".repeat(32)}` })).toBe(false);
  });
});

const STRUCTURE = `import { For } from "solid-js";
const items = [1, 2];
const extra = { title: "x" };
export default function App() {
  const open = () => items.length > 1;
  return <main id="root">
    <h1 id="head">Title</h1>
    <>
      <p id="in-fragment">a</p>
    </>
    {open() && <aside id="cond" />}
    <ul id="list"><For each={items}>{(item) => <li id="item"><b id="inner">{item}</b></li>}</For></ul>
    {items.map((item) => { return <em id="mapped">{item}</em>; })}
    <input id="field" maxLength={20} disabled required={false} value={String(open())} {...extra} title="t" />
  </main>;
}
`;

describe("element structure facts", () => {
  let files: readonly NormFile[];
  let app: readonly NormFile[];
  beforeAll(async () => {
    files = await normalize({ "src/app.tsx": STRUCTURE });
    app = await appAndParts();
  });
  const facts = (id: string, from = files) =>
    sourceElementFactsV1({
      files: from,
      element: find(from, "src/app.tsx", withId(id)),
      owned: [],
      writable: () => true,
      executor: "esm",
      renderScope: sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files: from,
      }),
    })!;
  /** What a handle names: an element's tag, else the node's kind; it must name that node. */
  const named = (
    handle: { readonly path: string; readonly id: string; readonly occurrence: readonly number[] },
    from = files,
  ) => {
    const node = nodeAtPath(from.find((file) => file.path === handle.path)!.nf, handle.occurrence)!;
    expect(node.id).toBe(handle.id);
    return Element.is(node) ? Element.tag(node) : node.kind;
  };

  it("names the JSX element or fragment that holds an element, and that parent's element and fragment children in order", () => {
    const head = facts("head");
    expect(head.holder).toEqual({
      kind: "element",
      parent: find(files, "src/app.tsx", withId("root")),
      children: expect.any(Array),
    });
    if (head.holder.kind === "other") throw new Error("expected a JSX holder");
    // Text, `{open() && …}` and `{items.map(…)}` are not element children.
    expect(head.holder.children.map((child) => named(child))).toEqual([
      "h1",
      "Fragment",
      "ul",
      "input",
    ]);
    expect(head.holder.children[0]).toEqual(head.element);
    const inside = facts("in-fragment").holder;
    if (inside.kind === "other") throw new Error("expected a JSX holder");
    expect([
      inside.kind,
      named(inside.parent),
      inside.children.map((child) => named(child)),
    ]).toEqual(["fragment", "Fragment", ["p"]]);
    expect(inside.parent).toEqual(head.holder.children[1]);
    // A component's returned root, a conditional's operand and a callback's result are held by no JSX.
    for (const id of ["root", "cond", "mapped", "item"])
      expect(facts(id).holder, id).toEqual({ kind: "other" });
    expect(facts("inner").holder).toMatchObject({
      kind: "element",
      parent: find(files, "src/app.tsx", withId("item")),
    });
  });

  it("names the innermost construct that repeats an element and whether the element is its item root", () => {
    const item = facts("item").repeating!;
    expect([named(item.construct), item.itemRoot]).toEqual(["Arrow", true]);
    // An element inside the item is code of the item, repeated by the same construct.
    expect(facts("inner").repeating).toEqual({ construct: item.construct, itemRoot: false });
    // A block body's `return` is the item root too.
    const mapped = facts("mapped").repeating!;
    expect([named(mapped.construct), mapped.itemRoot]).toEqual(["Arrow", true]);
    expect(mapped.construct).not.toEqual(item.construct);
    for (const id of ["root", "head", "cond", "field"])
      expect(facts(id).repeating, id).toBeUndefined();
    // A loop statement repeats its body; nothing in it is an item root. Other callbacks and a conditional's function child repeat nothing.
    const statement = facts("statement", app).repeating!;
    expect([named(statement.construct, app), statement.itemRoot]).toEqual(["ForOf", false]);
    expect([
      named(facts("for", app).repeating!.construct, app),
      facts("for", app).repeating!.itemRoot,
    ]).toEqual(["Arrow", true]);
    for (const id of ["cell", "show", "title"])
      expect(facts(id, app).repeating, id).toBeUndefined();
  });

  it("tells the holder jsx.remove accepts: every element the facts call held by other is the one it refuses for its holder", () => {
    const ids = [...STRUCTURE.matchAll(/ id="([^"]+)"/gu)].map((match) => match[1]!);
    expect(ids).toHaveLength(9);
    for (const id of ids) {
      const outcome = applyNfOperationsV1({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        files,
        operations: [{ kind: "jsx.remove", target: find(files, "src/app.tsx", withId(id)) }],
      });
      const reason =
        outcome.kind === "refused"
          ? (outcome.diagnostic.repair.params as { readonly reason?: string }).reason
          : undefined;
      expect(
        [id, reason === "jsx-holder"],
        `${id}: ${JSON.stringify(outcome.kind === "refused" ? outcome.diagnostic : outcome.kind)}`,
      ).toEqual([id, facts(id).holder.kind === "other"]);
    }
  });

  it("reads each attribute's literal kind and whether a spread follows it", () => {
    expect(facts("field").attributes).toEqual([
      { name: "id", spreadAfter: true, value: "string", text: "field" },
      { name: "maxLength", spreadAfter: true, value: "number", number: 20 },
      { name: "disabled", spreadAfter: true, value: "boolean", boolean: true },
      { name: "required", spreadAfter: true, value: "boolean", boolean: false },
      { name: "value", spreadAfter: true, value: "expression" },
      { name: "title", spreadAfter: false, value: "string", text: "t" },
    ]);
    expect(facts("field").spread).toBe(true);
  });
});

const VALUES = `import { createSignal as signal, For } from "solid-js";
import * as Solid from "solid-js";
import { createSignal as lookalike } from "./local";
export const PAGE_SIZE = 20;
const OFFSET = -5;
export const TITLE = "Orders";
const ENABLED = false;
let mutable = 3;
const computed = PAGE_SIZE * 2;
const [shared] = signal(1);
export default function App() {
  const [count] = signal(0);
  const [spaced] = Solid.createSignal(true);
  const [label] = signal("x", { equals: false });
  const [fake] = lookalike(0);
  const [other] = createSignal(0);
  const [none] = signal<number>();
  const LIMIT = 5;
  return <main>
    {count()}{String(spaced())}{label()}{fake()}{other()}{String(none())}{LIMIT}{OFFSET}{TITLE}{String(ENABLED)}{mutable}{computed}{shared()}{helper()}
    <For each={[1]}>{() => { const EACH = 1; return <i>{EACH}</i>; }}</For>
  </main>;
}
function Twice() { const ONE = 1; return <b>{ONE}{PAGE_SIZE}</b>; }
export function Pair() { return <><Twice /><Twice /></>; }
function createSignal(value: number) { return [() => value]; }
function helper() { const INNER = 1; return INNER; }
`;

describe("declaration value facts", () => {
  let files: readonly NormFile[];
  beforeAll(async () => {
    files = await normalize({
      "src/app.tsx": VALUES,
      "src/local.ts": "export function createSignal(value: number) { return [() => value]; }\n",
      "src/pager.tsx":
        'import { PAGE_SIZE as size } from "./app";\nexport function Pager() { const PAGE_SIZE = 3; return <b>{size}{PAGE_SIZE}</b>; }\n',
      "src/index.ts": 'export { TITLE } from "./app";\n',
      "src/far.tsx":
        'import { TITLE as heading } from "./index";\nexport function Far() { return <h1>{heading} {heading}</h1>; }\n',
    });
  });
  /** The `VarDecl` that binds `name`, alone or first of an array pattern, as a node handle. */
  const declared = (name: string) => {
    const root = files.find((file) => file.path === "src/app.tsx")!.nf;
    const walk = (node: NormNode, at: readonly number[]): readonly number[] | undefined => {
      const target = node.kind === "VarDecl" ? node.children[0]! : undefined;
      const bound = target?.kind === "ArrayPattern" ? target.children[0] : target;
      if (bound?.kind === "Ident" && bound.atoms[0] === name) return at;
      for (const [index, child] of node.children.entries()) {
        const found = walk(child, [...at, index]);
        if (found !== undefined) return found;
      }
      return undefined;
    };
    const occurrence = walk(root, [])!;
    return {
      kind: "node" as const,
      path: "src/app.tsx",
      id: nodeAtPath(root, occurrence)!.id,
      occurrence,
    };
  };
  const facts = (
    name: string,
    owned: Parameters<typeof sourceDeclarationFactsV1>[0]["owned"] = [],
  ) =>
    sourceDeclarationFactsV1({
      files,
      declaration: declared(name),
      owned,
      writable: (path) => path === "src/app.tsx",
      executor: "interpreter",
      renderScope: sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files,
        entry: { path: "src/app.tsx", name: "App" },
      }),
    });
  const literalAt = (handle: { readonly id: string; readonly occurrence: readonly number[] }) => {
    const node = nodeAtPath(
      files.find((file) => file.path === "src/app.tsx")!.nf,
      handle.occurrence,
    )!;
    expect(node.id).toBe(handle.id);
    return node.kind;
  };

  it("reads a module-level const literal: its literal handle, kind, scope, writability and executor", () => {
    const size = facts("PAGE_SIZE")!;
    expect(size).toEqual({
      declaration: declared("PAGE_SIZE"),
      form: "const",
      literal: {
        kind: "node",
        path: "src/app.tsx",
        id: expect.any(String),
        occurrence: [...declared("PAGE_SIZE").occurrence, 2],
      },
      value: { kind: "number", value: 20 },
      scope: { kind: "module" },
      reads: expect.any(Array),
      writable: true,
      executor: "interpreter",
    });
    expect(literalAt(size.literal)).toBe("NumLit");
    // A negative number is `-` on a number: the edit replaces both.
    expect(facts("OFFSET")).toMatchObject({ value: { kind: "number", value: -5 } });
    expect(literalAt(facts("OFFSET")!.literal)).toBe("Unary");
    expect(facts("TITLE")).toMatchObject({
      form: "const",
      value: { kind: "string", value: "Orders" },
    });
    expect(facts("ENABLED")).toMatchObject({
      form: "const",
      value: { kind: "boolean", value: false },
    });
  });

  it("reads createSignal(<literal>) only when the callee resolves to the solid-js export, an aliased import included", () => {
    const count = facts("count")!;
    expect(count).toMatchObject({
      form: "signal",
      value: { kind: "number", value: 0 },
      scope: {
        kind: "component",
        component: { path: "src/app.tsx", name: "App" },
        renderScope: { scope: "once" },
      },
    });
    expect(literalAt(count.literal)).toBe("NumLit");
    expect(count.literal.occurrence.slice(0, -1)).toEqual([...count.declaration.occurrence, 2]);
    // The start value is the first argument; options after it do not matter.
    expect(facts("label")).toMatchObject({ form: "signal", value: { kind: "string", value: "x" } });
    // A member of a namespace import of solid-js is its export too.
    expect(facts("spaced")).toMatchObject({
      form: "signal",
      value: { kind: "boolean", value: true },
    });
    expect(facts("shared")).toMatchObject({
      form: "signal",
      value: { kind: "number", value: 1 },
      scope: { kind: "module" },
    });
    // A local function or another module's export named createSignal is not the signal; no start value is no literal.
    for (const name of ["other", "fake", "none"]) expect(facts(name), name).toBeUndefined();
  });

  it("counts the identifiers that read a declaration: in its module, and through named, renamed and re-exported imports", async () => {
    // Twice in its module and once in an importer under another name; a local of the same name there is not it.
    expect(facts("PAGE_SIZE")?.reads.length).toBe(3);
    // Each read by its module and NF path: an identifier there.
    for (const read of facts("PAGE_SIZE")!.reads)
      expect(
        nodeAtPath(files.find((file) => file.path === read.path)!.nf, read.at)?.kind,
        read.path,
      ).toBe("Ident");
    expect(facts("PAGE_SIZE")!.reads.map((read) => read.path)).toEqual([
      "src/app.tsx",
      "src/app.tsx",
      "src/pager.tsx",
    ]);
    // Once in its module and twice through a re-export.
    expect(facts("TITLE")?.reads.length).toBe(3);
    expect(facts("OFFSET")?.reads.length).toBe(1);
    // A component-scope declaration is read in its component only.
    expect(facts("LIMIT")?.reads.length).toBe(1);
    expect(facts("count")?.reads.length).toBe(1);
    // A project namespace import, which could read it whole, does not normalize.
    const sources = {
      "src/app.tsx": VALUES,
      "src/local.ts": "export function createSignal(value: number) { return [() => value]; }\n",
    };
    await expect(
      normalize({
        ...sources,
        "src/ns.ts": 'import * as Values from "./app";\nexport const n = Values.PAGE_SIZE;\n',
      }),
    ).rejects.toMatchObject({ code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED" });
    // A default import reads App, not every declaration exported by its module.
    const withDefault = await normalize({
      ...sources,
      "src/default.ts": 'import App from "./app";\nexport const component = App;\n',
    });
    const size = sourceDeclarationFactsV1({
      files: withDefault,
      declaration: declared("PAGE_SIZE"),
      owned: [],
      writable: () => true,
      executor: "interpreter",
      renderScope: sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files: withDefault,
        entry: { path: "src/app.tsx", name: "App" },
      }),
    });
    expect(size?.reads.map((read) => read.path)).toEqual(["src/app.tsx", "src/app.tsx"]);
  });

  it("reads nothing for a let, a computed initializer, or a place outside the module level and module-level components", () => {
    for (const name of ["mutable", "computed", "INNER"]) expect(facts(name), name).toBeUndefined();
    const statement = files.find((file) => file.path === "src/app.tsx")!.nf;
    expect(
      sourceDeclarationFactsV1({
        files,
        declaration: { ...declared("PAGE_SIZE"), id: `b3:${"0".repeat(32)}` },
        owned: [],
        writable: () => true,
        executor: "esm",
        renderScope: () => ({ scope: "once" }),
      }),
    ).toBeUndefined();
    expect(
      sourceDeclarationFactsV1({
        files,
        declaration: {
          kind: "node",
          path: "src/app.tsx",
          id: statement.children[0]!.id,
          occurrence: [0],
        },
        owned: [],
        writable: () => true,
        executor: "esm",
        renderScope: () => ({ scope: "once" }),
      }),
    ).toBeUndefined();
  });

  it("reads a component-scope declaration's render scope as an element's at its place, and its owning template instance", () => {
    expect(facts("LIMIT")).toMatchObject({
      form: "const",
      scope: { kind: "component", renderScope: { scope: "once" } },
    });
    expect(facts("EACH")).toMatchObject({
      scope: {
        kind: "component",
        component: { name: "App" },
        renderScope: { scope: "repeated", reason: "loop" },
      },
    });
    expect(facts("ONE")).toMatchObject({
      scope: {
        kind: "component",
        component: { name: "Twice" },
        renderScope: { scope: "repeated", reason: "uses" },
      },
    });
    const owned = [
      {
        instance: "i:app",
        path: "src/app.tsx",
        name: "App",
        index: declared("LIMIT").occurrence[0]!,
      },
    ];
    expect(facts("LIMIT", owned)?.instance).toBe("i:app");
    expect(facts("PAGE_SIZE", owned)?.instance).toBeUndefined();
  });
});

describe("element edit input and guards", () => {
  let files: readonly NormFile[];
  beforeAll(async () => {
    files = await appAndParts();
  });
  const setClass = (id: string, path = "src/app.tsx") => ({
    kind: "jsx.property.set" as const,
    target: find(files, path, withId(id)),
    name: "class",
    valueExpression: '"x"',
  });
  const guard = (
    operation: ReturnType<typeof setClass>,
    options: {
      readonly scope?: "all";
      readonly owned?: Parameters<typeof sourceNfEditGuardV1>[0]["owned"];
    } = {},
  ) =>
    sourceNfEditGuardV1({
      files,
      edit: {
        operations: [operation],
        ...(options.scope === undefined ? {} : { scope: options.scope }),
      },
      owned: options.owned ?? [],
      renderScope: sourceRenderScopesV1({ catalogValues: STATIC_SESSION_CATALOG_VALUES_V1, files }),
    });

  it("owns element operations on one node handle, and one structural or value operation alone", () => {
    const target = find(files, "src/app.tsx", withId("title"));
    const set = { kind: "jsx.property.set", target, name: "class", valueExpression: '"x"' };
    const text = {
      kind: "jsx.content.set",
      target,
      content: { kind: "text", text: "Welcome home!" },
    };
    const drop = { kind: "jsx.property.remove", target, name: "hidden" };
    expect(ownSourceTargetNfEditV1({ operations: [set, text, drop], scope: "all" })).toEqual({
      ok: true,
      edit: { operations: [set, text, drop], scope: "all" },
    });
    expect(ownSourceTargetNfEditV1({ operations: [set] })).toEqual({
      ok: true,
      edit: { operations: [set] },
    });
    // An absent scope written out is the same edit.
    expect(ownSourceTargetNfEditV1({ operations: [set], scope: undefined })).toEqual({
      ok: true,
      edit: { operations: [set] },
    });
    const layout = find(files, "src/app.tsx", withId("layout"));
    const save = find(files, "src/app.tsx", withId("save"));
    const sole = [
      { kind: "jsx.remove", target },
      { kind: "jsx.move", target, parent: layout, placement: { kind: "first" } },
      { kind: "jsx.move", target, parent: layout, placement: { kind: "after", sibling: save } },
      { kind: "expression.replace", target, source: "5" },
    ];
    for (const operation of sole)
      expect(ownSourceTargetNfEditV1({ operations: [operation] })).toEqual({
        ok: true,
        edit: { operations: [operation] },
      });
    const refused = (value: unknown) => {
      const owned = ownSourceTargetNfEditV1(value);
      return owned.ok
        ? undefined
        : [owned.diagnostic.code, owned.diagnostic.repair.id, owned.diagnostic.repair.params];
    };
    for (const kind of [
      "jsx.replace",
      "jsx.insert",
      "declaration.remove",
      "module.create",
      "jsdoc.tag.set",
      "jsdoc.tag.remove",
      "area.record.set",
    ]) {
      expect(refused({ operations: [set, { kind, target }] })).toEqual([
        "KST_SOURCE_REQUEST_INVALID",
        "fix-source-request",
        {
          component: "nf-edit",
          reason: "unsupported-operation",
          field: "nfEdit.operations[1].kind",
          index: 1,
        },
      ]);
    }
    // A structural or value operation is its edit's only operation.
    for (const operation of sole) {
      for (const operations of [
        [set, operation],
        [operation, set],
        [operation, operation],
      ]) {
        expect(refused({ operations })).toEqual([
          "KST_SOURCE_REQUEST_INVALID",
          "fix-source-request",
          { component: "nf-edit", reason: "request-shape", field: "nfEdit.operations" },
        ]);
      }
    }
    // Refused as such before targets are compared: a remove of one element beside a text of another.
    const mixed = ownSourceTargetNfEditV1({
      operations: [sole[0], { ...text, target: layout }],
    });
    expect(mixed).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_SOURCE_REQUEST_INVALID",
        message: expect.stringContaining("operation 0 is jsx.remove among 2"),
        repair: {
          params: { component: "nf-edit", reason: "request-shape", field: "nfEdit.operations" },
        },
      },
    });
    for (const value of [
      undefined,
      {},
      { operations: [] },
      { operations: [set], scope: "one" },
      { operations: [set], extra: true },
    ]) {
      expect(refused(value)).toEqual([
        "KST_SOURCE_REQUEST_INVALID",
        "fix-source-request",
        { component: "nf-edit", reason: "request-shape", field: "nfEdit" },
      ]);
    }
    for (const operation of [
      { ...set, target: { kind: "alias", name: "a" } },
      { ...set, target: { kind: "node", path: target.path, id: target.id } },
      { ...set, target: "b3:handle" },
      { ...set, valueExpression: { kind: "nf", nodes: [] } },
      { ...set, as: "a" },
      { ...text, content: { kind: "expression", source: "x" } },
      { kind: "jsx.property.remove", target },
      { ...drop, valueExpression: '"x"' },
      { kind: "expression.replace", target, source: { kind: "nf", nodes: [] } },
      {
        kind: "jsx.move",
        target,
        parent: { kind: "component", path: "src/app.tsx", name: "Home" },
        placement: { kind: "first" },
      },
      { kind: "jsx.move", target, parent: layout, placement: { kind: "before" } },
      { kind: "jsx.move", target, parent: layout, placement: { kind: "first", sibling: save } },
      {
        kind: "jsx.move",
        target,
        parent: layout,
        placement: { kind: "after", sibling: { kind: "alias", name: "a" } },
      },
      { kind: "jsx.move", target, parent: layout },
    ]) {
      expect(refused({ operations: [operation] })?.[2], JSON.stringify(operation)).toMatchObject({
        component: "nf-edit",
        reason: "request-shape",
        index: 0,
      });
    }
    // One edit changes one element: an earlier operation may change where another element renders.
    const other = find(files, "src/app.tsx", withId("layout"));
    for (const second of [
      other,
      { ...target, occurrence: other.occurrence },
      { ...target, id: other.id },
      { ...target, path: "src/parts.tsx" },
    ]) {
      expect(refused({ operations: [set, { ...text, target: second }] })).toEqual([
        "KST_SOURCE_REQUEST_INVALID",
        "fix-source-request",
        {
          component: "nf-edit",
          reason: "request-shape",
          field: "nfEdit.operations[1].target",
          index: 1,
        },
      ]);
    }
  });

  it("passes an element proven to render once outside every template instance", () => {
    expect(guard(setClass("title"))).toBeUndefined();
    expect(guard(setClass("layout"))).toBeUndefined();
  });

  it("refuses an element inside a template instance, also with scope all (KST_EDIT_INSIDE_TEMPLATE_INSTANCE)", () => {
    const title = find(files, "src/app.tsx", withId("title"));
    const owned = [
      { instance: "i:home", path: "src/app.tsx", name: "Home", index: title.occurrence[0]! },
    ];
    for (const scope of [undefined, "all" as const]) {
      expect(
        guard(setClass("title"), { owned, ...(scope === undefined ? {} : { scope }) }),
      ).toEqual({
        code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
        fault: "user",
        // An unmarked declaration lists no slots: the short text names the source edit.
        message:
          "The edit names code inside template instance i:home (Home in src/app.tsx); element operations and refactors are refused in instance code. " +
          "Make the change as a source edit of src/app.tsx. It saves, and a later update of i:home keeps it; an update that changes the same code refuses and names it. " +
          "Detach the instance only to end its catalog updates for good.",
        repair: {
          id: "edit-template-instance",
          params: { instance: "i:home", path: "src/app.tsx", name: "Home", reason: "inside" },
        },
      });
    }
    expect(guard(setClass("layout"), { owned })).toBeUndefined();
  });

  it("an inside refusal of a marked instance lists its template's slots, a property set's slot first, with the update that sets them (KST_EDIT_INSIDE_TEMPLATE_INSTANCE)", async () => {
    const digest = (prefix: string, text: string) =>
      hashCanonicalId(prefix, new TextEncoder().encode(text));
    const VERSION = digest("v:", "fixture");
    const PATH = "src/routes/index.tsx";
    const ID = "i:k210bb3819c";
    /** The page with its list member's recorded `listFills`, and its guard's check. */
    const build = async (listFills: object) => {
      const marked = await normalize({
        [PATH]: `${instanceMarker({
          id: ID,
          item: "library:CollectionPage",
          version: VERSION,
          seal: digest("b3:", "hand"),
          fills: {
            list: {
              kind: "child-template",
              key: "c:fafc4k",
              item: "library:RecordList",
              version: VERSION,
              fills: listFills as never,
            },
          },
        })}
export default function TodosCollectionPage() { return <main id="page"><TodosCollectionPageList /></main>; }
/** @template-instance-member ${ID} c:fafc4k 0 */
function TodosCollectionPageList() { return <section id="list"><table id="table" data-columns="a" /></section>; }
`,
      });
      const owned = [
        ["TodosCollectionPage", "page"],
        ["TodosCollectionPageList", "list"],
      ].map(([name, id]) => ({
        instance: ID,
        path: PATH,
        name: name!,
        index: find(marked, PATH, withId(id!)).occurrence[0]!,
      }));
      return {
        marked,
        table: find(marked, PATH, withId("table")),
        check: (operation: object) =>
          sourceNfEditGuardV1({
            files: marked,
            edit: { operations: [operation as never] },
            owned,
            renderScope: sourceRenderScopesV1({
              catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
              files: marked,
            }),
          }),
      };
    };
    const { marked, table, check } = await build({});
    // One update per template: the list's, then the enclosing CollectionPage's.
    const LIST_OPERATION = `{"kind":"instance.update","id":"${ID}","changes":{"fills":{"list":{"kind":"child-template","key":"c:fafc4k","template":{"library":"RecordList"},"fills":{"<slot>":{"kind":"literal","value":<value>}}}}}}`;
    const PAGE_OPERATION = `{"kind":"instance.update","id":"${ID}","changes":{"fills":{"<slot>":{"kind":"literal","value":<value>}}}}`;
    const PAGE_LINES = [
      "- width: The page's maximum width: narrow (max-w-3xl, one column such as a todo list), normal (max-w-screen-2xl, 96rem, the default), wide (max-w-[120rem]) or full (no maximum).",
      "- headingSize: The heading's text size: normal (text-2xl, the default), large (text-4xl) or display (text-5xl, a hero heading).",
      "- title: The page's heading and document title, such as Customers.",
      "- eyebrow: A short line of small uppercase text above the heading, such as One thing at a time; write it in normal case.",
      "- description: A line of text under the page's heading, such as what the records are for.",
      "- footer: A line of small text centred under the list, such as Your list is saved automatically.",
    ];
    // The list member also lists the slots of the CollectionPage it sits in.
    const PAGE = [
      "TodosCollectionPageList sits in a CollectionPage. These CollectionPage slots build changes with no code edit:",
      ...PAGE_LINES,
    ];
    const REPLACED =
      "\"<slot>\" replaced by the slot's name and <value> by its value as JSON. A value replaces the slot's whole value, so a list names every entry to keep.";
    /** Each template's value step: `send` says how the list's operation, the first, is sent. */
    const values = (send: string) => [
      `To set columns, aggregateColumns, filterFields or filterPresets (RecordList), send ${send}, ${REPLACED}`,
      LIST_OPERATION,
      `To set width, headingSize, title, eyebrow, description or footer (CollectionPage), send this operation instead, ${REPLACED}`,
      PAGE_OPERATION,
    ];
    const LINES = [
      "- columns: Table columns, or card lines, with stored field keys and displayed headers.",
      '- aggregateColumns: Columns after columns, each computed from the records that link to each row: a count or total, a field of the latest or earliest linked record (such as the due date of each customer\'s newest invoice), or with aggregate "remaining" a number field of the row (totalField) less their count, such as spots left of a capacity.',
      "- filterFields: Filter inputs at the start of the list's toolbar: stored enum, boolean, date, number and relationship fields as { name, label, kind }, a relationship by its stored key such as projectId.",
      '- filterPresets: Named one-click filters, toggle pills after the filter inputs, such as [{ label: "Overdue only", conditions: [{ dueDate: { days: { to: -1 } } }, { status: { in: ["todo", "doing"] } }] }].',
      '- rowButtons: Child templates shown as buttons on each row, in order, before the row\'s "⋯" menu, for example SetFieldAction as Mark done or SetCurrentDateAction as Contacted today.',
      '- rowActions: Child templates that act on each row, shown in order as the items of the row\'s "⋯" menu, for example EditRecordAction or RemoveRecordAction; a destructive one sits last.',
      "- toolbarActions: Child templates at the end of the list's toolbar row, in order.",
    ];
    /** The append that adds a child to `slot` of the list, bare `"<slot>"` by default. */
    const append = (slot = "<slot>") =>
      `{"kind":"instance.update","id":"${ID}","changes":{"append":{"template":{"library":"RecordList"},"slot":"${slot}","children":[{"template":{"library":"<Template>"},"fills":<fills>}]}}}`;
    const REPLACE =
      "\"<Template>\" with the child template that does what the user asked, such as one a slot's line above names, and <fills> with that template's fills as template_read lists them.";
    const APPEND = [
      `To add a child to rowButtons, rowActions or toolbarActions, which hold child templates, send this operation instead: it adds the child after the slot's current children and keeps them. Replace "<slot>" with that slot's name, ${REPLACE}`,
      append(),
    ];
    const tail = (property: string) => [
      `1. Find the slot above that builds what the user asked for${property}. The update in step 2 keeps the earlier hand edits in ${ID}; if one changed the code that slot builds, the update refuses and names it. If no slot builds it, make the change as a source edit of ${PATH} instead of steps 2 and 3. It saves, and a later update of ${ID} keeps it; an update that changes the same code refuses and names it. Detach the instance only to end its catalog updates for good.`,
      ...values("application_write with this operation instead of the refused edit").map(
        (line, index) => (index === 0 ? `2. ${line}` : line),
      ),
      ...APPEND,
      CHECK,
    ];
    const CHECK =
      '3. Check: the result\'s status is "saved". Then call app_observe on the page: the change shows and your other changes remain.';
    const FIRST = `The edit names code inside template instance ${ID} (TodosCollectionPageList in ${PATH}); element operations and refactors are refused in instance code.`;
    const params = {
      instance: ID,
      path: PATH,
      name: "TodosCollectionPageList",
      reason: "inside",
      slot: "list",
      key: "c:fafc4k",
      slots: [
        "columns",
        "aggregateColumns",
        "filterFields",
        "filterPresets",
        "rowButtons",
        "rowActions",
        "toolbarActions",
        "width",
        "headingSize",
        "title",
        "eyebrow",
        "description",
        "footer",
      ],
    };
    // The root's CollectionPage lists its heading slots, which a hand-edited heading wanted (the
    // sol customers-orders trials, 2026-11-26): one template, so one step with the one operation
    // that sets a root slot.
    expect(
      check({
        kind: "jsx.property.set",
        target: find(marked, PATH, withId("page")),
        name: "class",
        valueExpression: '"x"',
      }),
    ).toMatchObject({
      message: [
        `The edit names code inside template instance ${ID} (TodosCollectionPage in ${PATH}); element operations and refactors are refused in instance code.`,
        "TodosCollectionPage is a CollectionPage. These CollectionPage slots build changes with no code edit:",
        ...PAGE_LINES,
        tail("")[0],
        "2. Send application_write with this operation instead of the refused edit. Replace \"<slot>\" with that slot's name and <value> with its value as JSON, shaped like its example. A value replaces the slot's whole current value, so a list names every entry to keep. To set several slots, add one entry per slot.",
        PAGE_OPERATION,
        CHECK,
      ].join("\n"),
      repair: {
        params: {
          instance: ID,
          name: "TodosCollectionPage",
          reason: "inside",
          slots: ["width", "headingSize", "title", "eyebrow", "description", "footer"],
        },
      },
    });
    // before.todo.2: a set of `columns`, a slot of the list in the page, names it first with the
    // value sent; two templates list value slots, so each gets its sentence and its own update.
    const set = check({
      kind: "jsx.property.set",
      target: table,
      name: "columns",
      valueExpression: "[]",
    });
    expect(set).toEqual({
      code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
      fault: "user",
      message: [
        FIRST,
        "TodosCollectionPageList is a RecordList, and columns is one of its slots. These RecordList slots build changes with no code edit:",
        ...LINES,
        ...PAGE,
        ...tail("; for this edit it is columns, with the value you sent as JSON"),
      ].join("\n"),
      repair: { id: "edit-template-instance", params },
    });
    // Trial ask-first.2 (run 20261127T155004997Z-0651b6, frame 1591): a set of rowActions, a child
    // list, prints the append that adds a child to it first, then the value update.
    expect(
      check({
        kind: "jsx.property.set",
        target: table,
        name: "rowActions",
        valueExpression:
          '(rowId: string) => <><Button variant="secondary" onClick={() => undefined}>{"Watered today"}</Button></>',
      })!.message,
    ).toBe(
      [
        FIRST,
        "TodosCollectionPageList is a RecordList, and rowActions is one of its slots. These RecordList slots build changes with no code edit:",
        LINES[5],
        ...LINES.slice(0, 5),
        LINES[6],
        ...PAGE,
        tail("; for this edit it is rowActions")[0],
        `2. Send application_write with this operation instead of the refused edit. It adds a child to rowActions after the slot's current children and keeps them. Replace ${REPLACE}`,
        append("rowActions"),
        ...values("this operation instead"),
        `To add a child to rowButtons or toolbarActions, which hold child templates, send this operation instead: it adds the child after the slot's current children and keeps them. Replace "<slot>" with that slot's name, ${REPLACE}`,
        append(),
        CHECK,
      ].join("\n"),
    );
    // A remove names the slot without a value; a property that is no slot names none.
    expect(
      check({ kind: "jsx.property.remove", target: table, name: "filterPresets" })!.message,
    ).toBe(
      [
        FIRST,
        "TodosCollectionPageList is a RecordList, and filterPresets is one of its slots. These RecordList slots build changes with no code edit:",
        LINES[3],
        ...LINES.slice(0, 3),
        ...LINES.slice(4),
        ...PAGE,
        ...tail("; for this edit it is filterPresets").map((line) =>
          line.replace(
            "columns, aggregateColumns, filterFields or filterPresets",
            "filterPresets, columns, aggregateColumns or filterFields",
          ),
        ),
      ].join("\n"),
    );
    // A remove of a child-list slot adds nothing, so its append does not lead.
    expect(check({ kind: "jsx.property.remove", target: table, name: "rowActions" })!.message).toBe(
      [
        FIRST,
        "TodosCollectionPageList is a RecordList, and rowActions is one of its slots. These RecordList slots build changes with no code edit:",
        LINES[5],
        ...LINES.slice(0, 5),
        LINES[6],
        ...PAGE,
        ...tail("; for this edit it is rowActions").map((line) =>
          line.replace(
            "rowButtons, rowActions or toolbarActions",
            "rowActions, rowButtons or toolbarActions",
          ),
        ),
      ].join("\n"),
    );
    const other = check({
      kind: "jsx.property.set",
      target: table,
      name: "id",
      valueExpression: '"t"',
    })!;
    expect(other.message).toBe(
      [
        FIRST,
        "TodosCollectionPageList is a RecordList. These RecordList slots build changes with no code edit:",
        ...LINES,
        ...PAGE,
        ...tail(""),
      ].join("\n"),
    );
    expect(other.repair!.params).toEqual(params);
    // A cards list names and lists `columns` and `aggregateColumns` as a table does: they are its
    // cards' lines.
    const cards = await build({ presentation: { kind: "literal", value: "cards" } });
    expect(
      cards.check({
        kind: "jsx.property.set",
        target: cards.table,
        name: "columns",
        valueExpression: "[]",
      }),
    ).toEqual(set);
  });

  // Trial default.recipe-box.1 (run 20261127T202104610Z-6cf4c5, frame 2013): an edit of a
  // RecordPage's RelatedRecordList section listed only that list's slots, so the asked "Recipe
  // count", which the enclosing RecordDetail's aggregateFields builds, went into the list title.
  it("an inside refusal of a member also lists its enclosing template's slots, one update per template (KST_EDIT_INSIDE_TEMPLATE_INSTANCE)", async () => {
    const digest = (prefix: string, text: string) =>
      hashCanonicalId(prefix, new TextEncoder().encode(text));
    const VERSION = digest("v:", "fixture");
    const PATH = "src/routes/ingredients/[id].tsx";
    const ID = "i:k97b159ffa9";
    const marked = await normalize({
      [PATH]: `${instanceMarker({
        id: ID,
        item: "library:RecordPage",
        version: VERSION,
        seal: digest("b3:", "hand"),
        fills: {
          detail: {
            kind: "child-template",
            key: "c:wkgdii",
            item: "library:RecordDetail",
            version: VERSION,
            fills: {
              sections: {
                kind: "child-list",
                items: [
                  {
                    key: "c:bz2qgp",
                    item: "library:RelatedRecordList",
                    version: VERSION,
                    fills: {},
                  },
                ],
              },
            } as never,
          },
        },
      })}
export default function IngredientsRecordPage() { return <main id="page"><IngredientsRecordPageDetailSections /></main>; }
/** @template-instance-member ${ID} c:bz2qgp 0 */
function IngredientsRecordPageDetailSections() { return <section id="list"><h2 id="heading">Recipes</h2></section>; }
`,
    });
    const owned = [
      ["IngredientsRecordPage", "page"],
      ["IngredientsRecordPageDetailSections", "list"],
    ].map(([name, id]) => ({
      instance: ID,
      path: PATH,
      name: name!,
      index: find(marked, PATH, withId(id!)).occurrence[0]!,
    }));
    const refusal = sourceNfEditGuardV1({
      files: marked,
      edit: {
        operations: [
          {
            kind: "jsx.content.set",
            target: find(marked, PATH, withId("heading")),
            content: { kind: "text", text: "Recipe count" },
          } as never,
        ],
      },
      owned,
      renderScope: sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files: marked,
      }),
    })!;
    const lines = refusal.message.split("\n");
    expect(lines.slice(1, 7)).toEqual([
      "IngredientsRecordPageDetailSections is a RelatedRecordList. These RelatedRecordList slots build changes with no code edit:",
      "- title: The heading over the list, followed by the row count.",
      "- createLabel: New's button text, such as Add order, also its dialog title.",
      "IngredientsRecordPageDetailSections sits in a RecordDetail. These RecordDetail slots build changes with no code edit:",
      expect.stringMatching(
        /^- aggregateFields: Fields after fields, each computed from the records/u,
      ),
      expect.stringMatching(/^1\. Find the slot above that builds what the user asked for\./u),
    ]);
    expect(lines.slice(7)).toEqual([
      "2. To set title or createLabel (RelatedRecordList), send application_write with this operation instead of the refused edit, \"<slot>\" replaced by the slot's name and <value> by its value as JSON. A value replaces the slot's whole value, so a list names every entry to keep.",
      `{"kind":"instance.update","id":"${ID}","changes":{"fills":{"detail":{"kind":"child-template","key":"c:wkgdii","template":{"library":"RecordDetail"},"fills":{"sections":{"kind":"child-list","items":[{"key":"c:bz2qgp","template":{"library":"RelatedRecordList"},"fills":{"<slot>":{"kind":"literal","value":<value>}}}]}}}}}}`,
      // RecordDetail's lone value slot is printed in place of "<slot>".
      "To set aggregateFields (RecordDetail), send this operation instead, <value> replaced by the slot's value as JSON. The value replaces the slot's whole value, so a list names every entry to keep.",
      `{"kind":"instance.update","id":"${ID}","changes":{"fills":{"detail":{"kind":"child-template","key":"c:wkgdii","template":{"library":"RecordDetail"},"fills":{"aggregateFields":{"kind":"literal","value":<value>}}}}}}`,
      '3. Check: the result\'s status is "saved". Then call app_observe on the page: the change shows and your other changes remain.',
    ]);
    expect(refusal.repair!.params).toEqual({
      instance: ID,
      path: PATH,
      name: "IngredientsRecordPageDetailSections",
      reason: "inside",
      slot: "sections",
      key: "c:bz2qgp",
      slots: ["title", "createLabel", "aggregateFields"],
    });
  });

  it("an inside refusal of a member with no slots of its own lists only its enclosing template's (KST_EDIT_INSIDE_TEMPLATE_INSTANCE)", async () => {
    const digest = (prefix: string, text: string) =>
      hashCanonicalId(prefix, new TextEncoder().encode(text));
    const VERSION = digest("v:", "fixture");
    const PATH = "src/routes/index.tsx";
    const ID = "i:kedit";
    const marked = await normalize({
      [PATH]: `${instanceMarker({
        id: ID,
        item: "library:CollectionPage",
        version: VERSION,
        seal: digest("b3:", "hand"),
        fills: {
          list: {
            kind: "child-template",
            key: "c:list",
            item: "library:RecordList",
            version: VERSION,
            fills: {
              rowActions: {
                kind: "child-list",
                items: [
                  { key: "c:edit", item: "library:EditRecordAction", version: VERSION, fills: {} },
                ],
              },
            } as never,
          },
        },
      })}
export default function TodosPage() { return <main id="page"><TodosPageEdit /></main>; }
/** @template-instance-member ${ID} c:edit 0 */
function TodosPageEdit() { return <button id="edit">Edit</button>; }
`,
    });
    const owned = [
      ["TodosPage", "page"],
      ["TodosPageEdit", "edit"],
    ].map(([name, id]) => ({
      instance: ID,
      path: PATH,
      name: name!,
      index: find(marked, PATH, withId(id!)).occurrence[0]!,
    }));
    const refusal = sourceNfEditGuardV1({
      files: marked,
      edit: {
        operations: [
          {
            kind: "jsx.property.set",
            target: find(marked, PATH, withId("edit")),
            name: "class",
            valueExpression: '"x"',
          } as never,
        ],
      },
      owned,
      renderScope: sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files: marked,
      }),
    })!;
    const lines = refusal.message.split("\n");
    expect(lines[1]).toBe(
      "TodosPageEdit sits in a RecordList. These RecordList slots build changes with no code edit:",
    );
    // One template lists slots: its one step and operation, the value slots named beside child lists.
    expect(lines.slice(lines.findIndex((line) => line.startsWith("2. ")))).toEqual([
      '2. Send application_write with this operation instead of the refused edit. Replace "<slot>" with the name of columns, aggregateColumns, filterFields or filterPresets and <value> with its value as JSON, shaped like its example. A value replaces the slot\'s whole current value, so a list names every entry to keep. To set several slots, add one entry per slot.',
      `{"kind":"instance.update","id":"${ID}","changes":{"fills":{"list":{"kind":"child-template","key":"c:list","template":{"library":"RecordList"},"fills":{"<slot>":{"kind":"literal","value":<value>}}}}}}`,
      "To add a child to rowButtons, rowActions or toolbarActions, which hold child templates, send this operation instead: it adds the child after the slot's current children and keeps them. Replace \"<slot>\" with that slot's name, \"<Template>\" with the child template that does what the user asked, such as one a slot's line above names, and <fills> with that template's fills as template_read lists them.",
      `{"kind":"instance.update","id":"${ID}","changes":{"append":{"template":{"library":"RecordList"},"slot":"<slot>","children":[{"template":{"library":"<Template>"},"fills":<fills>}]}}}`,
      '3. Check: the result\'s status is "saved". Then call app_observe on the page: the change shows and your other changes remain.',
    ]);
    expect(refusal.message).not.toContain("is a EditRecordAction");
    expect(refusal.repair!.params).toMatchObject({
      name: "TodosPageEdit",
      reason: "inside",
      slot: "rowActions",
      key: "c:edit",
      slots: expect.arrayContaining(["columns", "rowActions"]),
    });
  });

  it("an inside refusal of a plain list's refused child-list set leads with that slot's append, then its one value update (KST_EDIT_INSIDE_TEMPLATE_INSTANCE)", async () => {
    const digest = (prefix: string, text: string) =>
      hashCanonicalId(prefix, new TextEncoder().encode(text));
    const PATH = "src/Todos.tsx";
    const ID = "i:kplain";
    const marked = await normalize({
      [PATH]: `${instanceMarker({
        id: ID,
        item: "library:RecordList",
        version: digest("v:", "fixture"),
        seal: digest("b3:", "hand"),
        fills: {},
      })}
export function TodosList() { return <table id="table" />; }
`,
    });
    const table = find(marked, PATH, withId("table"));
    const refusal = sourceNfEditGuardV1({
      files: marked,
      edit: {
        operations: [
          {
            kind: "jsx.property.set",
            target: table,
            name: "rowActions",
            valueExpression: "() => null",
          } as never,
        ],
      },
      owned: [{ instance: ID, path: PATH, name: "TodosList", index: table.occurrence[0]! }],
      renderScope: sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files: marked,
      }),
    })!;
    const lines = refusal.message.split("\n");
    const append = (slot: string) =>
      `{"kind":"instance.update","id":"${ID}","changes":{"append":{"template":{"library":"RecordList"},"slot":"${slot}","children":[{"template":{"library":"<Template>"},"fills":<fills>}]}}}`;
    const REPLACE =
      "\"<Template>\" with the child template that does what the user asked, such as one a slot's line above names, and <fills> with that template's fills as template_read lists them.";
    expect(lines.slice(lines.findIndex((line) => line.startsWith("2. ")))).toEqual([
      `2. Send application_write with this operation instead of the refused edit. It adds a child to rowActions after the slot's current children and keeps them. Replace ${REPLACE}`,
      append("rowActions"),
      'To set another slot, send this operation instead. Replace "<slot>" with the name of columns, aggregateColumns, filterFields or filterPresets and <value> with its value as JSON, shaped like its example. A value replaces the slot\'s whole current value, so a list names every entry to keep. To set several slots, add one entry per slot.',
      `{"kind":"instance.update","id":"${ID}","changes":{"fills":{"<slot>":{"kind":"literal","value":<value>}}}}`,
      `To add a child to rowButtons or toolbarActions, which hold child templates, send this operation instead: it adds the child after the slot's current children and keeps them. Replace "<slot>" with that slot's name, ${REPLACE}`,
      append("<slot>"),
      '3. Check: the result\'s status is "saved". Then call app_observe on the page: the change shows and your other changes remain.',
    ]);
  });

  it("refuses the reference to a declaration a template instance owns, also with scope all (KST_EDIT_INSIDE_TEMPLATE_INSTANCE)", () => {
    const reference = {
      kind: "jsx.property.set" as const,
      target: find(files, "src/app.tsx", withTag("Nested")),
      name: "class",
      valueExpression: '"x"',
    };
    const owned = [
      {
        instance: "i:nested",
        path: "src/parts.tsx",
        name: "Nested",
        index: find(files, "src/parts.tsx", withId("nested")).occurrence[0]!,
      },
    ];
    expect(guard(reference)).toBeUndefined();
    for (const scope of [undefined, "all" as const]) {
      expect(guard(reference, { owned, ...(scope === undefined ? {} : { scope }) })).toEqual({
        code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
        fault: "user",
        message: expect.stringContaining("reference to template instance i:nested"),
        repair: {
          id: "edit-template-instance",
          params: {
            instance: "i:nested",
            path: "src/parts.tsx",
            name: "Nested",
            reason: "reference",
          },
        },
      });
    }
    // A reference to a declaration no instance owns, beside an owned one, is an ordinary element.
    expect(
      guard({ ...reference, target: find(files, "src/app.tsx", withTag("Passed")) }, { owned }),
    ).toBeUndefined();
  });

  it("refuses an element not proven to render once unless the edit says scope all (KST_EDIT_SCOPE_AMBIGUOUS)", () => {
    expect(guard(setClass("for"))).toEqual({
      code: "KST_EDIT_SCOPE_AMBIGUOUS",
      fault: "user",
      message: expect.stringContaining("repeated: loop"),
      repair: {
        id: "confirm-element-edit-scope",
        params: { path: "src/app.tsx", scope: "repeated", reason: "loop" },
      },
    });
    expect(guard(setClass("cell"))).toMatchObject({
      code: "KST_EDIT_SCOPE_AMBIGUOUS",
      repair: { params: { path: "src/app.tsx", scope: "unknown", reason: "callback" } },
    });
    expect(guard(setClass("twice", "src/parts.tsx"))).toMatchObject({
      code: "KST_EDIT_SCOPE_AMBIGUOUS",
      repair: { params: { scope: "repeated", reason: "uses" } },
    });
    for (const operation of [setClass("for"), setClass("cell"), setClass("twice", "src/parts.tsx")])
      expect(guard(operation, { scope: "all" })).toBeUndefined();
  });

  it("refuses a move that touches a template instance at its target, destination or sibling (KST_EDIT_INSIDE_TEMPLATE_INSTANCE)", () => {
    const title = find(files, "src/app.tsx", withId("title"));
    const move = (parent: ReturnType<typeof find>, sibling?: ReturnType<typeof find>) => ({
      operations: [
        {
          kind: "jsx.move" as const,
          target: title,
          parent,
          placement:
            sibling === undefined
              ? { kind: "first" as const }
              : { kind: "after" as const, sibling },
        },
      ],
    });
    const check = (
      edit: ReturnType<typeof move>,
      owned: Parameters<typeof sourceNfEditGuardV1>[0]["owned"] = [],
    ) =>
      sourceNfEditGuardV1({
        files,
        edit,
        owned,
        renderScope: sourceRenderScopesV1({
          catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
          files,
        }),
      });
    const nested = find(files, "src/parts.tsx", withId("nested"));
    const inner = find(files, "src/parts.tsx", withTag("Inner"));
    const layout = find(files, "src/app.tsx", withId("layout"));
    expect(check(move(layout))).toBeUndefined();
    const owner = [
      { instance: "i:nested", path: "src/parts.tsx", name: "Nested", index: nested.occurrence[0]! },
    ];
    // Into, or beside an element of, code an instance owns.
    for (const edit of [move(nested), move(layout, inner)]) {
      expect(check(edit, owner)).toMatchObject({
        code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
        repair: { params: { instance: "i:nested", path: "src/parts.tsx", name: "Nested" } },
      });
    }
    // Into the reference to an instance's root, whose content an update rewrites; beside it is a position only.
    const reference = find(files, "src/app.tsx", withTag("Nested"));
    expect(check(move(reference), owner)).toMatchObject({
      code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
      message: expect.stringContaining("reference to template instance i:nested"),
    });
    expect(
      check(move(find(files, "src/app.tsx", withId("home")), reference), owner),
    ).toBeUndefined();
  });

  it("refuses an edit inside a mount reference, and one that takes away code holding one (KST_EDIT_INSIDE_TEMPLATE_INSTANCE)", async () => {
    const mounts = await normalize({
      "src/app.tsx":
        `import { Owned } from "./owned";
export default function App() {
  return <main id="main"><section id="box"><Owned n={3} slot={<em id="slot">s</em>}><u id="child">c</u></Owned></section>` +
        `<p id="free" data-x={<Owned n={1} />}>x</p><p id="plain">y</p><div id="shown">{rows ? <Owned n={2} /> : null}</div></main>;
}
const rows = true;
`,
      "src/owned.tsx":
        'export function Owned(props: { n: number; slot?: unknown; children?: unknown }) { return <i id="owned">{props.n}</i>; }\n',
    });
    const owned = [
      {
        instance: "i:owned",
        path: "src/owned.tsx",
        name: "Owned",
        index: find(mounts, "src/owned.tsx", withId("owned")).occurrence[0]!,
      },
    ];
    const at = (id: string) => find(mounts, "src/app.tsx", withId(id));
    const check = (operation: unknown, scope: "all" | undefined = "all") =>
      sourceNfEditGuardV1({
        files: mounts,
        edit: { operations: [operation as never], ...(scope === undefined ? {} : { scope }) },
        owned,
      });
    const refused = (message: string) => ({
      code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
      message: expect.stringContaining(message),
      repair: {
        id: "edit-template-instance",
        params: {
          instance: "i:owned",
          path: "src/owned.tsx",
          name: "Owned",
          reason: message.includes("holds") ? "holds" : "reference",
        },
      },
    });
    const move = (
      target: ReturnType<typeof find>,
      parent: ReturnType<typeof find>,
      sibling?: ReturnType<typeof find>,
    ) => ({
      kind: "jsx.move",
      target,
      parent,
      placement: sibling === undefined ? { kind: "last" } : { kind: "after", sibling },
    });
    const reference = find(mounts, "src/app.tsx", withTag("Owned"));
    /** The first node of src/app.tsx that `matches`, as a node handle. */
    const node = (matches: (node: NormNode) => boolean) => {
      const root = mounts.find((file) => file.path === "src/app.tsx")!.nf;
      const walk = (here: NormNode, at: readonly number[]): readonly number[] | undefined => {
        if (matches(here)) return at;
        for (const [index, child] of here.children.entries()) {
          const found = walk(child, [...at, index]);
          if (found !== undefined) return found;
        }
        return undefined;
      };
      const occurrence = walk(root, [])!;
      return {
        kind: "node" as const,
        path: "src/app.tsx",
        id: nodeAtPath(root, occurrence)!.id,
        occurrence,
      };
    };
    // The value of its attribute (the literal 3), and a move into its attribute's JSX or its children.
    const three = node((here) => here.kind === "NumLit" && Number(here.atoms[0]) === 3);
    expect(check({ kind: "expression.replace", target: three, source: "4" })).toMatchObject(
      refused("inside the reference to template instance i:owned"),
    );
    for (const parent of [at("slot"), at("child")])
      expect(check(move(at("plain"), parent))).toMatchObject(refused("inside the reference"));
    // Beside the reference is a position outside it; inside it is not.
    expect(check(move(at("plain"), at("box"), reference))).toBeUndefined();
    expect(check(move(at("plain"), reference, at("child")))).toMatchObject(
      refused("The element is the reference"),
    );
    // Removed, moved or replaced code that holds a reference: an element, an attribute value, the children.
    const conditional = node((here) => here.kind === "Cond");
    for (const operation of [
      { kind: "jsx.remove", target: at("box") },
      move(at("box"), at("main")),
      { kind: "expression.replace", target: conditional, source: "null" },
      { kind: "jsx.property.set", target: at("free"), name: "data-x", valueExpression: "1" },
      { kind: "jsx.property.remove", target: at("free"), name: "data-x" },
      { kind: "jsx.content.set", target: at("box"), content: { kind: "text", text: "t" } },
    ]) {
      expect(check(operation), JSON.stringify(operation)).toMatchObject(
        refused("holds the reference to template instance i:owned"),
      );
    }
    // Another attribute, or content without a reference, is the element's own.
    expect(
      check({
        kind: "jsx.property.set",
        target: at("free"),
        name: "class",
        valueExpression: '"c"',
      }),
    ).toBeUndefined();
    expect(
      check({ kind: "jsx.content.set", target: at("free"), content: { kind: "text", text: "t" } }),
    ).toBeUndefined();
    expect(check({ kind: "jsx.remove", target: at("free") }, "all")).toMatchObject(
      refused("holds the reference"),
    );
  });

  it("refuses a declaration a move carries to another module or exports when a template instance owns it (KST_EDIT_INSIDE_TEMPLATE_INSTANCE)", () => {
    const nested = find(files, "src/parts.tsx", withId("nested"));
    const inner = find(files, "src/parts.tsx", withId("inner"));
    const owned = [
      { instance: "i:inner", path: "src/parts.tsx", name: "Inner", index: inner.occurrence[0]! },
    ];
    const result = (change: "moved" | "exported") => [
      {
        index: 0,
        status: "changed" as const,
        declarations: [{ name: "Inner", change, from: "src/parts.tsx", to: "src/app.tsx" }],
      },
    ];
    expect(sourceMovedDeclarationGuardV1({ files, owned, results: result("moved") })).toEqual({
      code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
      fault: "user",
      message: expect.stringContaining(
        "reads Inner of template instance i:inner (Inner in src/parts.tsx), which the move would move to src/app.tsx",
      ),
      repair: {
        id: "edit-template-instance",
        params: { instance: "i:inner", path: "src/parts.tsx", name: "Inner", reason: "carried" },
      },
    });
    expect(
      sourceMovedDeclarationGuardV1({ files, owned, results: result("exported") }),
    ).toMatchObject({
      code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
      message: expect.stringContaining("would export"),
    });
    // A declaration no instance owns, and a batch that carried nothing.
    expect(
      sourceMovedDeclarationGuardV1({
        files,
        owned: [{ ...owned[0]!, index: nested.occurrence[0]! }],
        results: result("moved"),
      }),
    ).toBeUndefined();
    expect(
      sourceMovedDeclarationGuardV1({ files, owned, results: [{ index: 0, status: "changed" }] }),
    ).toBeUndefined();
    // A moved declaration that holds the reference to an owned declaration takes it along; an exported one stays where it is.
    const carried = (change: "moved" | "exported") => [
      {
        index: 0,
        status: "changed" as const,
        declarations: [{ name: "Nested", change, from: "src/parts.tsx", to: "src/app.tsx" }],
      },
    ];
    expect(
      sourceMovedDeclarationGuardV1({ files, owned, results: carried("moved") }),
    ).toMatchObject({
      code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
      message: expect.stringContaining("holds the reference to template instance i:inner"),
      repair: { params: { instance: "i:inner", reason: "holds" } },
    });
    expect(
      sourceMovedDeclarationGuardV1({ files, owned, results: carried("exported") }),
    ).toBeUndefined();
  });

  it("refuses a component a move exports, for a caller whose exported components are entries (KST_EDIT_OPERATION_REFUSED reserved-export)", () => {
    const result = (name: string, change: "moved" | "exported", from = "src/parts.tsx") => [
      {
        index: 0,
        status: "changed" as const,
        declarations: [{ name, change, from, to: "src/app.tsx" }],
      },
    ];
    expect(
      sourceExportedComponentRefusalV1({ files, results: result("Inner", "exported") }),
    ).toEqual({
      code: "KST_EDIT_OPERATION_REFUSED",
      fault: "user",
      message: expect.stringContaining("client:src/parts.tsx#Inner"),
      repair: {
        id: "fix-nf-operation",
        params: { reason: "reserved-export", path: "src/parts.tsx" },
      },
    });
    // A moved component stays unexported; an exported value is no component.
    expect(
      sourceExportedComponentRefusalV1({ files, results: result("Inner", "moved") }),
    ).toBeUndefined();
    expect(
      sourceExportedComponentRefusalV1({
        files,
        results: result("rows", "exported", "src/app.tsx"),
      }),
    ).toBeUndefined();
  });

  it("reads a move's source on the basis and its destination where the batch put it; one scope all covers both (KST_EDIT_SCOPE_AMBIGUOUS)", () => {
    const layout = find(files, "src/app.tsx", withId("layout"));
    const move = (target: ReturnType<typeof find>, scope?: "all") => ({
      operations: [
        { kind: "jsx.move" as const, target, parent: layout, placement: { kind: "last" as const } },
      ],
      ...(scope === undefined ? {} : { scope }),
    });
    const check = (
      edit: ReturnType<typeof move>,
      placed: Parameters<typeof sourceNfEditGuardV1>[0]["placed"] = [],
    ) =>
      sourceNfEditGuardV1({
        files,
        edit,
        owned: [],
        renderScope: sourceRenderScopesV1({
          catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
          files,
        }),
        placed,
      });
    expect(check(move(find(files, "src/app.tsx", withId("title"))))).toBeUndefined();
    expect(check(move(find(files, "src/app.tsx", withId("for"))))).toMatchObject({
      code: "KST_EDIT_SCOPE_AMBIGUOUS",
      message: expect.stringContaining("The element in src/app.tsx"),
      repair: { params: { path: "src/app.tsx", scope: "repeated", reason: "loop" } },
    });
    const destination = {
      role: "destination" as const,
      path: "src/parts.tsx",
      scope: { scope: "repeated" as const, reason: "uses" as const },
    };
    expect(check(move(find(files, "src/app.tsx", withId("title"))), [destination])).toMatchObject({
      code: "KST_EDIT_SCOPE_AMBIGUOUS",
      message: expect.stringContaining("The place the element moves to in src/parts.tsx"),
      repair: { params: { path: "src/parts.tsx", scope: "repeated", reason: "uses" } },
    });
    expect(
      check(move(find(files, "src/app.tsx", withId("for")), "all"), [destination]),
    ).toBeUndefined();
  });
});

describe("value edits and the declarations a remove leaves unread", () => {
  const VALUES = `import { createSignal } from "solid-js";
export const PAGE_SIZE = 20;
function Twice() { const LIMIT = 2; return <i id="twice">{LIMIT}</i>; }
function onReset() { return 0; }
const HINT = "h";
function hinted(text: typeof HINT) { return text; }
export default function App() {
  const [count, setCount] = createSignal(1);
  const [, setOther] = createSignal(3);
  function onSave() { setCount(count() + 1); }
  const label = "Save";
  const unused = 4;
  void setOther;
  return <main id="main"><button id="save" onClick={onSave}>{label}</button><p id="count">{count()}{PAGE_SIZE}</p><b id="reset" onClick={onReset}>r</b><s id="hint">{HINT}{hinted("a")}</s><Twice /><Twice /></main>;
}
`;
  let files: readonly NormFile[];
  beforeAll(async () => {
    files = await normalize({ "src/app.tsx": VALUES });
  });
  /** The first number literal of `value` in the module, as a node handle. */
  const literal = (value: number) => {
    const root = files[0]!.nf;
    const walk = (node: NormNode, at: readonly number[]): readonly number[] | undefined => {
      if (node.kind === "NumLit" && Number(node.atoms[0]) === value) return at;
      for (const [index, child] of node.children.entries()) {
        const found = walk(child, [...at, index]);
        if (found !== undefined) return found;
      }
      return undefined;
    };
    const occurrence = walk(root, [])!;
    return {
      kind: "node" as const,
      path: "src/app.tsx",
      id: nodeAtPath(root, occurrence)!.id,
      occurrence,
    };
  };
  const replace = (value: number, scope?: "all") => ({
    operations: [{ kind: "expression.replace" as const, target: literal(value), source: "5" }],
    ...(scope === undefined ? {} : { scope }),
  });
  const guard = (edit: ReturnType<typeof replace>) =>
    sourceNfEditGuardV1({
      files,
      edit,
      owned: [],
      renderScope: sourceRenderScopesV1({
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
        files,
        entry: { path: "src/app.tsx", name: "App" },
      }),
    });

  it("asks scope all for a module-level value and one in a component used more than once, at its declaration (KST_EDIT_SCOPE_AMBIGUOUS)", () => {
    expect(guard(replace(20))).toEqual({
      code: "KST_EDIT_SCOPE_AMBIGUOUS",
      fault: "user",
      message: expect.stringContaining("The value in src/app.tsx is declared at module level"),
      repair: {
        id: "confirm-element-edit-scope",
        params: { path: "src/app.tsx", scope: "module", reason: "module-level" },
      },
    });
    expect(guard(replace(2))).toMatchObject({
      code: "KST_EDIT_SCOPE_AMBIGUOUS",
      repair: { params: { scope: "repeated", reason: "uses" } },
    });
    for (const value of [20, 2]) expect(guard(replace(value, "all"))).toBeUndefined();
    // A signal's start value in the entry component, read at its declaration.
    expect(guard(replace(1))).toBeUndefined();
    // A value inside a module-level function that is not a component is not proven once.
    expect(guard(replace(0))).toMatchObject({
      code: "KST_EDIT_SCOPE_AMBIGUOUS",
      repair: { params: { scope: "unknown", reason: "not-in-component" } },
    });
    const owned = [
      { instance: "i:app", path: "src/app.tsx", name: "App", index: literal(1).occurrence[0]! },
    ];
    expect(sourceNfEditGuardV1({ files, edit: replace(1, "all"), owned })).toMatchObject({
      code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
      repair: { params: { instance: "i:app" } },
    });
  });

  it("names the declarations of the edited component and module that lose their last read, and none that still have one or had none", () => {
    const element = (id: string) => find(files, "src/app.tsx", withId(id));
    const unread = (
      operations: readonly Parameters<
        typeof sourceUnreferencedDeclarationsV1
      >[0]["operations"][number][],
    ) => {
      const outcome = applyNfOperationsV1({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        files,
        operations,
        catalogMembership: acceptedSourceAuthorImportableMembership().get("karst/catalog"),
      });
      if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
      return sourceUnreferencedDeclarationsV1({ before: files, after: outcome.files, operations });
    };
    // The button alone read onSave and label; count is still read, and setCount by onSave, which stays.
    expect(unread([{ kind: "jsx.remove", target: element("save") }])).toEqual([
      { path: "src/app.tsx", component: "App", names: ["onSave"] },
      { path: "src/app.tsx", component: "App", names: ["label"] },
    ]);
    // The paragraph's count read leaves count and setCount read by onSave; PAGE_SIZE is module level.
    expect(unread([{ kind: "jsx.remove", target: element("count") }])).toEqual([]);
    // An unexported module-level declaration of the edited module; an exported one (PAGE_SIZE above) may be read by any module.
    expect(
      unread([{ kind: "jsx.property.remove", target: element("reset"), name: "onClick" }]),
    ).toEqual([{ path: "src/app.tsx", names: ["onReset"] }]);
    // HINT is still read by the type query in hinted's parameter; hinted is read by nothing.
    expect(unread([{ kind: "jsx.remove", target: element("hint") }])).toEqual([
      { path: "src/app.tsx", names: ["hinted"] },
    ]);
    // A component read as a JSX tag keeps its other use.
    expect(
      unread([{ kind: "jsx.remove", target: find(files, "src/app.tsx", withTag("Twice")) }]),
    ).toEqual([]);
    expect(
      unread([{ kind: "jsx.property.remove", target: element("save"), name: "onClick" }]),
    ).toEqual([{ path: "src/app.tsx", component: "App", names: ["onSave"] }]);
  });
});

describe("collection edit input and guard", () => {
  const SCHEMA_PATH = "src/schema.ts";
  const SCHEMA = `import { collection } from "karst/db";
export const People = collection("people", { name: { type: "text" } });
collection("notes", { body: { type: "text" } });
export const Teams = collection("teams", { label: { type: "text" } });
`;
  let files: readonly NormFile[];
  beforeAll(async () => {
    files = await normalize({
      [SCHEMA_PATH]: SCHEMA,
      "src/app.tsx": 'export default function App() { return <main id="app">Hello</main>; }\n',
    });
  });
  const add = (collection = "people") => ({
    kind: "collection.field.add" as const,
    module: { kind: "module" as const, path: SCHEMA_PATH },
    collection,
    fields: [
      { name: "phone", type: "text" },
      { name: "age", type: "number", required: true, default: 0 },
    ] as NfCollectionFieldV1[],
  });
  /** The statement index of a collection's declaration, as an owned declaration carries it. */
  const declaredAt = (collection: string) =>
    files
      .find((file) => file.path === SCHEMA_PATH)!
      .nf.children.findIndex((statement) => {
        const call = statement.children.find((child) => child.kind === "CollectionDecl");
        return call?.children[0]?.atoms[0] === collection;
      });
  const guard = (
    collection: string,
    owned: Parameters<typeof sourceNfEditGuardV1>[0]["owned"] = [],
  ) =>
    sourceNfEditGuardV1({
      files,
      edit: { operations: [add(collection)] },
      owned,
      // A collection has no place that renders: the guard does not ask.
      renderScope: () => {
        throw new Error("a collection edit reads no render scope");
      },
    });

  it("owns exactly one collection.field.add, never beside another operation and never with a scope", () => {
    const owned = ownSourceTargetNfEditV1({ operations: [add()] });
    expect(owned).toEqual({ ok: true, edit: { operations: [add()] } });
    // The edit is an owned copy: the caller's descriptor is not retained.
    const given = add();
    const copy = ownSourceTargetNfEditV1({ operations: [given] });
    if (!copy.ok || copy.edit.operations[0]!.kind !== "collection.field.add")
      throw new Error("expected a collection edit");
    expect(copy.edit.operations[0]!.fields[1]).not.toBe(given.fields[1]);
    expect(Object.isFrozen(copy.edit.operations[0]!.fields[1])).toBe(true);
    // An absent scope written out is the same edit.
    expect(ownSourceTargetNfEditV1({ operations: [add()], scope: undefined })).toEqual({
      ok: true,
      edit: { operations: [add()] },
    });
    const refused = (value: unknown) => {
      const result = ownSourceTargetNfEditV1(value);
      return result.ok
        ? undefined
        : [result.diagnostic.code, result.diagnostic.repair.id, result.diagnostic.repair.params];
    };
    const set = {
      kind: "jsx.property.set",
      target: find(files, "src/app.tsx", withId("app")),
      name: "class",
      valueExpression: '"x"',
    };
    for (const operations of [
      [add(), add("teams")],
      [add(), set],
      [set, add()],
      [set, set, add()],
    ]) {
      expect(refused({ operations })).toEqual([
        "KST_SOURCE_REQUEST_INVALID",
        "fix-source-request",
        { component: "nf-edit", reason: "request-shape", field: "nfEdit.operations" },
      ]);
    }
    expect(refused({ operations: [add()], scope: "all" })).toEqual([
      "KST_SOURCE_REQUEST_INVALID",
      "fix-source-request",
      { component: "nf-edit", reason: "request-shape", field: "nfEdit.scope" },
    ]);
    for (const operation of [
      { ...add(), module: undefined },
      { ...add(), module: { kind: "component", path: SCHEMA_PATH } },
      { ...add(), module: { kind: "module", path: SCHEMA_PATH, name: "x" } },
      { ...add(), module: SCHEMA_PATH },
      { ...add(), collection: "" },
      { ...add(), collection: 1 },
      { ...add(), fields: [] },
      { ...add(), fields: { phone: { type: "text" } } },
      { ...add(), as: "a" },
    ]) {
      expect(refused({ operations: [operation] }), JSON.stringify(operation)).toEqual([
        "KST_SOURCE_REQUEST_INVALID",
        "fix-source-request",
        { component: "nf-edit", reason: "request-shape", field: "nfEdit.operations[0]", index: 0 },
      ]);
    }
    for (const field of [
      { name: "phone" },
      { name: 1, type: "text" },
      { name: "phone", type: 1 },
      { name: "phone", field: { type: "text" } },
      null,
      [{ name: "phone", type: "text" }],
      { name: "phone", type: "text", default: undefined },
      { name: "phone", type: "date", default: new Date(0) },
    ]) {
      expect(refused({ operations: [{ ...add(), fields: [add().fields[0], field] }] })).toEqual([
        "KST_SOURCE_REQUEST_INVALID",
        "fix-source-request",
        {
          component: "nf-edit",
          reason: "request-shape",
          field: "nfEdit.operations[0].fields[1]",
          index: 0,
        },
      ]);
    }
  });

  it("passes a collection no template instance declares", () => {
    for (const collection of ["people", "notes", "teams"])
      expect(guard(collection)).toBeUndefined();
    // Another declaration of the module, and a declaration at the same index of another module, are not this one.
    expect(
      guard("teams", [
        { instance: "i:people", path: SCHEMA_PATH, name: "People", index: declaredAt("people") },
      ]),
    ).toBeUndefined();
    expect(
      guard("people", [
        { instance: "i:app", path: "src/app.tsx", name: "App", index: declaredAt("people") },
      ]),
    ).toBeUndefined();
  });

  it("refuses a collection a template instance declares, as its root or a member (KST_FIELD_ADD_INSIDE_TEMPLATE_INSTANCE)", () => {
    for (const [collection, name] of [
      ["people", "People"],
      ["notes", "notes"],
    ] as const) {
      // An instance lists its root and its members alike as declarations it owns.
      const owned = [
        { instance: "i:other", path: SCHEMA_PATH, name: "Teams", index: declaredAt("teams") },
        { instance: "i:crud", path: SCHEMA_PATH, name, index: declaredAt(collection) },
      ];
      expect(guard(collection, owned)).toEqual({
        code: "KST_FIELD_ADD_INSIDE_TEMPLATE_INSTANCE",
        fault: "user",
        message:
          `Collection ${collection} is declared by template instance i:crud (${name} in ${SCHEMA_PATH}); an nf-edit field add is refused in instance code. ` +
          "Send it as an application_write collection.field.add entry instead: it adds the field through the instance's update (its fields slot, or a fill that adds the field) or the fields parameter of the assembly that owns it. " +
          `If none of these adds the field, make the change as a source edit of ${SCHEMA_PATH}. It saves, and a later update of i:crud keeps it; ` +
          "an update that changes the same code refuses and names it. Detach the instance only to end its catalog updates for good.",
        repair: {
          id: "edit-template-instance",
          params: { instance: "i:crud", path: SCHEMA_PATH, name, collection },
        },
      });
    }
  });
});

describe("template instance checks of refactor operations", () => {
  /** The first node of `path` that `matches`, as a node handle. */
  const nodeWhere = (
    files: readonly NormFile[],
    path: string,
    matches: (node: NormNode, at: readonly number[]) => boolean,
  ) => {
    const root = files.find((file) => file.path === path)!.nf;
    const walk = (here: NormNode, at: readonly number[]): readonly number[] | undefined => {
      if (matches(here, at)) return at;
      for (const [index, child] of here.children.entries()) {
        const found = walk(child, [...at, index]);
        if (found !== undefined) return found;
      }
      return undefined;
    };
    const occurrence = walk(root, []);
    if (occurrence === undefined) throw new Error(`no such node in ${path}`);
    return { kind: "node" as const, path, id: nodeAtPath(root, occurrence)!.id, occurrence };
  };
  const ident = (name: string) => (node: NormNode, at: readonly number[]) =>
    node.kind === "Ident" && node.atoms[0] === name && at.length > 1;
  const statement = (files: readonly NormFile[], path: string, name: string) =>
    nodeWhere(
      files,
      path,
      (node, at) => at.length === 1 && JSON.stringify(node.atoms).includes(`"${name}"`),
    );
  const digest = (prefix: string, text: string) =>
    hashCanonicalId(prefix, new TextEncoder().encode(text));
  const VERSION = digest("v:", "fixture");
  const marker = (
    id: string,
    fields: Readonly<Record<string, unknown>> = {},
    seal: string = digest("b3:", "hand"),
  ) =>
    instanceMarker({ id, item: "library:Fixture", version: VERSION, seal, fills: {}, ...fields });
  const applied = (result: Omit<NfOperationResultV1, "index" | "status">): NfOperationResultV1 => ({
    index: 0,
    status: "changed",
    ...result,
  });

  describe("sites", () => {
    let files: readonly NormFile[];
    let owned: Parameters<typeof sourceRefactorInstanceGuardV1>[0]["owned"];
    beforeAll(async () => {
      files = await normalize({
        "src/app.tsx": `import { Owned } from "./owned";
import { formatPrice } from "./format";
export function pageTitle(): string { return "t"; }
function Card(props: { footer?: unknown }) { return <div id="card">{props.footer}</div>; }
export default function App() {
  return <main id="main"><section id="box"><Owned title={pageTitle()} /></section><p id="free">{formatPrice(1)}</p><Card footer={<Owned title="f" />} /></main>;
}
`,
        "src/owned.tsx": `import { formatPrice } from "./format";
export function Owned(props: { title: string }) { return <i id="owned">{props.title}{formatPrice(2)}</i>; }
`,
        "src/format.ts": "export function formatPrice(n: number): string { return String(n); }\n",
      });
      owned = [
        {
          instance: "i:owned",
          path: "src/owned.tsx",
          name: "Owned",
          index: statement(files, "src/owned.tsx", "Owned").occurrence[0]!,
        },
      ];
    });
    const rename = (): NfRefactorOperationV1 => ({
      kind: "rename",
      target: statement(files, "src/format.ts", "formatPrice"),
      name: "formatCost",
    });
    const check = (operation: NfRefactorOperationV1, result: NfOperationResultV1) =>
      sourceRefactorInstanceGuardV1({
        files,
        candidate: files,
        owned,
        operation,
        result,
        index: 0,
      });
    const refused = (reason: string) => ({
      code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
      fault: "user",
      message: expect.stringContaining("i:owned"),
      repair: {
        id: "edit-template-instance",
        params: { instance: "i:owned", path: "src/owned.tsx", name: "Owned", reason },
      },
    });
    const at = (path: string, matches: (node: NormNode, at: readonly number[]) => boolean) => {
      const { path: module, occurrence } = nodeWhere(files, path, matches);
      return { path: module, occurrence };
    };

    it("refuses a site in a declaration an instance owns (inside)", () => {
      const declaration = {
        ...at("src/format.ts", (_, where) => where.length === 1),
        change: { kind: "node" as const },
      };
      const outside = {
        ...at("src/app.tsx", ident("formatPrice")),
        change: { kind: "node" as const },
      };
      const member = {
        ...at("src/owned.tsx", ident("formatPrice")),
        change: { kind: "node" as const },
      };
      expect(check(rename(), applied({ sites: [declaration, outside] }))).toBeUndefined();
      expect(check(rename(), applied({ sites: [declaration, outside, member] }))).toEqual(
        refused("inside"),
      );
    });

    it("refuses a site in the mount reference (reference), and a position only at a place inside it", () => {
      const read = { ...at("src/app.tsx", ident("pageTitle")), change: { kind: "node" as const } };
      const operation: NfRefactorOperationV1 = {
        kind: "rename",
        target: statement(files, "src/app.tsx", "pageTitle"),
        name: "heading",
      };
      expect(check(operation, applied({ sites: [read] }))).toEqual(refused("reference"));
      const mount = find(files, "src/app.tsx", withTag("Owned"));
      const extract: NfRefactorOperationV1 = {
        kind: "component.extract",
        target: find(files, "src/app.tsx", withId("free")),
        name: "Free",
        destination: { kind: "new-module", path: "src/free.tsx" },
      };
      expect(
        check(
          extract,
          applied({
            sites: [
              { path: mount.path, occurrence: mount.occurrence, change: { kind: "position" } },
            ],
          }),
        ),
      ).toBeUndefined();
      expect(
        check(
          extract,
          applied({
            sites: [{ path: mount.path, occurrence: mount.occurrence, change: { kind: "node" } }],
          }),
        ),
      ).toEqual(refused("reference"));
    });

    it("refuses a removed subtree or attribute that holds the mount (holds)", () => {
      const card = find(files, "src/app.tsx", withTag("Card"));
      const remove: NfRefactorOperationV1 = {
        kind: "parameter.remove",
        target: statement(files, "src/app.tsx", "Card"),
        name: "footer",
      };
      expect(
        check(
          remove,
          applied({
            sites: [
              {
                path: card.path,
                occurrence: card.occurrence,
                change: { kind: "attribute", name: "footer" },
              },
            ],
          }),
        ),
      ).toEqual(refused("holds"));
      expect(
        check(
          remove,
          applied({
            sites: [
              {
                path: card.path,
                occurrence: card.occurrence,
                change: { kind: "attribute", name: "id" },
              },
            ],
          }),
        ),
      ).toBeUndefined();
      const box = find(files, "src/app.tsx", withId("box"));
      const extract: NfRefactorOperationV1 = {
        kind: "component.extract",
        target: box,
        name: "Box",
        destination: { kind: "new-module", path: "src/box.tsx" },
      };
      expect(
        check(
          extract,
          applied({
            sites: [{ path: box.path, occurrence: box.occurrence, change: { kind: "subtree" } }],
          }),
        ),
      ).toEqual(refused("holds"));
    });

    it("refuses an extract that carries or exports a declaration an instance owns (carried), and reads declarations only for an extract", () => {
      const free = find(files, "src/app.tsx", withId("free"));
      const extract: NfRefactorOperationV1 = {
        kind: "component.extract",
        target: free,
        name: "Free",
        destination: { kind: "new-module", path: "src/free.tsx" },
      };
      const result = applied({
        sites: [{ path: free.path, occurrence: free.occurrence, change: { kind: "subtree" } }],
        declarations: [
          { name: "Owned", change: "exported", from: "src/owned.tsx", to: "src/free.tsx" },
        ],
      });
      expect(check(extract, result)).toEqual(refused("carried"));
      expect(check(rename(), result)).toBeUndefined();
    });
  });

  describe("reads (seal comparison)", () => {
    const CARD =
      "export function Card() { return <b>card</b>; }\nexport function Other() { return <i>o</i>; }\n";
    const panel = (
      imported: string,
      seal?: string,
    ) => `import { ${imported} as Tile } from "./card";
${marker("i:panel", {}, seal)}
export function Panel() { return <div><Tile /></div>; }
`;

    it("refuses a rename a member reads through an aliased import, for a diverged and a clean instance", async () => {
      const diverged = await normalize({ "src/card.tsx": CARD, "src/panel.tsx": panel("Card") });
      const seal = catalogInstanceSealsV1(diverged).get("i:panel")!.seal;
      const clean = await normalize({ "src/card.tsx": CARD, "src/panel.tsx": panel("Card", seal) });
      expect(
        createCatalogInstancesV1({
          program: null,
          files: clean,
          resolveItem: () => undefined,
        }).read("i:panel"),
      ).toMatchObject({ kind: "read", instance: { status: { integrity: "clean" } } });
      const renamed = await normalize({
        "src/card.tsx": CARD.replace("Card", "Box"),
        "src/panel.tsx": panel("Box", seal),
      });
      const other = await normalize({
        "src/card.tsx": CARD.replace("Other", "Another"),
        "src/panel.tsx": panel("Card", seal),
      });
      const reads = {
        code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
        fault: "user",
        message: expect.stringContaining("i:panel"),
        repair: {
          id: "edit-template-instance",
          params: { instance: "i:panel", path: "src/panel.tsx", name: "Panel", reason: "reads" },
        },
      };
      expect(sourceInstanceReadsGuardV1(clean, renamed)).toEqual(reads);
      expect(
        sourceInstanceReadsGuardV1(
          diverged,
          await normalize({
            "src/card.tsx": CARD.replace("Card", "Box"),
            "src/panel.tsx": panel("Box"),
          }),
        ),
      ).toEqual(reads);
      expect(sourceInstanceReadsGuardV1(clean, other)).toBeUndefined();
      // After the site rule passes: the renamed sites (the declaration and the import) lie outside the instance.
      const owned = [
        {
          instance: "i:panel",
          path: "src/panel.tsx",
          name: "Panel",
          index: statement(clean, "src/panel.tsx", "Panel").occurrence[0]!,
        },
      ];
      const sites = [
        { ...statement(clean, "src/card.tsx", "Card"), change: { kind: "node" as const } },
        {
          ...nodeWhere(clean, "src/panel.tsx", (_, at) => at.length === 1),
          change: { kind: "node" as const },
        },
      ].map(({ path, occurrence, change }) => ({ path, occurrence, change }));
      expect(
        sourceRefactorInstanceGuardV1({
          files: clean,
          candidate: renamed,
          owned,
          index: 0,
          result: applied({ sites }),
          operation: {
            kind: "rename",
            target: statement(clean, "src/card.tsx", "Card"),
            name: "Box",
          },
        }),
      ).toEqual(reads);
    });

    it("refuses a rename a member reads through a const alias", async () => {
      const format = (name: string) =>
        `export function ${name}(n: number): string { return String(n); }\nexport const fmt = ${name};\n`;
      const member = `import { fmt } from "./format";\n${marker("i:price")}\nexport function Price() { return <b>{fmt(1)}</b>; }\n`;
      const basis = await normalize({
        "src/format.ts": format("formatPrice"),
        "src/price.tsx": member,
      });
      expect(
        sourceInstanceReadsGuardV1(
          basis,
          await normalize({ "src/format.ts": format("formatCost"), "src/price.tsx": member }),
        ),
      ).toMatchObject({
        code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
        repair: {
          params: { instance: "i:price", path: "src/price.tsx", name: "Price", reason: "reads" },
        },
      });
      expect(sourceInstanceReadsGuardV1(basis, basis)).toBeUndefined();
    });
  });

  describe("record-reference (KST_SOURCE_OPERATION_INAPPLICABLE)", () => {
    const CHILD = { item: "project:src/template.tsx#Child", version: VERSION };
    const external = (name: string) => ({
      kind: "external-reference",
      module: "src/helpers.tsx",
      export: name,
    });
    const PAGE = `${marker("i:page", {
      item: "project:src/template.tsx#Parent",
      fills: {
        child: {
          kind: "child-template",
          ...CHILD,
          key: "c:one",
          fills: { cell: external("Cell") },
        },
        detail: external("Detail"),
      },
      overrides: {
        "root/detail": { base: external("Detail"), value: external("Base") },
        "c:one/list": {
          value: { kind: "child-list", items: [{ ...CHILD, key: "c:two", fills: {} }] },
        },
      },
    })}
export function Page() { return <main />; }
`;
    const fields = {
      id: "a:issues",
      blueprint: { name: "Fixture", version: VERSION },
      params: { detail: { module: "src/helpers.tsx", export: "Detail" }, title: "Issues" },
      parts: {
        list: {
          state: "present",
          instance: "i:page",
          placement: {
            kind: "jsx",
            parent: { kind: "component", path: "src/layout.tsx", name: "Shell" },
            placement: { kind: "last" },
          },
        },
      },
      borrowed: {},
    } as const;
    const ASSEMBLY = `const note = 1;\nexport { note };\n${assemblyMarker({ ...fields, seal: digest("b3:", "assembly") })}\n`;
    let files: readonly NormFile[];
    beforeAll(async () => {
      files = await normalize({
        "src/template.tsx":
          "export function Parent() { return <div />; }\nexport function Child() { return <b />; }\n",
        "src/helpers.tsx":
          "export function Detail() { return <i />; }\nexport function Cell() { return <u />; }\nexport function Base() { return <s />; }\n",
        "src/page.tsx": PAGE,
        "src/issues.assembly.ts": ASSEMBLY,
        "src/layout.tsx":
          "function Shell() { return <div />; }\nexport default function Layout() { return <Shell />; }\n",
      });
    });
    const renameOf = (
      path: string,
      name: string,
      extra: Partial<Extract<NfRefactorOperationV1, { kind: "rename" }>> = {},
    ) => ({
      kind: "rename" as const,
      target: statement(files, path, name),
      name: `${name}Renamed`,
      ...extra,
    });
    const refusal = (path: string, name: string) =>
      sourceRecordReferenceRefusalV1({
        names: catalogRecordNamesV1(files),
        bindings: sourceRenamedModuleBindingsV1(files, renameOf(path, name)),
        index: 0,
        operation: "rename",
      });

    it("lists every binding an instance or assembly record names, with its record, field and line", () => {
      const rows = catalogRecordNamesV1(files);
      expect(
        rows
          .map(
            (row) =>
              `${row.record} ${row.id} ${row.field} -> ${row.binding.path}#${row.binding.name}`,
          )
          .sort(),
      ).toEqual([
        "assembly a:issues params.detail -> src/helpers.tsx#Detail",
        "assembly a:issues parts.list.placement -> src/layout.tsx#Shell",
        "instance i:page fills.child.fills.cell.export -> src/helpers.tsx#Cell",
        "instance i:page fills.child.item -> src/template.tsx#Child",
        "instance i:page fills.detail.export -> src/helpers.tsx#Detail",
        "instance i:page item -> src/template.tsx#Parent",
        "instance i:page overrides.c:one/list.value.items.0.item -> src/template.tsx#Child",
        "instance i:page overrides.root/detail.base.export -> src/helpers.tsx#Detail",
        "instance i:page overrides.root/detail.value.export -> src/helpers.tsx#Base",
      ]);
      expect(rows.find((row) => row.record === "instance")).toMatchObject({
        path: "src/page.tsx",
        line: 1,
      });
      expect(rows.find((row) => row.record === "assembly")).toMatchObject({
        path: "src/issues.assembly.ts",
        line: 3,
      });
    });

    it("refuses a rename of a binding a record names, one row per naming field", () => {
      expect(refusal("src/helpers.tsx", "Detail")).toEqual({
        code: "KST_SOURCE_OPERATION_INAPPLICABLE",
        fault: "user",
        message: expect.stringContaining("application_write assembly.detach"),
        repair: {
          id: "fix-source-operation",
          params: {
            index: 0,
            operation: "rename",
            reason: "record-reference",
            detail: expect.stringContaining("keep the name"),
            siteCount: 3,
            sites: [
              {
                path: "src/issues.assembly.ts",
                line: 3,
                record: "assembly",
                id: "a:issues",
                field: "params.detail",
              },
              {
                path: "src/page.tsx",
                line: 1,
                record: "instance",
                id: "i:page",
                field: "fills.detail.export",
              },
              {
                path: "src/page.tsx",
                line: 1,
                record: "instance",
                id: "i:page",
                field: "overrides.root/detail.base.export",
              },
            ],
          },
        },
      });
      expect(refusal("src/template.tsx", "Parent")?.message).toContain(
        "application_write instance.detach",
      );
      for (const [name, field] of [
        ["Parent", "item"],
        ["Child", "fills.child.item"],
        ["Cell", "fills.child.fills.cell.export"],
        ["Base", "overrides.root/detail.value.export"],
      ] as const) {
        const path = name === "Cell" || name === "Base" ? "src/helpers.tsx" : "src/template.tsx";
        expect(refusal(path, name)?.repair.params.sites, name).toContainEqual(
          expect.objectContaining({ record: "instance", field }),
        );
      }
      expect(refusal("src/layout.tsx", "Shell")).toMatchObject({
        message: expect.stringContaining("application_write assembly.detach"),
        repair: {
          params: {
            sites: [{ record: "assembly", id: "a:issues", field: "parts.list.placement" }],
            siteCount: 1,
          },
        },
      });
      expect(refusal("src/layout.tsx", "Layout")).toBeUndefined();
    });

    it("resolves only a module-scope binding of the basis as the renamed name", () => {
      const detail = renameOf("src/helpers.tsx", "Detail");
      expect(sourceRenamedModuleBindingsV1(files, detail)).toEqual([
        { path: "src/helpers.tsx", name: "Detail" },
      ]);
      const { occurrence: _occurrence, ...byId } = detail.target;
      expect(sourceRenamedModuleBindingsV1(files, { ...detail, target: byId })).toEqual([
        { path: "src/helpers.tsx", name: "Detail" },
      ]);
      for (const operation of [
        { ...detail, prop: "x" },
        { ...detail, parameter: "x" },
        { ...detail, binding: "Cell" },
        { ...detail, target: { ...detail.target, id: digest("b3:", "stale") } },
      ]) {
        expect(sourceRenamedModuleBindingsV1(files, operation), JSON.stringify(operation)).toEqual(
          [],
        );
      }
    });

    it("refuses an extract that moves a declaration a record names to another module", () => {
      const shell = find(files, "src/layout.tsx", withTag("div"));
      const extract: NfRefactorOperationV1 = {
        kind: "component.extract",
        target: shell,
        name: "Inner",
        destination: { kind: "new-module", path: "src/inner.tsx" },
      };
      const check = (change: "moved" | "exported") =>
        sourceRefactorInstanceGuardV1({
          files,
          candidate: files,
          owned: [],
          operation: extract,
          index: 0,
          result: applied({
            declarations: [{ name: "Shell", change, from: "src/layout.tsx", to: "src/inner.tsx" }],
          }),
        });
      expect(check("moved")).toMatchObject({
        code: "KST_SOURCE_OPERATION_INAPPLICABLE",
        repair: {
          params: {
            operation: "component.extract",
            reason: "record-reference",
            sites: [
              { path: "src/issues.assembly.ts", record: "assembly", field: "parts.list.placement" },
            ],
          },
        },
      });
      expect(check("exported")).toBeUndefined();
    });
  });
});
