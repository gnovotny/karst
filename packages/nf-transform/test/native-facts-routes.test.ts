/**
 * Native facts from NF, group d (docs/specs/nf-ir.md#native-facts): route rows of
 * `defineRoutes` / `defineRoute` calls, component render edges, and Router query authority
 * violations. Also carries the route and render-edge cases of the deleted analyzer's tests
 * (`daemon/test/native-source-facts.test.ts`, `native-solid-data-operations.test.ts`).
 */
import { declarationLocalNames, moduleStatements, nodeAtPath } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import {
  nativeFactsViewV1,
  type NativeFactsViewV1,
  type NativeTargetV1,
} from "../src/native-facts";
import type { NativeResolvedRouteV1, NativeRouteV1 } from "../src/native-facts-routes";
import { normalizeProjectModules } from "./solid-source";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const MAIN = "app/main.tsx";

async function project(files: Readonly<Record<string, string>>): Promise<NativeFactsViewV1> {
  const normalized = await normalizeProjectModules(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
  );
  return nativeFactsViewV1({
    files: normalized.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
  });
}

/** The statement index declaring `name` in module `path`. */
function statementOf(view: NativeFactsViewV1, path: string, name: string): number {
  const index = moduleStatements(view.moduleAt(path)!).findIndex((statement) =>
    declarationLocalNames(statement).includes(name),
  );
  expect(index).toBeGreaterThanOrEqual(0);
  return index;
}

const declTarget = (modulePath: string, localName: string): NativeTargetV1 => ({
  kind: "decl",
  key: { modulePath, localName },
  within: [],
});

function routeAt(rows: readonly NativeRouteV1[], routePath: string): NativeResolvedRouteV1 {
  const matches = rows.filter(
    (row): row is NativeResolvedRouteV1 => row.kind === "route" && row.routePath === routePath,
  );
  expect(matches).toHaveLength(1);
  return matches[0]!;
}

