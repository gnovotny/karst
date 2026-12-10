import { describe, expect, test } from "vitest";

import {
  serverClientElementDependencies,
  serverModuleProjectionOmissions,
  unloadedServerStatements,
  type DeclImport,
  type DeclNode,
  type NormKind,
} from "../src/index";

const node = (
  kind: NormKind,
  atoms: readonly string[] = [],
  children: readonly DeclNode[] = [],
): DeclNode =>
  Object.freeze({ kind, atoms: Object.freeze([...atoms]), children: Object.freeze([...children]) });

const ident = (name: string): DeclNode => node("Ident", [name]);
const variable = (name: string, initializer: DeclNode): DeclNode =>
  node("VarDecl", ["const"], [ident(name), node("Missing"), initializer]);
const missing = (): DeclNode => node("Missing");
/** `Call` `[callee, TypeArgs|Missing, ...args]`. */
const call = (callee: string, ...args: DeclNode[]): DeclNode =>
  node("Call", [], [ident(callee), missing(), ...args]);
/** Function-like `[ParamList, returnType|Missing, body, typeParams|Missing]`. */
const callable = (
  kind: "FuncDecl" | "Arrow" | "InlineServerCallableDecl",
  atoms: readonly string[],
  body: DeclNode,
): DeclNode => node(kind, atoms, [node("ParamList"), missing(), body, missing()]);
/** `Element[tag]` `[AttrList, TypeArgs|Missing, RefWire|Missing, ...content]`. */
const jsx = (tag: string, ...content: DeclNode[]): DeclNode =>
  node("Element", [tag], [node("AttrList"), missing(), missing(), ...content]);
const prop = (name: string, value: DeclNode): DeclNode => node("Prop", [name], [value]);
const moduleOf = (...children: DeclNode[]): DeclNode => node("Module", [], children);

const ROUTER_IMPORT: DeclImport = {
  local: "makeRoutes",
  imported: "defineRoutes",
  specifier: "@solidjs/router",
};

