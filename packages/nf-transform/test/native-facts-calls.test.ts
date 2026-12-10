/**
 * Native facts group c (docs/specs/nf-ir.md#native-facts): calls, argument
 * sites, server functions, action members, directives and server roots, derived from NF. Also
 * carries the call and server-function cases of the deleted analyzer's tests
 * (`daemon/test/native-source-facts.test.ts`, `native-solid-data-operations.test.ts`) on the forms
 * NF admits.
 */
import { nodeAtPath } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import { nativeFactsViewV1, type NativeFactsViewV1 } from "../src/native-facts";
import { normalizeProjectModules } from "./solid-source";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

async function project(files: Readonly<Record<string, string>>): Promise<NativeFactsViewV1> {
  const normalized = await normalizeProjectModules(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
  );
  return nativeFactsViewV1({
    files: normalized.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
  });
}

const SERVER = [
  '"use server";',
  'export async function load(): Promise<string> { return "x"; }',
  "export async function save(value: string): Promise<string> { return value; }",
  "",
].join("\n");

describe("native calls", () => {
  test("query keys: literal, static constant through an import, dynamic", async () => {
    const view = await project({
      "app/server.ts": SERVER,
      "app/keys.ts": 'export const KEY = "shared";\n',
      "app/data.ts": [
        'import { query } from "@solidjs/router";',
        'import { load } from "./server";',
        'import { KEY } from "./keys";',
        'export const a = query(load, "a");',
        "export const b = query(load, KEY);",
        "export function make(key: string) { return query(load, key); }",
        "",
      ].join("\n"),
    });
    expect(
      view
        .calls("app/data.ts")
        .map((call) => (call.native?.kind === "query" ? call.native.queryKey : undefined)),
    ).toEqual([
      { kind: "literal", value: "a" },
      { kind: "static-constant", value: "shared", constant: "KEY" },
      { kind: "dynamic" },
    ]);
    // Only the two declarations' calls are their initializers.
    expect(view.calls("app/data.ts").map((call) => call.native?.declaration)).toEqual([
      true,
      true,
      false,
    ]);
    expect(view.reads("app/data.ts")).toEqual(new Set(["app/server.ts", "app/keys.ts"]));
  });

  test("direct calls: a function, a const arrow and an optional call are direct; a let-bound function is not", async () => {
    const view = await project({
      "app/main.ts": [
        "function plain(): number { return 1; }",
        "const arrow = (): number => 2;",
        "let later = (): number => 3;",
        "export function run(maybe: boolean) {",
        "  later = arrow;",
        "  return plain() + arrow() + later() + (maybe ? plain?.() ?? 0 : 0);",
        "}",
        "",
      ].join("\n"),
    });
    const calls = view.calls("app/main.ts");
    expect(calls.map((call) => call.edge?.kind)).toEqual([
      "direct-call",
      "direct-call",
      "direct-call",
    ]);
    expect(calls.map((call) => call.edge!.target)).toMatchObject([
      { kind: "decl", key: { localName: "plain" } },
      { kind: "decl", key: { localName: "arrow" } },
      { kind: "decl", key: { localName: "plain" } },
    ]);
    expect(nodeAtPath(view.moduleAt("app/main.ts")!, calls[2]!.occurrence)?.kind).toBe(
      "OptionalChain",
    );
    expect(calls.map((call) => call.returned)).toEqual([true, true, true]);
  });

  test("action members, called and not, on a declaration and on an inline action call", async () => {
    const view = await project({
      "app/server.ts": SERVER,
      "app/main.ts": [
        'import { action } from "@solidjs/router";',
        'import { save } from "./server";',
        "export const store = action(save);",
        'export const bound = store.with("a");',
        "export const hook = store.onSubmit;",
        'export const inline = action(save).with("b");',
        "",
      ].join("\n"),
    });
    const members = view.actionMembers("app/main.ts");
    expect(members.map((member) => [member.member, member.target])).toEqual([
      [
        "with",
        { kind: "decl", key: { modulePath: "app/main.ts", localName: "store" }, within: [] },
      ],
      [
        "onSubmit",
        { kind: "decl", key: { modulePath: "app/main.ts", localName: "store" }, within: [] },
      ],
      [
        "with",
        expect.objectContaining({
          kind: "decl",
          key: { modulePath: "app/main.ts", localName: "inline" },
        }),
      ],
    ]);
    expect(
      members.map((member) => nodeAtPath(view.moduleAt("app/main.ts")!, member.occurrence)?.kind),
    ).toEqual(["Call", "Member", "Call"]);
  });

  test("action members inside optional chains, called and not, recorded at their call as for plain members", async () => {
    const view = await project({
      "app/server.ts": SERVER,
      "app/main.ts": [
        'import { action } from "@solidjs/router";',
        'import { save } from "./server";',
        "export const store = action(save);",
        'export const optionalCall = store.with?.("a");',
        'export const optionalMember = store?.with("b");',
        "export const uncalled = store?.onSubmit;",
        'export const nested = store?.with("c").onSettled(() => {});',
        'export function inline() { return action(save).with?.("d"); }',
        'export const notAction = save?.with("e");',
        "",
      ].join("\n"),
    });
    const module = view.moduleAt("app/main.ts")!;
    const store = {
      kind: "decl",
      key: { modulePath: "app/main.ts", localName: "store" },
      within: [],
    };
    const members = view.actionMembers("app/main.ts");
    expect(members.map((member) => [member.member, member.target])).toEqual([
      ["with", store],
      ["with", store],
      ["onSubmit", store],
      ["onSettled", store],
      ["with", store],
      [
        "with",
        expect.objectContaining({
          kind: "decl",
          key: { modulePath: "app/main.ts", localName: "inline" },
        }),
      ],
    ]);
    expect(members[5]!.target).toEqual(
      view.targetAt("app/main.ts", [...members[5]!.occurrence, 1]),
    );
    // A member call ending its chain is the chain; an inner one is its `ChainCall` segment, as for view calls.
    expect(members.map((member) => nodeAtPath(module, member.occurrence)?.kind)).toEqual([
      "OptionalChain",
      "OptionalChain",
      "OptionalChain",
      "OptionalChain",
      "ChainCall",
      "OptionalChain",
    ]);
  });
  test("classification follows resolved identity: aliased imports, action consumers, unmanaged reactive calls", async () => {
    const view = await project({
      "app/actions.ts": [
        'import { action } from "@solidjs/router";',
        'export async function save(id: string): Promise<string> { "use server"; return id; }',
        "export const saveAction = action(save);",
        "",
      ].join("\n"),
      "app/main.ts": [
        'import { query as cached, useAction, useSubmissions } from "@solidjs/router";',
        'import { action as solidAction, createMemo as memo, createOptimistic as opt, createOptimisticStore, createProjection } from "solid-js";',
        'import { saveAction } from "./actions";',
        'export async function load(id: string): Promise<string> { "use server"; return id; }',
        'export const todos = cached(load, "todos");',
        "export const local = solidAction(async () => 1);",
        "export function setup() {",
        "  const run = useAction(saveAction);",
        "  const submissions = useSubmissions(saveAction);",
        '  const rows = memo(() => todos("x"));',
        "  const projected = createProjection(() => 1, []);",
        "  const optimistic = opt((value: number) => value);",
        "  const store = createOptimisticStore(() => ({ n: 1 }));",
        '  saveAction.with("p").onSubmit(() => {}).onSettled(() => {});',
        "  return [run, submissions, rows, projected, optimistic, store];",
        "}",
        "",
      ].join("\n"),
    });
    const calls = view.calls("app/main.ts");
    expect(
      calls.map((call) => [
        call.native?.kind ?? null,
        call.native?.package ?? null,
        call.native?.export ?? null,
        call.edge?.kind ?? null,
      ]),
    ).toEqual([
      ["query", "@solidjs/router", "query", null],
      ["native", "solid-js", "action", null],
      ["native", "@solidjs/router", "useAction", null],
      ["native", "@solidjs/router", "useSubmissions", null],
      ["unmanaged", "solid-js", "createMemo", null],
      [null, null, null, "query-read"],
      ["unmanaged", "solid-js", "createProjection", null],
      ["unmanaged", "solid-js", "createOptimistic", null],
      ["unmanaged", "solid-js", "createOptimisticStore", null],
    ]);
    // Only a Router query carries a key.
    expect(
      calls
        .filter((call) => call.native !== null && "queryKey" in call.native)
        .map((call) => call.native!.export),
    ).toEqual(["query"]);
    const saveAction = {
      kind: "decl",
      key: { modulePath: "app/actions.ts", localName: "saveAction" },
      within: [],
    };
    expect(view.argumentSites("app/main.ts").map((site) => [site.role, site.target])).toEqual([
      [
        "server-callable",
        { kind: "decl", key: { modulePath: "app/main.ts", localName: "load" }, within: [] },
      ],
      ["action", saveAction],
      ["action", saveAction],
      [
        "query-argument",
        { kind: "decl", key: { modulePath: "app/main.ts", localName: "todos" }, within: [] },
      ],
    ]);
    // A chain of members reads through `.with(...)` to the imported action.
    expect(
      view.actionMembers("app/main.ts").map((member) => [member.member, member.target]),
    ).toEqual([
      ["onSettled", saveAction],
      ["onSubmit", saveAction],
      ["with", saveAction],
    ]);
  });

  // An unbound `query` read refuses as unbound before any call is classified (#1243).
  test("shadowed and hoisted-before-use lookalikes are no query calls", async () => {
    const signature = "(fn: unknown, key: string) => unknown";
    const view = await project({
      "app/main.ts": [
        'import { query } from "@solidjs/router";',
        'export async function load(): Promise<string> { "use server"; return "ok"; }',
        'export const admitted = query(load, "admitted");',
        'export function local() { const query = (fn: unknown, key: string) => fn; return query(load, "local"); }',
        'export function tdz() { query(load, "tdz"); const query = () => 0; }',
        'export function block() { { query(load, "block"); let query = () => 0; } }',
        `export function param(query: ${signature}) { return query(load, "param"); }`,
        `export function destructure({ query }: { query: ${signature} }) { return query(load, "destructure"); }`,
        'export function loop() { for (let query = (fn: unknown, key: string) => fn; false;) query(load, "loop"); }',
        "export function caught() { try { return 1; } catch (query) { return query; } }",
        `export const object = { method(query: ${signature}) { return query(load, "method"); } };`,
        "",
      ].join("\n"),
    });
    expect(
      view
        .calls("app/main.ts")
        .filter((call) => call.native !== null)
        .map((call) => call.native),
    ).toEqual([
      expect.objectContaining({ kind: "query", queryKey: { kind: "literal", value: "admitted" } }),
    ]);
  });

  test("query reads in parameter defaults, destructuring defaults and for-of heads", async () => {
    const view = await project({
      "app/main.ts": [
        'import { query } from "@solidjs/router";',
        'export async function load(): Promise<string[]> { "use server"; return []; }',
        'export const todos = query(load, "todos");',
        "export function parameter(value = todos()) { return value; }",
        "export function destructured({ value = todos() } = {}) { return value; }",
        "export function loop() { for (const value of todos()) console.log(value); }",
        "",
      ].join("\n"),
    });
    expect(
      view
        .calls("app/main.ts")
        .filter((call) => call.edge?.kind === "query-read")
        .map((call) => call.owner),
    ).toEqual([[3], [4], [5]]);
  });

  test("a query key constant through a re-export hop is static; an alias cycle is dynamic", async () => {
    const view = await project({
      "app/server.ts": SERVER,
      "app/base.ts":
        'export const BASE = "todos";\nexport const LEFT: string = RIGHT;\nexport const RIGHT: string = LEFT;\n',
      "app/keys.ts": 'export { BASE, LEFT } from "./base";\n',
      "app/data.ts": [
        'import { query } from "@solidjs/router";',
        'import { load } from "./server";',
        'import { BASE, LEFT } from "./keys";',
        "export const stable = query(load, BASE);",
        "export const cyclic = query(load, LEFT);",
        "",
      ].join("\n"),
    });
    expect(
      view
        .calls("app/data.ts")
        .map((call) => (call.native?.kind === "query" ? call.native.queryKey : undefined)),
    ).toEqual([{ kind: "static-constant", value: "todos", constant: "BASE" }, { kind: "dynamic" }]);
  });

  test("a query key constant is static through `as` and `!` on its initializer and on an alias", async () => {
    const view = await project({
      "app/server.ts": SERVER,
      "app/keys.ts": 'export const SHARED = "shared" as const;\n',
      "app/data.ts": [
        'import { query } from "@solidjs/router";',
        'import { load } from "./server";',
        'import { SHARED } from "./keys";',
        'const CAST = "cast" as string;',
        'const NON_NULL = "nn"!;',
        "const ALIAS = CAST as string;",
        'let mutable = "let";',
        "export const cast = query(load, CAST);",
        "export const nonNull = query(load, NON_NULL);",
        "export const alias = query(load, ALIAS);",
        "export const imported = query(load, SHARED as string);",
        "export const notConst = query(load, mutable);",
        "",
      ].join("\n"),
    });
    expect(
      view
        .calls("app/data.ts")
        .map((call) => (call.native?.kind === "query" ? call.native.queryKey : undefined)),
    ).toEqual([
      { kind: "static-constant", value: "cast", constant: "CAST" },
      { kind: "static-constant", value: "nn", constant: "NON_NULL" },
      { kind: "static-constant", value: "cast", constant: "ALIAS" },
      { kind: "static-constant", value: "shared", constant: "SHARED" },
      { kind: "dynamic" },
    ]);
    expect(view.reads("app/data.ts").has("app/keys.ts")).toBe(true);
  });
});