describe("native routes", () => {
  test("a row tells a literal matchFilters key from a spread or computed key", async () => {
    const view = await project({
      [MAIN]: [
        'import { defineRoutes } from "@solidjs/router";',
        "export function Page() { return <p>page</p>; }",
        "const extra = {};",
        'const key = "info";',
        "export const routes = defineRoutes([",
        '  { path: "/plain", component: Page, info: {} },',
        '  { path: "/filtered", component: Page, matchFilters: { id: ["a"] } },',
        '  { ...extra, path: "/spread", component: Page },',
        '  { [key]: {}, path: "/computed", component: Page },',
        "]);",
        "",
      ].join("\n"),
    });
    const rows = view.routes(MAIN);
    const flags = ["/plain", "/filtered", "/spread", "/computed"].map((path) => {
      const row = routeAt(rows, path);
      return [row.matchFilters, row.spread];
    });
    expect(flags).toEqual([
      [false, false],
      [true, false],
      [false, true],
      [false, true],
    ]);
  });

  test("a route tree keeps parents, children, targets and the module holding each literal", async () => {
    const view = await project({
      [MAIN]: [
        'import { defineRoutes } from "@solidjs/router";',
        'import { shared } from "./shared";',
        "export function Home() { return <p>home</p>; }",
        "export async function load(): Promise<void> {}",
        'const about = { path: "/about", component: Home, search: undefined };',
        "export const routes = defineRoutes([",
        '  { path: "/", component: Home, preload: load, children: [about, shared] },',
        "  { component: Home, search: { q: 1 } },",
        "]);",
        "",
      ].join("\n"),
      "app/shared.tsx": [
        "export function Page() { return <p>page</p>; }",
        'export const shared = { path: "/shared", component: Page };',
        "",
      ].join("\n"),
    });
    const rows = view.routes(MAIN);
    expect(rows.map((row) => row.kind)).toEqual(["route", "route", "route", "route"]);
    const routes = statementOf(view, MAIN, "routes");
    // Every row belongs to the one call, owned by the module.
    for (const row of rows) expect(row).toMatchObject({ owner: [], call: [routes, 2] });

    const root = routeAt(rows, "/");
    expect(root.parent).toBeNull();
    expect(root.component).toEqual(declTarget(MAIN, "Home"));
    expect(root.preload?.target).toEqual(declTarget(MAIN, "load"));
    expect(nodeAtPath(view.moduleAt(MAIN)!, root.preload!.site.occurrence)?.kind).toBe("Ident");
    expect(root.declaresSearch).toBe(false);

    // A child named through a `const` anchors on its literal; an imported one in its own module.
    const about = routeAt(rows, "/about");
    const shared = routeAt(rows, "/shared");
    expect(about.at).toEqual({ path: MAIN, occurrence: [statementOf(view, MAIN, "about"), 2] });
    expect(shared.at).toEqual({
      path: "app/shared.tsx",
      occurrence: [statementOf(view, "app/shared.tsx", "shared"), 2],
    });
    expect(shared.component).toEqual(declTarget("app/shared.tsx", "Page"));
    expect(root.childRoutes).toEqual([about.at, shared.at]);
    expect(about.parent).toEqual(root.at);
    expect(shared.parent).toEqual(root.at);
    // `search: undefined` declares nothing.
    expect(about.declaresSearch).toBe(false);

    // A route whose every key is read and none is `path` is pathless.
    expect(routeAt(rows, "")).toMatchObject({ declaresSearch: true, childRoutes: [] });
    expect(view.reads(MAIN)).toContain("app/shared.tsx");
    // Rows group by the module holding the route position, whichever module's call placed it.
    expect(view.routes("app/shared.tsx")).toEqual([]);
    expect(view.anchoredRoutes("app/shared.tsx")).toEqual([shared]);
    expect(view.anchoredRoutes(MAIN)).toEqual(rows.filter((row) => row !== shared));
  });

  test("positions without a static route object say why", async () => {
    const view = await project({
      [MAIN]: [
        'import { defineRoute, defineRoutes } from "@solidjs/router";',
        'function make() { return { path: "/made" }; }',
        'let mutable = { path: "/m" };',
        "const a: any = c;",
        "const c: any = a;",
        "export const routes = defineRoutes([make(), mutable, a, { ...{}, children: [[]] }], 2);",
        "export const none = defineRoute();",
        "",
      ].join("\n"),
    });
    const unresolved = view.routes(MAIN).filter((row) => row.kind === "unresolved");
    expect(unresolved.map((row) => row.reason)).toEqual([
      "dynamic",
      "dynamic",
      "cycle",
      "dynamic",
      "arity",
      "missing",
    ]);
    // A spread may carry a `path`: the object is a route of unknown path.
    const spread = view.routes(MAIN).find((row) => row.kind === "route")!;
    expect(spread).toMatchObject({ routePath: null, childRoutes: [unresolved[3]!.at] });
  });

  test("a route literal reached again through its own children is a cycle", async () => {
    const view = await project({
      [MAIN]: [
        'import { defineRoutes } from "@solidjs/router";',
        'const a: any = { path: "/a", children: [b] };',
        'const b: any = { path: "/b", children: [a] };',
        "export const routes = defineRoutes([a]);",
        "",
      ].join("\n"),
    });
    const rows = view.routes(MAIN);
    // A route's unresolved children precede its own row.
    expect(rows.map((row) => (row.kind === "route" ? row.routePath : row.reason))).toEqual([
      "/a",
      "cycle",
      "/b",
    ]);
    expect(rows[1]!.parent).toEqual(rows[2]!.at);
  });

  test("component and preload operands: an import alias, shorthand, inline functions and shadowing parameters", async () => {
    const view = await project({
      "app/target.tsx":
        "export function Page() { return <p />; }\nexport async function load(): Promise<number> { return 1; }\n",
      [MAIN]: [
        'import { defineRoutes } from "@solidjs/router";',
        'import { Page as View, load as preload } from "./target";',
        "const Alias = View;",
        "export const routes = defineRoutes([",
        '  { path: "/a", component: Alias, preload },',
        '  { path: "/inline", component: () => <p />, preload: () => 1 },',
        "]);",
        "export function shadow(View: any, preload: any) {",
        '  return defineRoutes([{ path: "/shadow", component: View, preload }]);',
        "}",
        "",
      ].join("\n"),
    });
    const rows = view.routes(MAIN);
    const imported = routeAt(rows, "/a");
    expect(imported.component).toEqual(declTarget("app/target.tsx", "Page"));
    expect(imported.preload?.target).toEqual(declTarget("app/target.tsx", "load"));
    expect(view.reads(MAIN)).toContain("app/target.tsx");
    // An inline function names itself, a site in the declaration holding the call.
    const inline = routeAt(rows, "/inline");
    expect(inline.preload!.target).toEqual(view.targetAt(MAIN, inline.preload!.site.occurrence));
    expect(inline.preload!.target).toMatchObject({ kind: "decl", key: { localName: "routes" } });
    expect(inline.component).toMatchObject({ kind: "decl", key: { localName: "routes" } });
    expect(inline.component).not.toEqual(inline.preload!.target);
    // Parameters shadowing the imports name nothing.
    expect(routeAt(rows, "/shadow")).toMatchObject({ component: null, preload: { target: null } });
  });

  test("const route arrays and shorthand children resolve; a shared child is a row per parent; an empty array has none", async () => {
    const view = await project({
      [MAIN]: [
        'import { defineRoutes } from "@solidjs/router";',
        "function Page() { return null; }",
        'const child = { path: "/child", component: Page };',
        "const children = [child];",
        'const declared = [{ path: "/", component: Page, children }, { path: "/other", children: [child] }];',
        "const alias = declared;",
        "export const routes = defineRoutes(alias);",
        "export const empty = defineRoutes([]);",
        "export function Owner() {",
        '  defineRoutes([{ path: "/x", component: Page }]);',
        '  defineRoutes([{ path: "/y", component: Page }]);',
        "  return null;",
        "}",
        "",
      ].join("\n"),
    });
    const rows = view.routes(MAIN);
    expect(rows.map((row) => (row.kind === "route" ? row.routePath : row.reason))).toEqual([
      "/",
      "/child",
      "/other",
      "/child",
      "/x",
      "/y",
    ]);
    const childAt = { path: MAIN, occurrence: [statementOf(view, MAIN, "child"), 2] };
    const [root, first, other, second] = rows as NativeResolvedRouteV1[];
    expect(root!.childRoutes).toEqual([childAt]);
    expect(other!.childRoutes).toEqual([childAt]);
    expect([first!.at, second!.at]).toEqual([childAt, childAt]);
    expect([first!.parent, second!.parent]).toEqual([root!.at, other!.at]);
    expect(
      rows
        .slice(0, 4)
        .every((row) => row.call.join() === [statementOf(view, MAIN, "routes"), 2].join()),
    ).toBe(true);
    // Two calls of one owner keep their own call occurrences.
    const [x, y] = rows.slice(4);
    expect(x!.owner).toEqual([statementOf(view, MAIN, "Owner")]);
    expect(y!.owner).toEqual(x!.owner);
    expect(x!.call).not.toEqual(y!.call);
  });
});

