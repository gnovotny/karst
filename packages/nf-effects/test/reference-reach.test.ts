import { normalizeProjectModules } from "@karst/nf-transform";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { describe, expect, it } from "vitest";

import {
  analyzeReferenceReach,
  deriveModuleReferenceMentions,
  moduleReferenceMentions,
  type ReferenceReachFile,
} from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const ACT = 'export async function act() { "use server"; return 1; }';

const project = async (sources: Readonly<Record<string, string>>): Promise<ReferenceReachFile[]> =>
  (
    await normalizeProjectModules(
      Object.entries(sources).map(([path, source]) => ({ path, source })),
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsServerTierSpecifier: () => true },
    )
  ).files.map((file) => ({ path: file.path, module: file.nf, imports: file.imports }));

const reachOf = (files: readonly ReferenceReachFile[], modulePath: string, localName: string) =>
  analyzeReferenceReach({ files, roots: [{ modulePath, localName }] })[0]!;

const reachedNames = (closure: ReturnType<typeof reachOf>): string[] =>
  closure.reachedDeclarations.map((row) => `${row.modulePath}#${row.localName}`);

/** The reach of `add` in one module holding `act`, `declarations` and `add`. */
const reachOfAdd = async (declarations: string, body: string) => {
  const module = await normalizeSource(
    [ACT, declarations, `export async function add() { "use server"; ${body} }`, ""].join("\n"),
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  return reachOf([{ path: "app/main.ts", module, imports: [] }], "app/main.ts", "add");
};

describe("reference reach", () => {
  describe("every lost-edge form reaches the function it hides", () => {
    it.each([
      ["const arrow", "const helper = () => act();", "return helper();"],
      ["alias", "const helper = act;", "return helper();"],
      ["object", "const handlers = { run: () => act() };", "return handlers.run();"],
      ["array", "const handlers = [() => act()];", "return handlers[0]!();"],
      [
        "wrap",
        "const wrap = (fn: () => unknown) => fn;\nconst remember = wrap(() => act());",
        "return remember();",
      ],
      ["bind", "const bound = act.bind(null);", "return bound();"],
      ["factory", "const make = () => () => act();\nconst made = make();", "return made();"],
      [
        "conditional",
        "const noop = async () => 0;\nconst pick = (flag: boolean) => (flag ? act : noop);",
        "return pick(true)();",
      ],
      [
        "let",
        "let current = async () => 0;\nexport function choose() { current = act; }",
        "return current();",
      ],
      ["Map", 'const handlers = new Map([["a", act]]);', 'return handlers.get("a")!();'],
      [
        "callback",
        "const each = (fn: () => unknown) => fn();\nconst go = () => each(() => act());",
        "return go();",
      ],
      [
        "Promise executor",
        "const later = () => new Promise((resolve) => resolve(act()));",
        "return later();",
      ],
      [
        "holder written by another function",
        'const registry = new Map<string, () => unknown>();\nexport function fill() { registry.set("a", act); }',
        'return registry.get("a")!();',
      ],
    ])("%s", async (_form, declarations, body) => {
      const closure = await reachOfAdd(declarations, body);
      expect(reachedNames(closure)[0]).toBe("app/main.ts#add");
      expect(reachedNames(closure)).toContain("app/main.ts#act");
    });

    it("a holder exported and written from another module", async () => {
      const registry = {
        "app/registry.ts": [
          "export const registry = new Map<string, () => unknown>();",
          'export async function add() { "use server"; return registry.get("a")!(); }',
          "",
        ].join("\n"),
        "app/act.ts": `${ACT}\n`,
      };
      const before = await project(registry);
      expect(reachedNames(reachOf(before, "app/registry.ts", "add"))).not.toContain(
        "app/act.ts#act",
      );

      // A new module that writes into the holder changes the root's reach, though the root
      // reads neither the new module nor `act`.
      const after = await project({
        ...registry,
        "app/fill.ts": [
          'import { registry } from "./registry";',
          'import { act } from "./act";',
          'registry.set("a", act);',
          "",
        ].join("\n"),
      });
      const closure = reachOf(after, "app/registry.ts", "add");
      expect(reachedNames(closure)).toContain("app/act.ts#act");
      expect(closure.reachedStatements.map((row) => row.modulePath)).toEqual(["app/fill.ts"]);
    });
  });

  describe("a holder the root reads only through its properties", () => {
    it("the global object, written in one module and read in another", async () => {
      const files = await project({
        "app/act.ts": `${ACT}\n`,
        "app/install.ts": [
          'import { act } from "./act";',
          "export function install() { (globalThis as any).x = act; }",
          "",
        ].join("\n"),
        "app/main.ts": [
          'export async function add() { "use server"; return (globalThis as any).x(); }',
          "",
        ].join("\n"),
      });
      expect(reachedNames(reachOf(files, "app/main.ts", "add"))).toContain("app/act.ts#act");
    });

    it.each([
      [
        "a property write on a function",
        "f",
        "export function f() {}",
        "(f as any).handler()",
        "(f as any).handler = act;",
      ],
      [
        "a static write on a class",
        "C",
        "export class C { static slot: () => unknown = () => 0; }",
        "C.slot()",
        "C.slot = act;",
      ],
      // A destructuring assignment's member leaf writes its base; a default is a value it stores.
      [
        "a property write on a function through an array pattern",
        "f",
        "export function f() {}",
        "(f as any).handler()",
        "[(f as any).handler] = [act];",
      ],
      [
        "a static write on a class through an object pattern default",
        "C",
        "export class C { static slot: () => unknown = () => 0; }",
        "C.slot()",
        "({ k: C.slot = act } = {});",
      ],
      [
        "Object.assign onto a function",
        "f",
        "export function f() {}",
        "(f as any).act()",
        "Object.assign(f, { act });",
      ],
    ])("%s, from another module", async (_form, name, declaration, read, write) => {
      const base = {
        "app/act.ts": `${ACT}\n`,
        "app/registry.ts": [
          declaration,
          `export async function add() { "use server"; return ${read}; }`,
          "",
        ].join("\n"),
      };
      const before = await project(base);
      expect(reachedNames(reachOf(before, "app/registry.ts", "add"))).not.toContain(
        "app/act.ts#act",
      );
      // The write makes the declaration a holder, though the root's own modules are unchanged.
      const after = await project({
        ...base,
        "app/fill.ts": [
          `import { ${name} } from "./registry";`,
          'import { act } from "./act";',
          `export function fill() { ${write} }`,
          "",
        ].join("\n"),
      });
      const closure = reachOf(after, "app/registry.ts", "add");
      expect(reachedNames(closure)).toContain("app/fill.ts#fill");
      expect(reachedNames(closure)).toContain("app/act.ts#act");
    });
  });

  describe("a holder written through a function, a class or an alias", () => {
    const ROOT = (imports: string, body: string) =>
      `${imports}\nexport async function add() { "use server"; ${body} }\n`;
    const REGISTRY = [
      "const registry = new Map<string, () => unknown>();",
      "export function register(k: string, f: () => unknown) { registry.set(k, f); }",
      "export function lookup(k: string) { return registry.get(k)!; }",
    ].join("\n");
    const HOST = "export function host() { return 0; }";
    const hostWrite = (write: string): Record<string, string> => ({
      "app/host.ts": `${HOST}\n`,
      "app/setup.ts": `import { host } from "./host";\nimport { act } from "./act";\n${write}\n`,
      "app/main.ts": ROOT('import { host } from "./host";', "return (host as any).handler();"),
    });

    it.each<[string, Record<string, string>]>([
      [
        "a registration helper in another module",
        {
          "app/registry.ts": `${REGISTRY}\n`,
          "app/setup.ts":
            'import { register } from "./registry";\nimport { act } from "./act";\nregister("a", act);\n',
          "app/main.ts": ROOT('import { lookup } from "./registry";', 'return lookup("a")();'),
        },
      ],
      [
        "a registration helper in the root's module",
        {
          "app/main.ts": [
            'import { act } from "./act";',
            REGISTRY,
            'register("a", act);',
            ROOT("", 'return lookup("a")();'),
          ].join("\n"),
        },
      ],
      [
        "a function that returns the holder",
        {
          "app/registry.ts":
            "const registry = new Map<string, () => unknown>();\nexport function getRegistry() { return registry; }\n",
          "app/setup.ts":
            'import { getRegistry } from "./registry";\nimport { act } from "./act";\ngetRegistry().set("a", act);\n',
          "app/main.ts": ROOT(
            'import { getRegistry } from "./registry";',
            'return getRegistry().get("a")!();',
          ),
        },
      ],
      [
        "a class static array",
        {
          "app/reg.ts": "export class Reg { static fns: Array<() => unknown> = []; }\n",
          "app/setup.ts":
            'import { Reg } from "./reg";\nimport { act } from "./act";\nReg.fns.push(act);\n',
          "app/main.ts": ROOT('import { Reg } from "./reg";', "return Reg.fns[0]!();"),
        },
      ],
      [
        "a class static method that stores its argument",
        {
          "app/reg.ts":
            "export class Reg { static fn: (() => unknown) | undefined; static set(f: () => unknown) { this.fn = f; } }\n",
          "app/setup.ts":
            'import { Reg } from "./reg";\nimport { act } from "./act";\nReg.set(act);\n',
          "app/main.ts": ROOT('import { Reg } from "./reg";', "return Reg.fn!();"),
        },
      ],
      ["an alias, then a write", hostWrite("const alias: any = host;\nalias.handler = act;")],
      [
        "a local alias, then a write",
        hostWrite("export function go() { const h: any = host; h.handler = act; }"),
      ],
      [
        "a write through a parameter",
        {
          ...hostWrite('import { install } from "./install";\ninstall(host, act);'),
          "app/install.ts":
            "export function install(target: any, f: () => unknown) { target.handler = f; }\n",
        },
      ],
      ["Reflect.set", hostWrite('Reflect.set(host, "handler", act);')],
      ["Object.setPrototypeOf", hostWrite("Object.setPrototypeOf(host, { handler: act });")],
      [
        "a member write on an unbound global",
        {
          "app/setup.ts": 'import { act } from "./act";\n(Symbol as any).handler = act;\n',
          "app/main.ts": ROOT("", "return (Symbol as any).handler();"),
        },
      ],
    ])("%s", async (_form, sources) => {
      const files = await project({ "app/act.ts": `${ACT}\n`, ...sources });
      expect(reachedNames(reachOf(files, "app/main.ts", "add"))).toContain("app/act.ts#act");
    });

    it("a lookup called with a literal argument does not reach its other callers", async () => {
      const files = await project({
        "app/registry.ts": `${REGISTRY}\n`,
        "app/a.ts": [
          'import { lookup } from "./registry";',
          "function helperA() { return 1; }",
          'export async function opA() { "use server"; lookup("a"); return helperA(); }',
          "",
        ].join("\n"),
        "app/b.ts": [
          'import { lookup } from "./registry";',
          "function helperB() { return 2; }",
          'export async function opB() { "use server"; lookup("b"); return helperB(); }',
          "",
        ].join("\n"),
      });
      expect(reachedNames(reachOf(files, "app/a.ts", "opA"))).not.toContain("app/b.ts#helperB");
    });

    it("a function that reassigns its own parameter does not connect its callers", async () => {
      const op = (name: string, helper: string) =>
        [
          'import { normalize } from "./normalize";',
          `function ${helper}() { return 1; }`,
          `export async function ${name}(input: object) { "use server"; normalize(input); return ${helper}(); }`,
          "",
        ].join("\n");
      const files = await project({
        "app/normalize.ts":
          "export function normalize(options: object) { options = { ...options }; return options; }\n",
        "app/a.ts": op("opA", "helperA"),
        "app/b.ts": op("opB", "helperB"),
      });
      expect(reachedNames(reachOf(files, "app/a.ts", "opA"))).not.toContain("app/b.ts#helperB");
    });

    it("a member write on a local object does not connect the operations that make one", async () => {
      const op = (name: string, helper: string) =>
        [
          `function ${helper}() { return 1; }`,
          `export async function ${name}() { "use server"; const out: any = {}; out.value = ${helper}(); return out; }`,
          "",
        ].join("\n");
      const files = await project({
        "app/a.ts": op("opA", "helperA"),
        "app/b.ts": op("opB", "helperB"),
      });
      expect(reachedNames(reachOf(files, "app/a.ts", "opA"))).not.toContain("app/b.ts#helperB");
    });

    it("a read-only configuration object does not connect the operations that read it", async () => {
      const files = await project({
        "app/config.ts": 'export const config = { url: "x", retries: [1, 2] };\n',
        "app/a.ts": [
          'import { config } from "./config";',
          "function helperA() { return 1; }",
          'export async function opA() { "use server"; return config.url + config.retries.length + helperA(); }',
          "",
        ].join("\n"),
        "app/b.ts": [
          'import { config } from "./config";',
          "function helperB() { return 2; }",
          'export async function opB() { "use server"; return config.url + helperB(); }',
          "",
        ].join("\n"),
      });
      expect(reachedNames(reachOf(files, "app/a.ts", "opA")).sort()).toEqual([
        "app/a.ts#helperA",
        "app/a.ts#opA",
        "app/config.ts#config",
      ]);
    });
  });

  it("a shadowed name only adds reach", async () => {
    const closure = await reachOfAdd("", "const act = 1; return act;");
    expect(reachedNames(closure)).toEqual(["app/main.ts#add", "app/main.ts#act"]);
  });

  it("reaches only what the root mentions, transitively", async () => {
    const module = await normalizeSource(
      [
        ACT,
        "const LIMIT = 10;",
        "const helper = () => act() && LIMIT;",
        "const other = () => LIMIT;",
        'export async function add() { "use server"; return helper(); }',
        'export async function list() { "use server"; return other(); }',
        "",
      ].join("\n"),
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const files = [{ path: "app/main.ts", module, imports: [] }];
    // A primitive `const` holds no function, so mentioning it connects nothing back.
    expect(reachedNames(reachOf(files, "app/main.ts", "add"))).toEqual([
      "app/main.ts#add",
      "app/main.ts#helper",
      "app/main.ts#act",
      "app/main.ts#LIMIT",
    ]);
    expect(reachedNames(reachOf(files, "app/main.ts", "list"))).toEqual([
      "app/main.ts#list",
      "app/main.ts#other",
      "app/main.ts#LIMIT",
    ]);
  });

  it("follows imports across modules and reports package import locals", async () => {
    const files = await project({
      "app/helpers.ts": [
        'import { task } from "karst/db/schema";',
        'export async function helper() { "use server"; return task; }',
        "export const unused = () => 2;",
        "",
      ].join("\n"),
      "app/main.ts": [
        'import { helper } from "./helpers";',
        'export async function add() { "use server"; return helper(); }',
        "",
      ].join("\n"),
    });
    const closure = reachOf(files, "app/main.ts", "add");
    expect(reachedNames(closure)).toEqual(["app/main.ts#add", "app/helpers.ts#helper"]);
    expect(closure.importLocals).toEqual([{ modulePath: "app/helpers.ts", local: "task" }]);
  });

  it("a literal dynamic import reaches its whole module", async () => {
    const files = await project({
      "app/lazy.ts": [ACT, "export const unrelated = () => 2;", ""].join("\n"),
      "app/main.ts": [
        'export async function add() { "use server"; return (await import("./lazy")).act(); }',
        "",
      ].join("\n"),
    });
    expect(reachedNames(reachOf(files, "app/main.ts", "add")).sort()).toEqual([
      "app/lazy.ts#act",
      "app/lazy.ts#unrelated",
      "app/main.ts#add",
    ]);
  });

  it("a namespace import reaches its whole module", async () => {
    const files = await project({
      "app/lib.ts": [ACT, "export const unrelated = () => 2;", ""].join("\n"),
      "app/main.ts": 'export async function add() { "use server"; return 1; }\n',
    });
    // Normalization refuses a project namespace import (KST_IMPORT_EXPORT_FORM_UNSUPPORTED); an input may still carry one.
    const main = await normalizeSource(
      'export async function add() { "use server"; return lib.act(); }\n',
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const withNamespace = files.map((file) =>
      file.path === "app/main.ts"
        ? { ...file, module: main, imports: [{ local: "lib", imported: "*", specifier: "./lib" }] }
        : file,
    );
    expect(reachedNames(reachOf(withNamespace, "app/main.ts", "add")).sort()).toEqual([
      "app/lib.ts#act",
      "app/lib.ts#unrelated",
      "app/main.ts#add",
    ]);
  });

  it("derives a module's mentions once per node, equal for an equal module", async () => {
    const source = [ACT, "const helper = () => act();", ""].join("\n");
    const module = await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
    expect(moduleReferenceMentions("app/main.ts", module)).toBe(
      moduleReferenceMentions("app/main.ts", module),
    );
    const again = await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
    expect(again).not.toBe(module);
    expect(deriveModuleReferenceMentions("app/main.ts", again)).toEqual(
      moduleReferenceMentions("app/main.ts", module),
    );
  });

  it("uses retained mentions of an equal module and refuses stale ones", async () => {
    const source = [ACT, 'export async function add() { "use server"; return act(); }', ""];
    const module = await normalizeSource(source.join("\n"), {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const equal = await normalizeSource(source.join("\n"), {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const reach = (mentions: ReturnType<typeof moduleReferenceMentions>) =>
      reachOf([{ path: "app/main.ts", module, imports: [], mentions }], "app/main.ts", "add");
    expect(reachedNames(reach(moduleReferenceMentions("app/main.ts", equal)))).toEqual([
      "app/main.ts#add",
      "app/main.ts#act",
    ]);
    const edited = await normalizeSource(
      [ACT, 'export async function add() { "use server"; return 1; }', ""].join("\n"),
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    expect(() => reach(moduleReferenceMentions("app/main.ts", edited))).toThrow(
      /mentions of app\/main\.ts .* supplied for app\/main\.ts/,
    );
  });

  it("refuses a root that names no declaration", async () => {
    const module = await normalizeSource(`${ACT}\n`, { catalogRecords: NO_CATALOG_RECORDS_V1 });
    expect(() =>
      reachOf([{ path: "app/main.ts", module, imports: [] }], "app/main.ts", "missing"),
    ).toThrow(/names no top-level declaration/);
  });

  it("ignores a literal import() of a module a partial project does not hold", async () => {
    const files = await project({
      "app/pages/Home.tsx": "export default function Home() { return null; }\n",
      "app/main.tsx": [
        'const Home = () => import("./pages/Home");',
        'export async function act() { "use server"; return 1; }',
        "",
      ].join("\n"),
    });
    // The app host's contributor projection keeps only modules reached code needs.
    const partial = files.filter((file) => file.path !== "app/pages/Home.tsx");
    expect(reachedNames(reachOf(partial, "app/main.tsx", "act"))).toEqual(["app/main.tsx#act"]);
    // A held target still links: reaching `Home` reaches the module it imports.
    expect(reachedNames(reachOf(files, "app/main.tsx", "Home"))).toContain(
      "app/pages/Home.tsx#Home",
    );
  });
});