describe("file-pages router root", () => {
  test("createRouter is native over a file-pages root and over an explicit table", async () => {
    const view = await project({
      "app/files.ts": [
        'import { createRouter } from "@solidjs/router";',
        'import { fileRoutes } from "@solidjs/router/fs";',
        'import { pageRoutes } from "virtual:file-routes";',
        "export const Router = createRouter({ routes: fileRoutes(pageRoutes) });",
        "",
      ].join("\n"),
      "app/explicit.tsx": [
        'import { createRouter, defineRoutes } from "@solidjs/router";',
        "function Home() { return <main />; }",
        'const routes = defineRoutes([{ path: "/", component: Home }]);',
        "export const Router = createRouter({ routes });",
        "",
      ].join("\n"),
    });
    const routerCalls = (path: string) =>
      view
        .calls(path)
        .filter((call) => call.native?.kind === "native" && call.native.export === "createRouter");
    for (const path of ["app/files.ts", "app/explicit.tsx"]) {
      expect(routerCalls(path)).toHaveLength(1);
      expect(routerCalls(path)[0]!.native).toMatchObject({
        kind: "native",
        package: "@solidjs/router",
        export: "createRouter",
      });
    }
  });
});

describe("server functions and roots", () => {
  test("a server-export const is the source NF names: its row is used and it is the query root", async () => {
    const view = await project({
      "app/visits.ts": [
        '"use server";',
        "async function readVisits(): Promise<string[]> { return []; }",
        "export const listVisits: () => Promise<string[]> = readVisits;",
        "",
      ].join("\n"),
      "app/app.ts": [
        'import { query } from "@solidjs/router";',
        'import { listVisits } from "./visits";',
        'export const visits = query(listVisits, "visits");',
        "",
      ].join("\n"),
    });
    expect(view.argumentSites("app/app.ts")).toEqual([
      expect.objectContaining({
        index: 0,
        role: "server-callable",
        target: {
          kind: "decl",
          key: { modulePath: "app/visits.ts", localName: "listVisits" },
          within: [],
        },
      }),
    ]);
    expect(view.serverFunctions("app/visits.ts")).toEqual([
      { occurrence: [1], form: "named", name: "listVisits", usedByNativeCall: true },
    ]);
    expect(view.serverRoots().query.map((root) => root.key)).toEqual([
      { modulePath: "app/visits.ts", localName: "listVisits" },
    ]);
  });

  test("an inline GET names its argument; an inline server function argument has no name", async () => {
    const view = await project({
      "app/server.ts": SERVER,
      "app/app.tsx": [
        'import { action, query } from "@solidjs/router";',
        'import { GET } from "@solidjs/web/server-functions";',
        'import { load } from "./server";',
        'export const item = query(GET(load), "item");',
        "export const record = action(async (value: string) => {",
        '  "use server";',
        "  return value;",
        "});",
        "",
      ].join("\n"),
    });
    const sites = view.argumentSites("app/app.tsx");
    expect(sites.map((site) => [site.role, site.target.kind])).toEqual([
      ["server-callable", "decl"],
      ["server-callable", "decl"],
    ]);
    expect(sites[0]!.target).toEqual({
      kind: "decl",
      key: { modulePath: "app/server.ts", localName: "load" },
      within: [],
    });
    expect(view.serverFunctions("app/app.tsx")).toEqual([
      expect.objectContaining({ form: "inline", name: null, usedByNativeCall: true }),
    ]);
    expect(
      view.serverFunctions("app/server.ts").map((row) => [row.name, row.usedByNativeCall]),
    ).toEqual([
      ["load", true],
      ["save", false],
    ]);
    // Roots name only named server functions: the inline one is no root.
    expect(view.serverRoots().query.map((root) => root.key.localName)).toEqual(["load"]);
    expect(view.serverRoots().invocation).toEqual([]);
  });

  test("direct calls root a server function only from client code", async () => {
    const view = await project({
      "app/server.ts": `${SERVER}export async function both(): Promise<string> { return save(await load()); }\n`,
      "app/client.ts": [
        'import { save } from "./server";',
        'export async function submit(): Promise<string> { return save("x"); }',
        "",
      ].join("\n"),
    });
    // The server module's own calls of load and save root nothing; the client's call of save does.
    expect(
      view.serverRoots().invocation.map((root) => [root.key.localName, root.use.path]),
    ).toEqual([["save", "app/client.ts"]]);
    expect(view.calls("app/server.ts").map((call) => call.edge?.kind)).toEqual([
      "direct-call",
      "direct-call",
    ]);
  });

  test("a const-bound inline server function is its action declaration's value through an alias; a query alias or a shadowing parameter is no site", async () => {
    const path = "app/source.tsx";
    const view = await project({
      [path]: [
        'import { action, query } from "@solidjs/router";',
        'const echo = async (value: string): Promise<string> => { "use server"; return value; };',
        'export const send = action(echo, "echo");',
        "const alias = echo;",
        'export const aliased = action(alias, "alias");',
        'export const read = query(alias, "read");',
        'export function shadow(echo: () => Promise<string>) { return action(echo, "shadow"); }',
        "",
      ].join("\n"),
    });
    expect(view.calls(path).map((call) => call.native?.export)).toEqual([
      "action",
      "action",
      "query",
      "action",
    ]);
    const [row] = view.serverFunctions(path);
    expect(row).toMatchObject({ form: "inline", name: "echo", usedByNativeCall: true });
    expect(nodeAtPath(view.moduleAt(path)!, row!.occurrence)?.kind).toBe("InlineServerFunction");
    // The direct and the aliased source name the server function's own declaration.
    const target = { kind: "decl", key: { modulePath: path, localName: "echo" }, within: [] };
    expect(view.argumentSites(path)).toEqual(
      [0, 1].map((index) =>
        expect.objectContaining({
          call: view.calls(path)[index]!.occurrence,
          role: "server-callable",
          target,
        }),
      ),
    );
    expect(view.targetAt(path, row!.occurrence)).toEqual(view.argumentSites(path)[0]!.target);
  });

  test("a component-local server function is inline and roots nothing", async () => {
    const view = await project({
      "src/App.tsx": [
        "function List() {",
        '  const load = async () => { "use server"; return 1; };',
        "  return <button onClick={() => load()}>Load</button>;",
        "}",
        "export function App() { return <List />; }",
        "",
      ].join("\n"),
    });
    expect(view.serverFunctions("src/App.tsx")).toEqual([
      expect.objectContaining({ form: "inline", name: "load", usedByNativeCall: false }),
    ]);
    expect(view.serverRoots()).toMatchObject({ invocation: [], query: [] });
  });

  test("directives: a module prologue and a function body; a server module's private helper is no server function", async () => {
    const view = await project({
      "app/server.ts": [
        '"use server";',
        "async function privateHelper(): Promise<number> { return 1; }",
        "export async function published(): Promise<number> { return privateHelper(); }",
        "export const arrow = async (): Promise<number> => 2;",
        "",
      ].join("\n"),
      "app/named.ts":
        'export async function saveOne(id: string): Promise<string> {\n  "use server";\n  return id;\n}\n',
    });
    expect(view.directives("app/server.ts")).toEqual([{ owner: [], placement: "module" }]);
    expect(view.directives("app/named.ts")).toEqual([{ owner: [0], placement: "function-body" }]);
    expect(view.serverFunctions("app/server.ts").map((row) => [row.form, row.name])).toEqual([
      ["named", "published"],
      ["named", "arrow"],
    ]);
    expect(view.serverFunctions("app/named.ts").map((row) => [row.form, row.name])).toEqual([
      ["named", "saveOne"],
    ]);
  });
});