describe("native render edges", () => {
  test("returned JSX tags and returned direct calls of declarations, under their owner", async () => {
    const view = await project({
      [MAIN]: [
        "export function Child() { return <span />; }",
        "export function JsxWrapper() {",
        "  const unused = <Child />;",
        "  Child();",
        "  return <main><Child /></main>;",
        "}",
        "export function CallWrapper() { return Child(); }",
        "export const Inline = () => <Child />;",
        "const local = () => 1;",
        "const viaAlias = local;",
        "export function Aliased() { return viaAlias(); }",
        "export function Outer() { function Inner() { return Child(); } return null; }",
        "",
      ].join("\n"),
    });
    const child = declTarget(MAIN, "Child");
    const owner = (name: string) => [statementOf(view, MAIN, name)];
    expect(view.renderEdges(MAIN)).toEqual([
      // Calls first, then JSX tags, each in document order.
      { owner: owner("CallWrapper"), target: child },
      { owner: [...owner("Outer"), 2, 0], target: child },
      { owner: owner("JsxWrapper"), target: child },
      { owner: owner("Inline"), target: child },
    ]);
  });

  test("an imported target: returned calls and tags under their immediate owner; callback JSX is the callback's", async () => {
    const view = await project({
      "app/child.tsx": "export function Child() { return <span />; }\n",
      [MAIN]: [
        'import { Child } from "./child";',
        "export function BlockCall() { return Child(); }",
        "export const ImplicitCall = () => Child();",
        "export function BlockJsx() { return <Child />; }",
        "export const ImplicitJsx = () => <Child />;",
        "export function Discarded() { Child(); const view = <Child />; return null; }",
        "export function Outer() { function Inner() { return Child(); } return null; }",
        "export function Mapped() { return <ul>{[1].map(() => <Child />)}</ul>; }",
        "",
      ].join("\n"),
    });
    const name = (occurrence: readonly number[]) =>
      view.owners(MAIN).find((owner) => owner.occurrence.join() === occurrence.join())!.name;
    expect(view.calls(MAIN).map((call) => [name(call.owner), call.returned])).toEqual([
      ["BlockCall", true],
      ["ImplicitCall", true],
      ["Discarded", false],
      ["Inner", true],
    ]);
    expect(
      view
        .references(MAIN)
        .filter((reference) => reference.form === "jsx-tag")
        .map((reference) => [name(reference.owner), reference.returned ?? false]),
    ).toEqual([
      ["BlockJsx", true],
      ["ImplicitJsx", true],
      ["Discarded", false],
      [null, true],
    ]);
    const child = declTarget("app/child.tsx", "Child");
    expect(view.renderEdges(MAIN).map((edge) => [name(edge.owner), edge.target])).toEqual([
      ["BlockCall", child],
      ["ImplicitCall", child],
      ["Inner", child],
      ["BlockJsx", child],
      ["ImplicitJsx", child],
      [null, child],
    ]);
    // The `.map` callback renders the tag; `Mapped` itself has no edge.
    expect(
      view
        .renderEdges(MAIN)
        .some((edge) => edge.owner.join() === String(statementOf(view, MAIN, "Mapped"))),
    ).toBe(false);
  });
});