describe("server module projection", () => {
  test("selects component declarations and an inert Router descriptor closure", () => {
    const indirect = variable(
      "child",
      node(
        "ObjectLit",
        [],
        [prop("path", node("StrLit", ["/child"])), prop("component", ident("App"))],
      ),
    );
    const route = variable("routes", call("makeRoutes", node("ArrayLit", [], [ident("child")])));
    const ordinary = variable("ordinary", call("initialize"));
    const component = node(
      "ComponentDecl",
      ["App"],
      [missing(), missing(), node("Block"), missing()],
    );
    const module = moduleOf(indirect, route, ordinary, component);

    expect(
      serverModuleProjectionOmissions(module, [ROUTER_IMPORT]).map((row) => ({
        names: declarationNames(row.declaration),
        reason: row.reason,
      })),
    ).toEqual([
      { names: ["child"], reason: "client-route-descriptor" },
      { names: ["routes"], reason: "client-route-descriptor" },
      { names: ["App"], reason: "client-component" },
    ]);
  });

  test("follows only inert route entries and ordinary component values from an exact route root", () => {
    const helper = callable(
      "FuncDecl",
      ["helper"],
      node("Block", [], [node("Return", [], [jsx("App")])]),
    );
    const loader = callable(
      "FuncDecl",
      ["loadChild"],
      node("Block", [], [node("Return", [], [node("StrLit", ["ok"])])]),
    );
    const child = variable(
      "child",
      node(
        "ObjectLit",
        [],
        [
          prop("path", node("StrLit", ["/child"])),
          prop("component", ident("helper")),
          prop("preload", ident("loadChild")),
        ],
      ),
    );
    const route = variable("routes", call("makeRoutes", node("ArrayLit", [], [ident("child")])));

    expect(
      serverModuleProjectionOmissions(moduleOf(helper, loader, child, route), [ROUTER_IMPORT]).map(
        (row) => ({ names: declarationNames(row.declaration), reason: row.reason }),
      ),
    ).toEqual([
      { names: ["helper"], reason: "client-component" },
      { names: ["child"], reason: "client-route-descriptor" },
      { names: ["routes"], reason: "client-route-descriptor" },
    ]);
  });

  test("retains eager indirect route initialization", () => {
    const child = variable("child", call("buildChild"));
    const route = variable("routes", call("makeRoutes", node("ArrayLit", [], [ident("child")])));
    expect(
      serverModuleProjectionOmissions(moduleOf(child, route), [ROUTER_IMPORT]).map((row) => ({
        names: declarationNames(row.declaration),
        reason: row.reason,
      })),
    ).toEqual([{ names: ["routes"], reason: "client-route-descriptor" }]);
  });

  test("retains a component callable that also serves an opaque route role", () => {
    const helper = callable(
      "FuncDecl",
      ["helper"],
      node("Block", [], [node("Return", [], [jsx("App")])]),
    );
    const route = variable(
      "routes",
      call(
        "makeRoutes",
        node(
          "ArrayLit",
          [],
          [
            node(
              "ObjectLit",
              [],
              [prop("component", ident("helper")), prop("preload", ident("helper"))],
            ),
          ],
        ),
      ),
    );
    expect(
      serverModuleProjectionOmissions(moduleOf(helper, route), [ROUTER_IMPORT]).map((row) => ({
        names: declarationNames(row.declaration),
        reason: row.reason,
      })),
    ).toEqual([{ names: ["routes"], reason: "client-route-descriptor" }]);
  });

  test("retains a server-tier function used as a component value", () => {
    const serverComponent = callable(
      "FuncDecl",
      ["serverComponent", "server"],
      node("Block", [], [node("Return", [], [node("StrLit", ["server"])])]),
    );
    const route = variable(
      "routes",
      call(
        "makeRoutes",
        node(
          "ArrayLit",
          [],
          [node("ObjectLit", [], [prop("component", ident("serverComponent"))])],
        ),
      ),
    );
    expect(
      serverModuleProjectionOmissions(moduleOf(serverComponent, route), [ROUTER_IMPORT]).map(
        (row) => declarationNames(row.declaration),
      ),
    ).toEqual([["routes"]]);
  });

  test("retains an indirect descriptor that also serves an opaque route role", () => {
    const child = variable(
      "child",
      node("ObjectLit", [], [prop("path", node("StrLit", ["/child"]))]),
    );
    const route = variable(
      "routes",
      call(
        "makeRoutes",
        node(
          "ArrayLit",
          [],
          [
            node(
              "ObjectLit",
              [],
              [
                prop("children", node("ArrayLit", [], [ident("child")])),
                prop("info", ident("child")),
              ],
            ),
          ],
        ),
      ),
    );
    expect(
      serverModuleProjectionOmissions(moduleOf(child, route), [ROUTER_IMPORT]).map((row) => ({
        names: declarationNames(row.declaration),
        reason: row.reason,
      })),
    ).toEqual([{ names: ["routes"], reason: "client-route-descriptor" }]);
  });

  test("retains a pattern declaration reached through a route entry", () => {
    const pattern = node(
      "VarDecl",
      ["const"],
      [
        node(
          "ObjectPattern",
          [],
          [
            node("PatternProp", ["child"], [ident("child"), node("Missing")]),
            node("PatternProp", ["important"], [ident("important"), node("Missing")]),
          ],
        ),
        node("Missing"),
        node(
          "ObjectLit",
          [],
          [
            prop("child", node("ObjectLit", [], [prop("path", node("StrLit", ["/"]))])),
            prop("important", node("NumLit", ["1"])),
          ],
        ),
      ],
    );
    const route = variable("routes", call("makeRoutes", node("ArrayLit", [], [ident("child")])));
    const server = callable(
      "InlineServerCallableDecl",
      ["inspect"],
      node("Block", [], [node("Return", [], [ident("important")])]),
    );
    expect(
      serverModuleProjectionOmissions(moduleOf(pattern, route, server), [ROUTER_IMPORT]).map(
        (row) => declarationNames(row.declaration),
      ),
    ).toEqual([["routes"]]);
  });

  test("promotes the complete route projection closure when server residue references its root", () => {
    const helper = callable(
      "FuncDecl",
      ["helper"],
      node("Block", [], [node("Return", [], [jsx("App")])]),
    );
    const child = variable("child", node("ObjectLit", [], [prop("component", ident("helper"))]));
    const route = variable("routes", call("makeRoutes", node("ArrayLit", [], [ident("child")])));
    const server = callable(
      "InlineServerCallableDecl",
      ["inspect"],
      node("Block", [], [node("Return", [], [ident("routes")])]),
    );
    expect(
      serverModuleProjectionOmissions(moduleOf(helper, child, route, server), [ROUTER_IMPORT]),
    ).toEqual([]);
  });

  test.each([
    ["eager argument", call("makeRoutes", call("loadRoutes"))],
    [
      "eager member read",
      call("makeRoutes", node("ArrayLit", [], [node("Member", ["routes"], [ident("config")])])),
    ],
    [
      "computed property",
      call(
        "makeRoutes",
        node("ObjectLit", [], [node("ComputedProp", [], [ident("key"), ident("App")])]),
      ),
    ],
    ["spread", call("makeRoutes", node("ArrayLit", [], [node("Spread", [], [ident("routes")])]))],
    ["extra argument", call("makeRoutes", node("ArrayLit"), ident("extra"))],
  ])("retains a Router-shaped declaration with %s", (_label, initializer) => {
    expect(
      serverModuleProjectionOmissions(moduleOf(variable("routes", initializer)), [ROUTER_IMPORT]),
    ).toEqual([]);
  });

  test("requires one unshadowed exact Router import", () => {
    const route = variable("routes", call("makeRoutes", node("ArrayLit")));
    expect(
      serverModuleProjectionOmissions(moduleOf(route), [
        {
          ...ROUTER_IMPORT,
          specifier: "other-router",
        },
      ]),
    ).toEqual([]);
    expect(
      serverModuleProjectionOmissions(
        moduleOf(callable("FuncDecl", ["makeRoutes"], node("Block")), route),
        [ROUTER_IMPORT],
      ),
    ).toEqual([]);
  });

  test("classifies a file page's inert route export, plain or through defineFileRoute", () => {
    const FS_IMPORT: DeclImport = {
      local: "defineFileRoute",
      imported: "defineFileRoute",
      specifier: "@solidjs/router/fs",
    };
    const exported = (declaration: DeclNode): DeclNode =>
      Object.freeze({ ...declaration, exported: true });
    const page = Object.freeze({
      ...node("ComponentDecl", ["Page"], [missing(), missing(), node("Block"), missing()]),
      defaultExport: true,
    });
    const config = node(
      "ObjectLit",
      [],
      [
        prop("preload", ident("load")),
        prop("info", node("ObjectLit", [], [prop("list", node("StrLit", ["post"]))])),
      ],
    );
    const omitted = (...statements: DeclNode[]) =>
      serverModuleProjectionOmissions(moduleOf(...statements), [FS_IMPORT]).map((row) => ({
        names: declarationNames(row.declaration),
        reason: row.reason,
      }));
    expect(omitted(exported(variable("route", config)), page)).toEqual([
      { names: ["route"], reason: "client-route-descriptor" },
      { names: ["Page"], reason: "client-component" },
    ]);
    expect(
      omitted(
        exported(variable("route", call("defineFileRoute", node("StrLit", ["/p"]), config))),
        page,
      ),
    ).toEqual([
      { names: ["route"], reason: "client-route-descriptor" },
      { names: ["Page"], reason: "client-component" },
    ]);
    expect(
      omitted(exported(variable("route", call("defineFileRoute", node("StrLit", ["/p"])))), page),
    ).toEqual([
      { names: ["route"], reason: "client-route-descriptor" },
      { names: ["Page"], reason: "client-component" },
    ]);
    // Not a page module, not exported, or an eager configuration: retained.
    expect(omitted(exported(variable("route", config)))).toEqual([]);
    expect(omitted(variable("route", config), page)).toEqual([
      { names: ["Page"], reason: "client-component" },
    ]);
    expect(
      omitted(
        exported(variable("route", node("ObjectLit", [], [prop("info", call("load"))]))),
        page,
      ),
    ).toEqual([{ names: ["Page"], reason: "client-component" }]);
  });

  test("omits a createRouter table whose options run only Router code, and the rows it names", () => {
    const imports: readonly DeclImport[] = [
      ROUTER_IMPORT,
      { local: "makeRouter", imported: "createRouter", specifier: "@solidjs/router" },
      { local: "intentPreload", imported: "intentPreload", specifier: "@solidjs/router" },
      { local: "fileRoutes", imported: "fileRoutes", specifier: "@solidjs/router/fs" },
    ];
    const inline = node(
      "ObjectLit",
      [],
      [prop("path", node("StrLit", ["/"])), prop("component", callable("Arrow", [], jsx("p")))],
    );
    const table = (routes: DeclNode, ...options: DeclNode[]): DeclNode =>
      variable(
        "Router",
        call("makeRouter", node("ObjectLit", [], [prop("routes", routes), ...options])),
      );
    const server = callable(
      "InlineServerCallableDecl",
      ["ping"],
      node("Block", [], [node("Return", [], [node("NumLit", ["1"])])]),
    );
    const omitted = (...statements: DeclNode[]) =>
      serverModuleProjectionOmissions(moduleOf(...statements, server), imports).map((row) => ({
        names: declarationNames(row.declaration),
        reason: row.reason,
      }));
    // An inline JSX route component in the table, or in a `defineRoutes` const it names.
    expect(
      omitted(table(node("ArrayLit", [], [inline]), prop("preloadLinks", call("intentPreload")))),
    ).toEqual([{ names: ["Router"], reason: "client-route-descriptor" }]);
    expect(
      omitted(
        variable("routes", call("makeRoutes", node("ArrayLit", [], [inline]))),
        table(ident("routes")),
      ),
    ).toEqual([
      { names: ["routes"], reason: "client-route-descriptor" },
      { names: ["Router"], reason: "client-route-descriptor" },
    ]);
    // File pages' `routes: fileRoutes(...)` and an option that runs other code keep the table.
    expect(omitted(table(call("fileRoutes", ident("pageRoutes"))))).toEqual([]);
    expect(omitted(table(node("ArrayLit"), prop("base", call("compute"))))).toEqual([]);
    // Server code that reads the table keeps it, with the rows it names.
    const reader = callable(
      "InlineServerCallableDecl",
      ["inspect"],
      node("Block", [], [node("Return", [], [ident("Router")])]),
    );
    expect(
      omitted(
        variable("routes", call("makeRoutes", node("ArrayLit", [], [inline]))),
        table(ident("routes")),
        reader,
      ),
    ).toEqual([]);
  });

  test("omits a createRouter table whose rows name lazy(() => import(...)), and a lazy const a row names", () => {
    const imports: readonly DeclImport[] = [
      { local: "createRouter", imported: "createRouter", specifier: "@solidjs/router" },
      { local: "lazy", imported: "lazy", specifier: "solid-js" },
    ];
    /** `lazy(() => <body>, ...options)`. */
    const lazy = (body: DeclNode, ...options: DeclNode[]): DeclNode =>
      call("lazy", callable("Arrow", [], body), ...options);
    const load = (specifier: string): DeclNode =>
      node("DynamicImport", [], [node("StrLit", [specifier])]);
    const row = (component: DeclNode): DeclNode =>
      node(
        "ObjectLit",
        [],
        [prop("path", node("StrLit", ["/about"])), prop("component", component)],
      );
    const table = (component: DeclNode): DeclNode =>
      variable(
        "Router",
        call(
          "createRouter",
          node("ObjectLit", [], [prop("routes", node("ArrayLit", [], [row(component)]))]),
        ),
      );
    const server = callable(
      "InlineServerCallableDecl",
      ["ping"],
      node("Block", [], [node("Return", [], [node("NumLit", ["1"])])]),
    );
    const omitted = (statements: readonly DeclNode[], bindings = imports) =>
      serverModuleProjectionOmissions(moduleOf(...statements, server), bindings).map(
        (omission) => ({
          names: declarationNames(omission.declaration),
          reason: omission.reason,
        }),
      );
    const named = node("ObjectLit", [], [prop("export", node("StrLit", ["About"]))]);
    for (const component of [
      lazy(load("./pages/about")),
      lazy(load("./pages/about"), named),
      lazy(load("./pages/about"), node("ObjectLit")),
    ]) {
      expect(omitted([table(component)])).toEqual([
        { names: ["Router"], reason: "client-route-descriptor" },
      ]);
    }
    // The `const About = lazy(...)` a row names is the browser's too.
    expect(
      omitted([variable("About", lazy(load("./pages/about"))), table(ident("About"))]),
    ).toEqual([
      { names: ["About"], reason: "client-component" },
      { names: ["Router"], reason: "client-route-descriptor" },
    ]);
    // Through `as`, too.
    const cast = node("AsExpr", [], [lazy(load("./pages/about")), node("TypeAnn")]);
    expect(omitted([variable("About", cast), table(ident("About"))])).toEqual([
      { names: ["About"], reason: "client-component" },
      { names: ["Router"], reason: "client-route-descriptor" },
    ]);
    // An unread form, a package specifier, or a `lazy` that is not solid-js's keeps the table.
    const then = node(
      "Call",
      [],
      [
        node("Member", ["then"], [load("./pages/about")]),
        missing(),
        callable("Arrow", [], ident("m")),
      ],
    );
    expect(omitted([table(lazy(then))])).toEqual([]);
    expect(omitted([table(lazy(load("some-package")))])).toEqual([]);
    expect(
      omitted(
        [table(lazy(load("./pages/about")))],
        [imports[0]!, { local: "lazy", imported: "lazy", specifier: "./my-lazy" }],
      ),
    ).toEqual([]);
  });

  test("retains a route descriptor referenced by server residue", () => {
    const route = variable("routes", call("makeRoutes", node("ArrayLit")));
    const server = callable(
      "InlineServerCallableDecl",
      ["check"],
      node("Block", [], [node("Return", [], [ident("routes")])]),
    );
    expect(serverModuleProjectionOmissions(moduleOf(route, server), [ROUTER_IMPORT])).toEqual([]);
  });

  test("omits every declaration that creates an element at load, wherever the JSX sits", () => {
    const header = variable("header", jsx("h1"));
    const parts = variable("parts", node("ObjectLit", [], [prop("header", jsx("h1"))]));
    const choice = variable(
      "choice",
      node("Cond", [], [ident("flag"), jsx("b"), node("Fragment")]),
    );
    const render = variable("render", callable("Arrow", [], jsx("b")));
    expect(
      serverModuleProjectionOmissions(moduleOf(header, parts, choice, render), []).map((row) => ({
        names: declarationNames(row.declaration),
        reason: row.reason,
      })),
    ).toEqual([
      { names: ["header"], reason: "client-element" },
      { names: ["parts"], reason: "client-element" },
      { names: ["choice"], reason: "client-element" },
    ]);
  });

  test("finds each server function that depends on a declaration creating an element at load", () => {
    const statement = (expression: DeclNode): DeclNode => node("ExprStmt", [], [expression]);
    const body = (...statements: DeclNode[]): DeclNode => node("Block", [], statements);
    const server = (name: string, ...read: DeclNode[]): DeclNode =>
      callable("FuncDecl", [name, "server"], body(...read.map(statement)));
    const config = variable("config", node("ObjectLit", [], [prop("icon", jsx("b"))]));
    const header = variable("header", jsx("h1"));
    const registry = variable("registry", node("ArrayLit"));
    const reg = callable("FuncDecl", ["reg"], body(statement(call("push", ident("registry")))));
    const registered = variable("registered", call("reg", jsx("b")));
    const labelOf = callable("FuncDecl", ["labelOf"], body(statement(ident("config"))));
    const app = node(
      "ComponentDecl",
      ["App"],
      [missing(), missing(), body(statement(ident("header"))), missing()],
    );
    const module = moduleOf(
      config,
      header,
      registry,
      reg,
      registered,
      labelOf,
      app,
      server("direct", ident("header")),
      server("throughHelper", call("labelOf")),
      server("count", ident("registry")),
      server("unrelated", node("StrLit", ["ok"])),
    );
    expect(
      serverClientElementDependencies(module, serverModuleProjectionOmissions(module, [])),
    ).toEqual([
      { reader: "direct", name: "header", via: "read" },
      { reader: "throughHelper", name: "config", via: "read" },
      { reader: "count", name: "registered", via: "write" },
    ]);
    // A "use server" module's evaluated export is server code too.
    const exported = Object.freeze({
      ...variable("title", callable("Arrow", [], ident("header"))),
      exported: true,
      atoms: Object.freeze(["const", "server-export"]),
    });
    const serverModule = node("Module", ["server-module"], [header, exported]);
    expect(
      serverClientElementDependencies(
        serverModule,
        serverModuleProjectionOmissions(serverModule, []),
      ),
    ).toEqual([{ reader: "title", name: "header", via: "read" }]);
  });

  test("omits a declaration whose initializer reads an omitted element declaration, transitively", () => {
    const statement = (expression: DeclNode): DeclNode => node("ExprStmt", [], [expression]);
    const body = (...statements: DeclNode[]): DeclNode => node("Block", [], statements);
    const server = (name: string, ...read: DeclNode[]): DeclNode =>
      callable("FuncDecl", [name, "server"], body(...read.map(statement)));
    const items = variable("items", node("ArrayLit", [], [jsx("b")]));
    // `const ids = items.map(...)`, `const total = ids.length`, `const viaHelper = idsOf()`.
    const ids = variable(
      "ids",
      node("Call", [], [node("Member", ["map"], [ident("items")]), missing()]),
    );
    const total = variable("total", node("Member", ["length"], [ident("ids")]));
    const idsOf = callable("FuncDecl", ["idsOf"], body(statement(ident("ids"))));
    const viaHelper = variable("viaHelper", call("idsOf"));
    const plain = variable("plain", node("ArrayLit"));
    const registry = variable("registry", node("ArrayLit"));
    const reg = callable("FuncDecl", ["reg"], body(statement(call("push", ident("registry")))));
    const registered = variable("registered", call("reg", ident("ids")));
    const names = (module: DeclNode) =>
      serverModuleProjectionOmissions(module, []).map((row) => ({
        names: declarationNames(row.declaration),
        reason: row.reason,
      }));
    const derived = [items, ids, total, idsOf, viaHelper, plain];
    expect(names(moduleOf(...derived, server("unrelated", ident("plain"))))).toEqual([
      { names: ["items"], reason: "client-element" },
      { names: ["ids"], reason: "client-element" },
      { names: ["total"], reason: "client-element" },
      { names: ["viaHelper"], reason: "client-element" },
    ]);
    // Server code reading a derived declaration, directly, through a helper or through state its
    // load-time call writes, depends on it as on the element declaration itself.
    const module = moduleOf(
      ...derived,
      registry,
      reg,
      registered,
      callable("FuncDecl", ["labelOf"], body(statement(ident("ids")))),
      server("direct", ident("total")),
      server("throughHelper", call("labelOf")),
      server("count", ident("registry")),
    );
    expect(
      serverClientElementDependencies(module, serverModuleProjectionOmissions(module, [])),
    ).toEqual([
      { reader: "direct", name: "total", via: "read" },
      { reader: "throughHelper", name: "ids", via: "read" },
      { reader: "count", name: "registered", via: "write" },
    ]);
    // A "use server" module's evaluated export is server code: it stays and its read refuses.
    const exported = Object.freeze({
      ...variable("title", node("Member", ["length"], [ident("ids")])),
      exported: true,
      atoms: Object.freeze(["const", "server-export"]),
    });
    const serverModule = node("Module", ["server-module"], [items, ids, exported]);
    expect(names(serverModule)).toEqual([
      { names: ["items"], reason: "client-element" },
      { names: ["ids"], reason: "client-element" },
    ]);
    expect(
      serverClientElementDependencies(
        serverModule,
        serverModuleProjectionOmissions(serverModule, []),
      ),
    ).toEqual([{ reader: "title", name: "ids", via: "read" }]);
  });

  test("does not treat a client element reference as a server route dependency", () => {
    const route = variable("routes", call("makeRoutes", node("ArrayLit")));
    const root = variable("root", jsx("Router", ident("routes")));
    expect(
      serverModuleProjectionOmissions(moduleOf(route, root), [ROUTER_IMPORT]).map((row) => ({
        names: declarationNames(row.declaration),
        reason: row.reason,
      })),
    ).toEqual([
      { names: ["routes"], reason: "client-route-descriptor" },
      { names: ["root"], reason: "client-element" },
    ]);
  });

  test("retains dependencies reached through a retained route descriptor", () => {
    const scope = variable("scope", call("makeScope", node("ArrayLit"), node("ArrayLit")));
    const route = variable(
      "routes",
      call(
        "makeRoutes",
        node(
          "ArrayLit",
          [],
          [node("ObjectLit", [], [prop("loader", callable("Arrow", [], ident("scope")))])],
        ),
      ),
    );
    const server = callable(
      "InlineServerCallableDecl",
      ["inspect"],
      node("Block", [], [node("Return", [], [ident("routes")])]),
    );
    expect(
      serverModuleProjectionOmissions(moduleOf(scope, route, server), [ROUTER_IMPORT]),
    ).toEqual([]);
  });
  test("leaves out of a mixed module's server copy the statements no server code depends on", () => {
    const statement = (expression: DeclNode): DeclNode => node("ExprStmt", [], [expression]);
    const body = (...statements: DeclNode[]): DeclNode => node("Block", [], statements);
    const component = node("ComponentDecl", ["App"], [missing(), missing(), body(), missing()]);
    const cache = variable("cache", call("makeCache"));
    const ui = variable("ui", call("makeCache"));
    const bump = callable("FuncDecl", ["bump"], body(statement(call("touch", ident("cache")))));
    const serverRead = Object.freeze({
      ...callable("FuncDecl", ["serverRead", "server"], body(statement(ident("cache")))),
      exported: true,
    });
    const alias = variable("alias", ident("cache"));
    const flags = Object.freeze({ ...variable("flags", call("makeCache")), exported: true });
    const browserOnly = statement(call("addEventListener", ident("ui")));
    const direct = statement(call("touch", ident("cache")));
    const throughAlias = statement(call("touch", ident("alias")));
    const exportedState = statement(call("touch", ident("flags")));
    const globalWrite = statement(
      node(
        "Assign",
        ["="],
        [node("Member", ["__x"], [ident("globalThis")]), node("NumLit", ["5"])],
      ),
    );
    const globalCall = statement(
      node("Call", [], [node("Member", ["addEventListener"], [ident("globalThis")]), missing()]),
    );
    const throughCall = statement(call("bump"));
    const throughImport = statement(call("configure"));
    const transport = statement(call("serverRead"));
    const directive = statement(node("StrLit", ["use interpreter"]));
    const imports: DeclImport[] = [{ local: "configure", imported: "configure", specifier: "pkg" }];
    const statements = [
      directive,
      cache,
      ui,
      bump,
      serverRead,
      alias,
      flags,
      browserOnly,
      direct,
      throughAlias,
      exportedState,
      globalWrite,
      globalCall,
      throughCall,
      throughImport,
      transport,
    ];
    const left = (module: DeclNode) =>
      serverModuleProjectionOmissions(module, imports)
        .filter((row) => row.reason === "client-statement")
        .map((row) => row.declaration);

    expect(left(moduleOf(component, ...statements))).toEqual([browserOnly, globalCall, transport]);
    // Without client code the module is not mixed, and a "use server" module runs only on the
    // server: each keeps every statement.
    expect(left(moduleOf(...statements))).toEqual([]);
    expect(left(node("Module", ["server-module"], [component, ...statements]))).toEqual([]);
  });
  test("finds the statements of a module the server does not load that change server state", () => {
    const statement = (expression: DeclNode): DeclNode => node("ExprStmt", [], [expression]);
    const body = (...statements: DeclNode[]): DeclNode => node("Block", [], statements);
    const component = node("ComponentDecl", ["Writer"], [missing(), missing(), body(), missing()]);
    const init = callable("FuncDecl", ["init"], body(statement(call("setShared", ident("5")))));
    const direct = statement(call("setShared"));
    const throughCall = statement(call("init"));
    const global = (target: DeclNode) =>
      statement(node("Assign", ["="], [target, node("NumLit", ["5"])]));
    const globalWrite = global(node("Member", ["__x"], [ident("globalThis")]));
    const globalIndexWrite = global(
      node("Index", [], [node("AsExpr", [], [ident("globalThis"), missing()]), ident("key")]),
    );
    const defineOnGlobal = statement(
      node(
        "Call",
        [],
        [node("Member", ["defineProperty"], [ident("Object")]), missing(), ident("globalThis")],
      ),
    );
    const writeGlobal = callable("FuncDecl", ["writeGlobal"], body(globalWrite));
    const throughWriter = statement(call("writeGlobal"));
    const globalCall = statement(
      node("Call", [], [node("Member", ["addEventListener"], [ident("globalThis")]), missing()]),
    );
    const globalRead = statement(call("touch", ident("globalThis")));
    const browserOnly = statement(call("addEventListener", ident("theme")));
    const imports: DeclImport[] = [
      { local: "setShared", imported: "setShared", specifier: "./shared" },
      { local: "theme", imported: "theme", specifier: "./theme" },
    ];
    const resolved: string[] = [];
    expect(
      unloadedServerStatements(
        moduleOf(
          component,
          init,
          writeGlobal,
          direct,
          throughCall,
          globalWrite,
          globalIndexWrite,
          defineOnGlobal,
          throughWriter,
          globalCall,
          globalRead,
          browserOnly,
        ),
        [...imports, { local: "unused", imported: "unused", specifier: "./unused" }],
        (binding) => {
          resolved.push(binding.local);
          return binding.specifier === "./shared";
        },
      ),
    ).toEqual([direct, throughCall, globalWrite, globalIndexWrite, defineOnGlobal, throughWriter]);
    // Only the imports some statement names are resolved.
    expect(resolved.sort()).toEqual(["setShared", "theme"]);
  });
});

function declarationNames(declaration: DeclNode): readonly string[] {
  if (declaration.kind === "VarDecl") return [declaration.children[0]?.atoms[0] ?? ""];
  return declaration.atoms[0] === undefined ? [] : [declaration.atoms[0]];
}