describe("native Router query authority violations", () => {
  test("cache writes, escapes and namespace uses; declarations and closed aliases are allowed", async () => {
    const view = await project({
      [MAIN]: [
        'import { query } from "@solidjs/router";',
        'import * as R from "@solidjs/router";',
        'async function load(): Promise<string> { "use server"; return "x"; }',
        'export const todos = query(load, "todos");',
        "const q = query;",
        'export function write() { query.set("k", 1); }',
        "export function escape() { return [q]; }",
        "export function member() { return R.query; }",
        "export function namespace() { return R; }",
        "export function read() { return R.useParams; }",
        'export function router() { return import("@solidjs/router"); }',
        'export function exposed() { return import("./exposes"); }',
        "",
      ].join("\n"),
      "app/exposes.ts": 'import { query } from "@solidjs/router";\nexport const make = query;\n',
    });
    const at = (name: string) => statementOf(view, MAIN, name);
    expect(view.violations(MAIN)).toEqual([
      { occurrence: [at("write"), 2, 0, 0, 0], reason: "cache-write" },
      { occurrence: [at("escape"), 2, 0, 0, 0], reason: "query-factory-escape" },
      { occurrence: [at("member"), 2, 0, 0], reason: "query-factory-escape" },
      { occurrence: [at("namespace"), 2, 0, 0], reason: "router-namespace-escape" },
      { occurrence: [at("router"), 2, 0, 0], reason: "router-namespace-escape" },
      { occurrence: [at("exposed"), 2, 0, 0], reason: "router-namespace-escape" },
    ]);
    expect(view.reads(MAIN)).toContain("app/exposes.ts");
  });
});
