/**
 * A route reading another module's top-level `const` (effects admission plan T3, rulings 2 and 3):
 * a function value is a call edge, a computed value is a row any read reaches, plain data charges
 * nothing, and a value some module clearly stores a function in refuses.
 */
import { normalizeProjectModules } from "@karst/nf-transform";
import { moduleStatements, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import { analyzeProjectCallables, linkedValueCalls, renderEffect } from "../src/index";

const ACT = `import { Storage } from "karst/storage";
export async function act() { "use server"; return Storage.grantUpload("x"); }`;
const GRANT = "calls storage.grantUpload (exact)";
const imports = (names: string, from: string): string => `import { ${names} } from "${from}";\n`;
const route = (body: string): string => `export async function run() { "use server"; ${body} }`;

/** The route `run` of `app/main.ts`: its envelope and capability imports, or its refusal. */
async function closureOf(files: Readonly<Record<string, string>>) {
  const project = await normalizeProjectModules(
    Object.entries({ "app/a.ts": ACT, ...files }).map(([path, source]) => ({ path, source })),
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsServerTierSpecifier: () => true },
  );
  const closure = analyzeProjectCallables({
    files: project.files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: file.imports,
      authority: file.imports.some((binding) => binding.specifier === "karst/storage")
        ? { capabilityImports: [{ local: "Storage", path: ["storage"] }] }
        : {},
    })),
    roots: [{ modulePath: "app/main.ts", localName: "run" }],
  }).closures[0]!;
  return {
    effects: closure.envelope.effects.map(renderEffect),
    capabilities: closure.capabilityImports.map((binding) => binding.local),
  };
}

/** `app/u.ts` declares `declarations` (with `act` imported); `app/main.ts` imports `names`. */
const reading = (declarations: string, names: string, body: string, extra = {}) =>
  closureOf({
    "app/u.ts": imports("act", "./a") + declarations,
    "app/main.ts": imports(names, "./u") + route(body),
    ...extra,
  });

describe("an imported const a route reaches", () => {
  it("charges a const arrow as the export function form", async () => {
    const declared = await reading("export function h() { return act(); }", "h", "return h();");
    expect(await reading("export const h = () => act();", "h", "return h();")).toEqual(declared);
    expect(declared.effects).toContain(GRANT);
    expect(declared.capabilities).toEqual(["Storage"]);
  });

  it.each([
    ["a record method", "export const box = { h() { return act(); } };", "box", "return box.h();"],
    [
      "a record method reading this",
      "export const box = { run: act, h() { return this.run(); } };",
      "box",
      "return box.h();",
    ],
    [
      "a record method escaping alone",
      "export const box = { run: act, h() { return this.run(); } };\nexport function first(f) { return f(); }",
      "box, first",
      "return first(box.h);",
    ],
    [
      "an identifier field",
      "function helper() { return act(); }\nexport const REC = { a: helper };",
      "REC",
      "return REC.a();",
    ],
    [
      "an array of a function",
      "function helper() { return act(); }\nexport const L = [helper];",
      "L",
      "return L[0]();",
    ],
    [
      "a conditional of a function",
      "function helper() { return act(); }\nexport const C = Math.random() < 2 ? helper : null;",
      "C",
      "return C();",
    ],
    [
      "a record member",
      "const REC = { k: () => act() };\nexport const K = REC.k;",
      "K",
      "return K();",
    ],
    [
      "a destructured record member",
      "const REC = { h: () => act() };\nexport const { h } = REC;",
      "h",
      "return h();",
    ],
    [
      "a factory's closure",
      "function make() { return () => act(); }\nexport const h = make();",
      "h",
      "return h();",
    ],
    [
      "a const arrow passed to another helper",
      "export const h = () => act();\nexport function consume(f) { return f(); }",
      "h, consume",
      "return consume(h);",
    ],
    ["a const arrow returned", "export const h = () => act();", "h", "return h;"],
  ])("charges %s", async (_form, declarations, names, body) => {
    const closure = await reading(declarations, names, body);
    expect(closure.effects).toContain(GRANT);
    expect(closure.capabilities).toEqual(["Storage"]);
  });

  it.each([
    [
      "a spread of another module's function record",
      {
        "app/r.ts": imports("act", "./a") + "export const FNREC = { h: () => act() };",
        "app/u.ts": imports("FNREC", "./r") + "export const R2 = { ...FNREC };",
        "app/main.ts": imports("R2", "./u") + route("return R2.h();"),
      },
    ],
    [
      "a value built on another module's value",
      {
        "app/r.ts": imports("act", "./a") + "export const A = { h: () => act() };",
        "app/u.ts": imports("A", "./r") + "export const B = [A];",
        "app/main.ts": imports("B", "./u") + route("return B[0].h();"),
      },
    ],
    [
      "a factory imported by the value's module",
      {
        "app/f.ts": imports("act", "./a") + "export function make() { return () => act(); }",
        "app/u.ts": imports("make", "./f") + "export const h = make();",
        "app/main.ts": imports("h", "./u") + route("return h();"),
      },
    ],
    [
      "a re-exported record",
      {
        "app/u.ts": imports("act", "./a") + "export const REC = { h: () => act() };",
        "app/re.ts": 'export { REC } from "./u";',
        "app/main.ts": imports("REC", "./re") + route("return REC.h();"),
      },
    ],
    [
      "a record of a module that imports the route's module",
      {
        "app/u.ts": imports("act", "./main") + "export const H = { h() { return act(); } };",
        "app/main.ts":
          imports("H", "./u") +
          'import { Storage } from "karst/storage";\nexport async function act() { "use server"; return Storage.grantUpload("x"); }\n' +
          route("return H.h();"),
      },
    ],
  ])("charges %s", async (_form, files) => {
    const closure = await closureOf(files);
    expect(closure.effects).toContain(GRANT);
    expect(closure.capabilities).toEqual(["Storage"]);
  });

  // A method of a module value may store its argument there, so the store check refuses it.
  // A holder whose methods neither store nor use `this` keeps nothing in itself.
  it("charges a function the route passes to an inert value's method", async () => {
    const files = (keep: string) => ({
      "app/u.ts": `export const REC = { keep(f) { ${keep} } };`,
      "app/main.ts":
        imports("REC", "./u") +
        'import { Storage } from "karst/storage";\n' +
        route('const g = REC.keep(() => Storage.grantUpload("x")); return g();'),
    });
    expect((await closureOf(files("return f;"))).effects).toContain(GRANT);
    await expect(closureOf(files("this.f = f; return f;"))).rejects.toMatchObject({
      code: "KST_VALUE_HELD_IN_MODULE_STATE",
      meta: { cell: "REC" },
    });
  });

  it.each([
    [
      "a spread of plain data",
      "const BASE = { a: 1 };\nexport const X = { ...BASE, b: 2 };",
      "return X.a;",
    ],
    ["a field of plain data", "const A = 1;\nexport const X = { a: A };", "return X.a;"],
  ])("reads %s as data", async (_form, declarations, body) => {
    expect(await reading(declarations, "X", body)).toEqual({ effects: [], capabilities: [] });
  });

  // HypeDAQ (t1.s27): a page's `SYMBOLS.filter(…).map(…)` was read as storing in `SYMBOLS`.
  it.each([
    ["filter(…).map(…)", 'SYMBOLS.filter((s) => s !== "A").map(() => act())'],
    ["slice().forEach(…)", "SYMBOLS.slice().forEach(() => act())"],
    ["toSorted().map(…)", "SYMBOLS.toSorted().map(() => act())"],
    ["concat(…).map(…)", 'SYMBOLS.concat(["C"]).map(() => act())'],
  ])("reads an array another module chains %s on as data", async (_form, chain) => {
    expect(
      await closureOf({
        "app/u.ts": 'export const SYMBOLS = ["A", "B"];',
        "app/w.ts":
          imports("SYMBOLS", "./u") + imports("act", "./a") + `export const rows = () => ${chain};`,
        "app/main.ts": imports("SYMBOLS", "./u") + route("return SYMBOLS[0];"),
      }),
    ).toEqual({ effects: [], capabilities: [] });
  });

  it("reads a computed value as the export function form", async () => {
    const declared = await reading(
      "export function rows() { return Object.freeze([1, 2]); }",
      "rows",
      "return rows().length;",
    );
    expect(declared.effects).toEqual(["calls app/u.ts#rows (exact)"]);
    expect(
      await reading(
        "export const rows = Object.freeze([{ n: 1 }]);",
        "rows",
        "return rows.map((x) => x.n).length;",
      ),
    ).toEqual(declared);
  });
});

describe("an imported const a route cannot follow", () => {
  const refusal = (files: Readonly<Record<string, string>>) =>
    closureOf(files).then(
      () => undefined,
      (error: { code?: string; message: string; meta?: { cell?: unknown } }) => ({
        code: error.code,
        cell: error.meta?.cell,
        message: error.message,
      }),
    );
  const ARRAY = "export const list = [];";

  it.each<readonly [string, Readonly<Record<string, string>>, string, string]>([
    // #1376
    [
      "a list its module stores a function in",
      { "app/u.ts": imports("act", "./a") + `${ARRAY}\nlist.push(() => act());` },
      "list",
      "return list[0]();",
    ],
    [
      "a list another module stores a function in at load",
      {
        "app/u.ts": ARRAY,
        "app/w.ts": imports("list", "./u") + imports("act", "./a") + "list.push(() => act());",
      },
      "list",
      "return list[0]();",
    ],
    [
      "a list a third module stores a function in through another module's alias of it",
      {
        "app/u.ts": "export const CFG = { hooks: [] };",
        "app/v.ts": imports("CFG", "./u") + "export const H = CFG.hooks;",
        "app/w.ts": imports("H", "./v") + imports("act", "./a") + "H.push(() => act());",
      },
      "CFG",
      "return CFG.hooks[0]();",
    ],
    [
      "a list a route stores a function in",
      {
        "app/u.ts": ARRAY,
        "app/w.ts":
          imports("list", "./u") +
          imports("act", "./a") +
          'export async function put() { "use server"; list.push(() => act()); }',
      },
      "list",
      "return list[0]();",
    ],
    [
      "an object a route assigns a function to",
      {
        "app/u.ts": "export const box: any = {};",
        "app/w.ts":
          imports("box", "./u") +
          imports("act", "./a") +
          'export async function put() { "use server"; box.k = () => act(); }',
      },
      "box",
      "return box.k();",
    ],
    [
      "a record whose member a route replaces",
      {
        "app/u.ts": "export const box = { run: () => 1, h() { return this.run(); } };",
        "app/w.ts":
          imports("box", "./u") +
          imports("act", "./a") +
          'export async function put() { "use server"; box.run = () => act(); }',
      },
      "box",
      "return box.h();",
    ],
    [
      "a function a route assigns a function to",
      {
        "app/u.ts": "export function f() { return 1; }",
        "app/w.ts":
          imports("f", "./u") +
          imports("act", "./a") +
          'export async function put() { "use server"; f.k = () => act(); }',
      },
      "f",
      "return f.k();",
    ],
    // A method of a module value that stores or writes through `this` (not an inert holder's, nor
    // a non-storing built-in), or a call given it first, stores.
    ...[
      ["Object.assign", "Object.assign(box, { k: () => act() });"],
      ["Reflect.set", 'Reflect.set(box, "k", () => act());'],
      ["a method of its own", "box.register(() => act());"],
    ].map(
      ([form, put]) =>
        [
          `an object a route stores a function in through ${form}`,
          {
            "app/u.ts": "export const box: any = { register(f) { this.k = f; } };",
            "app/w.ts":
              imports("box", "./u") +
              imports("act", "./a") +
              `export async function put() { "use server"; ${put} }`,
          },
          "box",
          "return box.k();",
        ] as const,
    ),
  ])("refuses %s", async (_form, files, name, body) => {
    expect(
      await refusal({ ...files, "app/main.ts": imports(name, "./u") + route(body) }),
    ).toMatchObject({ code: "KST_VALUE_HELD_IN_MODULE_STATE", cell: name });
  });

  // An enum is an ordinary object: `Object.assign(E, …)` passes the checker, so it is a module
  // value as a `const` object is.
  it.each([
    ["a const object", "const E: any = { A: 1 };"],
    ["an enum", "enum E { A = 1 }"],
  ])(
    "refuses %s a route stores a function in, in its own module or imported",
    async (_label, declaration) => {
      const put =
        'export async function put() { "use server"; Object.assign(E, { f: () => act() }); return 1; }\n';
      expect(
        await refusal({
          "app/main.ts": `${imports("act", "./a")}${declaration}\n${put}${route("return (E as any).f();")}`,
        }),
      ).toMatchObject({ code: "KST_VALUE_HELD_IN_MODULE_STATE", cell: "E" });
      expect(
        await refusal({
          "app/u.ts": `export ${declaration}`,
          "app/w.ts": imports("E", "./u") + imports("act", "./a") + put,
          "app/main.ts": imports("E", "./u") + route("return (E as any).f();"),
        }),
      ).toMatchObject({ code: "KST_VALUE_HELD_IN_MODULE_STATE", cell: "E" });
    },
  );

  it("charges nothing for an enum member read, in its own module or imported", async () => {
    expect(await reading("export enum E { A = 1, B = A * 2 }", "E", "return E.B;")).toEqual({
      effects: [],
      capabilities: [],
    });
    expect(
      await closureOf({
        "app/main.ts": `enum E { A = 1 }\n${route("return E.A + E[1].length;")}`,
      }),
    ).toEqual({ effects: [], capabilities: [] });
  });

  // An element is no copy: a method of its own, built-in name or not, may store in it.
  it("refuses an element of a list whose own method a route calls with a function", async () => {
    expect(
      await refusal({
        "app/u.ts": "export const list: any[] = [{ forEach(f) { this.k = f; } }];",
        "app/w.ts":
          imports("list", "./u") +
          imports("act", "./a") +
          'export async function put() { "use server"; list.at(0).forEach(() => act()); }',
        "app/main.ts": imports("list", "./u") + route("return list[0].k();"),
      }),
    ).toMatchObject({ code: "KST_VALUE_HELD_IN_MODULE_STATE", cell: "list" });
  });

  it("refuses plain data built on a value a module stores a function in", async () => {
    expect(
      await refusal({
        "app/u.ts": ARRAY,
        "app/v.ts": imports("list", "./u") + "export const W = { list };",
        "app/w.ts": imports("list", "./u") + imports("act", "./a") + "list.push(() => act());",
        "app/main.ts": imports("W", "./v") + route("return W.list[0]();"),
      }),
    ).toMatchObject({ code: "KST_VALUE_HELD_IN_MODULE_STATE", cell: "list" });
  });

  it("refuses a module value holding an imported value with a function", async () => {
    expect(
      await refusal({
        "app/u.ts": imports("act", "./a") + "export const REC = { h: () => act() };",
        "app/main.ts":
          imports("REC", "./u") +
          "const list = [];\nlist.push(REC);\n" +
          route("return list[0].h();"),
      }),
    ).toMatchObject({ code: "KST_VALUE_HELD_IN_MODULE_STATE", cell: "list" });
  });

  // Ruling 3: another route calling the stored function would run its authority unseen.
  it.each([
    ["an imported function", "export function h() { return act(); }", "h"],
    ["an imported const arrow", "export const h = () => act();", "h"],
    ["an imported record", "export const h = { k: () => act() };", "h"],
  ])(
    "refuses %s passed to a helper that stores its parameter",
    async (_form, declaration, name) => {
      const refused = await refusal({
        "app/u.ts": imports("act", "./a") + declaration,
        "app/reg.ts":
          "const stored = [];\nexport function reg(f) { stored.push(f); }\nexport function fire() { return stored[0](); }",
        "app/main.ts":
          imports(name, "./u") + imports("reg", "./reg") + route(`reg(${name}); return 1;`),
      });
      expect(refused).toMatchObject({ code: "KST_VALUE_HELD_IN_MODULE_STATE", cell: "stored" });
      expect(refused!.message).toContain(`passes imported '${name}' to 'reg'`);
    },
  );

  // Ruling 3 covers any function value: with opaque callbacks (plan T2) the helper module may
  // call a stored callback with its own capability-holding data, within this route too.
  const USER = imports("act", "./a") + "const USER = { save() { return act(); } };\n";
  it.each([
    [
      "a callback literal, stored by a member assignment",
      "const reg0 = {};\nexport function reg(f) { reg0.f = f; }\nexport function fireAll() { return reg0.f(USER); }",
      "reg((u) => u.save()); return fireAll();",
    ],
    [
      "a callback literal, stored in a list a for…of calls",
      "const fs = [];\nexport function reg(f) { fs.push(f); }\nexport function fireAll() { for (const f of fs) f.call({ u: USER }); }",
      "reg(function () { return this.u.save(); }); return fireAll();",
    ],
    [
      "a callback literal, stored in a list a template converts",
      "const fs = [];\nexport function reg(f) { fs.push(f); }\nexport function fireAll() { return `${{ toString: fs[0], u: USER }}`; }",
      "reg(function () { return this.u.save(); }); return fireAll();",
    ],
    [
      "a function that makes no call of its own",
      "const fs = [];\nexport function reg(f) { fs.push(f); }\nexport function fireAll() { return fs[0](USER); }",
      "reg((u) => u); return fireAll();",
    ],
    [
      "a record holding a callback, stored whole",
      "const reg0 = {};\nexport function reg(o) { reg0.o = o; }\nexport function fireAll() { return reg0.o.cb(USER); }",
      "reg({ cb: (u) => u.save() }); return fireAll();",
    ],
    [
      "a record holding a callback, its callback stored",
      "const reg0 = {};\nexport function reg(o) { reg0.f = o.cb; }\nexport function fireAll() { return reg0.f(USER); }",
      "reg({ cb: (u) => u.save() }); return fireAll();",
    ],
    [
      "a route-local function",
      "const fs = [];\nexport function reg(f) { fs.push(f); }\nexport function fireAll() { return fs[0](USER); }",
      "const f = (u) => u.save(); reg(f); return fireAll();",
    ],
    [
      "a callback literal, passed on by a helper of the route's module",
      "const fs = [];\nexport function reg(f) { fs.push(f); }\nexport function fireAll() { return fs[0](USER); }",
      "wrap((u) => u.save()); return fireAll();",
    ],
    [
      "a callback literal, passed on by a helper of a third module",
      "const fs = [];\nexport function reg(f) { fs.push(f); }\nexport function fireAll() { return fs[0](USER); }",
      "wrapThere((u) => u.save()); return fireAll();",
    ],
    [
      "a capability import",
      "const fs = [];\nexport function reg(f) { fs.push(f); }\nexport function fireAll() { return fs[0](); }",
      "reg(Storage.grantUpload); return fireAll();",
    ],
    [
      "a function of the route's module",
      "const fs = [];\nexport function reg(f) { fs.push(f); }\nexport function fireAll() { return fs[0](USER); }",
      "reg(local); return fireAll();",
    ],
  ])("refuses %s passed to another module's helper that stores it", async (_form, helper, body) => {
    const refused = await refusal({
      "app/reg.ts": USER + helper,
      "app/wrap.ts": imports("reg", "./reg") + "export function wrapThere(f) { reg(f); }",
      "app/main.ts":
        imports("reg, fireAll", "./reg") +
        imports("wrapThere", "./wrap") +
        (body.includes("Storage")
          ? imports("Storage", "karst/storage")
          : "function local(u) { return u.save(); }\nfunction wrap(f) { reg(f); }\n") +
        route(body),
    });
    expect(refused).toMatchObject({ code: "KST_VALUE_HELD_IN_MODULE_STATE" });
    expect(refused!.message).toMatch(
      /to '(reg|wrap|wrapThere)', which stores it in module value '/,
    );
  });

  it("admits data passed to another module's helper that stores it", async () => {
    expect(
      await closureOf({
        "app/reg.ts": "const names = [];\nexport function reg(n) { names.push(n); }",
        "app/main.ts":
          imports("reg", "./reg") +
          'export async function run(n: string) { "use server"; reg(n); reg({ n, at: Date.now() }); reg(["x"]); return 1; }',
      }),
    ).toEqual({ effects: ["calls app/reg.ts#reg (exact)"], capabilities: [] });
  });

  // A helper that only calls a parameter keeps it nowhere: its call result is data.
  const HELPERS = [
    [
      "withTiming",
      "const timings = [];\nexport function withTiming(name, fn) { timings.push({ name, at: Date.now() }); return fn(); }",
      "const timings = [];\nexport function withTiming(name, fn) { timings.push({ name, fn }); return fn(); }",
      'return withTiming("t", () => act());',
    ],
    [
      "memo",
      "const cache = new Map();\nexport function memo(key, compute) { if (!cache.has(key)) cache.set(key, compute()); return cache.get(key); }",
      "const cache = new Map();\nexport function memo(key, compute) { if (!cache.has(key)) cache.set(key, compute); return cache.get(key)(); }",
      'return memo("k", () => act());',
    ],
    [
      "audit",
      "const log = [];\nexport function audit(msg, fn) { log.push(msg); return fn?.(); }",
      "const log = [];\nexport function audit(msg, ...rest) { log.push(msg, ...rest); return rest[0](); }",
      'return audit("m", () => act());',
    ],
    [
      "each",
      "const seen = new Set();\nexport function each(rows, fn) { for (const row of rows) { seen.add(row); fn(row); } }",
      "const seen = new Set();\nexport function each(rows, { fn }) { const wrap = () => fn(rows); seen.add(wrap); wrap(); }",
      "return each([1], () => act());",
    ],
  ] as const;
  it.each(HELPERS)("admits %s, which only calls its callback", async (name, helper, _, body) => {
    for (const files of <Record<string, string>[]>[
      { "app/h.ts": helper, "app/main.ts": imports("act", "./a") + imports(name, "./h") },
      { "app/main.ts": imports("act", "./a") + helper.replace("export ", "") + "\n" },
    ]) {
      const main = files["app/main.ts"] + route(body);
      expect(await refusal({ ...files, "app/main.ts": main })).toBeUndefined();
    }
  });
  it.each(HELPERS)("refuses a %s that keeps its callback", async (name, _, helper, body) => {
    const callback = name === "each" ? body.replace("() => act()", "{ fn: () => act() }") : body;
    for (const files of <Record<string, string>[]>[
      { "app/h.ts": helper, "app/main.ts": imports("act", "./a") + imports(name, "./h") },
      { "app/main.ts": imports("act", "./a") + helper.replace("export ", "") + "\n" },
    ]) {
      const main = files["app/main.ts"] + route(callback);
      expect(await refusal({ ...files, "app/main.ts": main })).toMatchObject({
        code: "KST_VALUE_HELD_IN_MODULE_STATE",
      });
    }
  });

  // #1355: a `let` write checks the value written, not what a function in it captures, so a
  // reader calling the captured import is not charged for it.
  it("admits a let rewritten with a getter of an imported function, uncharged (known loss)", async () => {
    const closure = await closureOf({
      "app/u.ts": imports("act", "./a") + "export function h() { return act(); }",
      "app/main.ts":
        imports("h", "./u") +
        'let hook = { get: () => null };\nexport async function put() { "use server"; hook = { get: () => h }; }\n' +
        route("return hook.get()();"),
    });
    expect(closure.effects).not.toContain(GRANT);
  });

  it.each([
    ["LIMITS", "export const LIMITS = Object.freeze({ a: 1 });", "seen.push(LIMITS.a);"],
    [
      "schema",
      "export const schema = make();\nfunction make() { return { parse: (x) => x }; }",
      'seen.push(schema.parse("x"));',
    ],
  ])(
    "refuses data made from imported %s stored in module state, naming both",
    async (name, u, put) => {
      const refused = await refusal({
        "app/u.ts": u,
        "app/main.ts": imports(name, "./u") + "const seen = [];\n" + route(`${put} return 1;`),
      });
      expect(refused).toMatchObject({ code: "KST_VALUE_HELD_IN_MODULE_STATE", cell: "seen" });
      expect(refused!.message).toContain(`a value made from imported '${name}'`);
    },
  );

  // A function literal outlives any call but a built-in iteration: a parameter it calls is kept;
  // a parameter whose call result is kept keeps what that call returns.
  it.each([
    ["called in a literal given to another call", "list.push(Object.freeze(() => fn()));", "h"],
    [
      "called in a literal given to a local's method",
      "const o = { k: [] }; o.k.push(() => fn()); list.push(o);",
      "h",
    ],
    ["whose call result is stored", "list.push(fn());", "() => h"],
    ["whose optional call result is stored", "list.push(fn?.());", "() => h"],
  ])("refuses a helper parameter %s", async (_form, body, passed) => {
    const refused = await refusal({
      "app/u.ts": imports("act", "./a") + "export function h() { return act(); }",
      "app/reg.ts":
        "const list = [];\n" +
        `export function reg(fn) { ${body} }\nexport function fire() { return list[0](); }`,
      "app/w.ts":
        imports("h", "./u") +
        imports("reg", "./reg") +
        `export async function put() { "use server"; reg(${passed}); }`,
      "app/main.ts": imports("fire", "./reg") + route("return fire();"),
    });
    expect(refused).toMatchObject({ code: "KST_VALUE_HELD_IN_MODULE_STATE" });
  });

  it.each([
    ["called in a built-in iteration's callback", "[1, 2].forEach(() => fn()); list.push(1);"],
    ["whose call result makes a primitive", "list.push(String(1), `${fn()}`, !fn());"],
  ])("admits a helper parameter %s", async (_form, body) => {
    expect(
      await refusal({
        "app/reg.ts": `const list = [];\nexport function reg(fn) { ${body} }`,
        "app/main.ts":
          imports("act", "./a") + imports("reg", "./reg") + route("reg(() => act()); return 1;"),
      }),
    ).toBeUndefined();
  });

  // An iteration method keeps nothing only on a receiver known to be a built-in.
  it.each([
    [
      "a local object literal's own forEach",
      "const s = { forEach(cb) { list.push(cb); } }; s.forEach(() => fn());",
    ],
    ["a class instance's forEach", "const s = new S(); s.forEach(() => fn());"],
    ["a module object's own forEach", "held.forEach(() => fn());"],
    ["a module instance's forEach", "made.forEach(() => fn());"],
  ])("refuses a parameter called in an iteration callback of %s", async (_form, body) => {
    const refused = await refusal({
      "app/u.ts": imports("act", "./a") + "export function h() { return act(); }",
      "app/reg.ts":
        "const list = [];\nclass S { forEach(cb) { list.push(cb); } }\n" +
        "const held = { forEach(cb) { list.push(cb); } };\n" +
        "const made = new S();\n" +
        `export function reg(fn) { ${body} }\nexport function fire() { return list[0](); }`,
      "app/w.ts":
        imports("h", "./u") +
        imports("reg", "./reg") +
        'export async function put() { "use server"; reg(h); }',
      "app/main.ts": imports("fire", "./reg") + route("return fire();"),
    });
    expect(refused).toMatchObject({ code: "KST_VALUE_HELD_IN_MODULE_STATE" });
  });
  it.each([
    ["an array literal's map", "list.push([1, 2].map(() => fn()).length);"],
    ["a new Map's forEach", "new Map().forEach(() => fn()); list.push(1);"],
    [
      "a local array's filter result",
      "const rows = [1]; rows.filter((r) => r > 0).forEach(() => fn()); list.push(1);",
    ],
    ["Object.keys", "Object.keys({ a: 1 }).forEach(() => fn()); list.push(1);"],
  ])("admits a parameter called in an iteration callback of %s", async (_form, body) => {
    expect(
      await refusal({
        "app/reg.ts": `const list = [];\nexport function reg(fn) { ${body} }`,
        "app/main.ts":
          imports("act", "./a") + imports("reg", "./reg") + route("reg(() => act()); return 1;"),
      }),
    ).toBeUndefined();
  });

  // A parameter's own forEach may be any method: such a helper refuses, naming the `for…of` form,
  // which admits.
  it("refuses a callback called in a parameter's forEach, suggesting for…of, which admits", async () => {
    const helper = (loop: string) =>
      `const log = [];\nexport function track(items, onItem) { ${loop} }`;
    const files = (loop: string) => ({
      "app/track.ts": helper(loop),
      "app/main.ts":
        imports("act", "./a") +
        imports("track", "./track") +
        route("track([{ id: 1 }], (i) => act()); return 1;"),
    });
    const refused = await refusal(files("items.forEach((i) => { log.push(i.id); onItem(i); });"));
    expect(refused).toMatchObject({ code: "KST_VALUE_HELD_IN_MODULE_STATE", cell: "log" });
    expect(refused!.message).toContain("iterate with `for (const item of items)`");
    expect(
      await refusal(files("for (const i of items) { log.push(i.id); onItem(i); }")),
    ).toBeUndefined();
  });

  it("refuses an imported let holding a record, as any non-primitive let", async () => {
    expect(
      await reading("export let REC = { h: () => act() };", "REC", "return REC.h();").then(
        () => undefined,
        (error: { code?: string }) => error.code,
      ),
    ).toBe("KST_VALUE_HELD_IN_MODULE_STATE");
  });

  it("refuses a const of client code the server does not load, naming it", async () => {
    const refused = await refusal({
      "app/u.tsx": "export const ICON = <svg />;",
      "app/main.ts": imports("ICON", "./u") + route("return typeof ICON;"),
    });
    expect(refused).toMatchObject({ code: "KST_SERVER_READS_CLIENT_ONLY_CODE" });
    expect(refused!.message).toContain(
      '"ICON" of app/u.tsx is client code the server does not load',
    );
    // Module-scope JSX anywhere in the initializer creates an element at load.
    await expect(
      closureOf({
        "app/u.tsx": "export const PARTS = { icon: <svg /> };",
        "app/main.ts": imports("PARTS", "./u") + route("return typeof PARTS;"),
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_READS_CLIENT_ONLY_CODE",
      repair: { id: "move-server-data-out-of-client-code", params: { helper: "PARTS" } },
    });
    // A declaration derived from one is omitted with it.
    await expect(
      closureOf({
        "app/u.tsx":
          "const PARTS = [{ id: 1, icon: <svg /> }];\nexport const IDS = PARTS.map((p) => p.id);",
        "app/main.ts": imports("IDS", "./u") + route("return IDS.length;"),
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_READS_CLIENT_ONLY_CODE",
      repair: { id: "move-server-data-out-of-client-code", params: { helper: "IDS" } },
    });
  });

  it("refuses a function stored through a route-local alias of another module's object", async () => {
    const refused = await refusal({
      "app/u.ts": "export const box: any = {};",
      "app/main.ts":
        imports("box", "./u") +
        imports("act", "./a") +
        'export async function put() { "use server"; const x = box; x.k = () => act(); }\n' +
        route("return box.k();"),
    });
    expect(refused).toMatchObject({ code: "KST_VALUE_HELD_IN_MODULE_STATE", cell: "box" });
  });
});

/**
 * An interpreted unit's syntactic charge of module values (effects admission plan T4): the calls
 * `linkedValueCalls` adds to the unit's linked analysis, `[caller, callee]`.
 */
describe("a linked unit's value calls", () => {
  const callsOf = async (
    source: string,
    names: { valueImports?: string[]; callables?: string[]; heldValues?: string[] },
    definitions: readonly string[],
  ) => {
    const project = await normalizeProjectModules(
      [
        { path: "app/act.ts", source: "export function act() {}\nexport function other() {}" },
        { path: "app/v.ts", source: "export const V = Object.freeze({ k: () => 1 });" },
        { path: "app/u.ts", source },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsServerTierSpecifier: () => true },
    );
    const module = project.files.find((file) => file.path === "app/u.ts")!.nf;
    return linkedValueCalls(moduleStatements(module), {
      valueImports: new Set(names.valueImports),
      callables: new Set(names.callables),
      heldValues: new Set(names.heldValues),
      definitions: new Set(definitions),
    })
      .map(({ caller, calleeLocalName }) => [
        caller.kind === "definition" ? caller.localName : "#module-init",
        calleeLocalName,
      ])
      .sort();
  };

  it("charges a value import to each owner that names it, through this module's values", async () => {
    expect(
      await callsOf(
        'import { V } from "./v";\nconst x = { inner: V };\nconst y = V;\nexport function run() { return x.inner.k(); }',
        { valueImports: ["V"] },
        ["run"],
      ),
    ).toEqual([
      ["#module-init", "V"],
      ["run", "V"],
    ]);
  });

  it("charges a held value every function its initializer names, a load-time call's closure included", async () => {
    expect(
      await callsOf(
        'import { act } from "./act";\nfunction g() { return 1; }\nexport const h = Object.freeze({ k: () => act(), g });',
        { callables: ["act"], heldValues: ["h"] },
        ["g", "h"],
      ),
    ).toEqual([
      ["h", "act"],
      ["h", "g"],
    ]);
  });

  it("charges an owner the functions a value it reads holds, and leaves its own calls to the analysis", async () => {
    expect(
      await callsOf(
        'import { act, other } from "./act";\nconst x = Object.freeze({ go: () => act() });\nexport function run() { other(); return x.go(); }',
        { callables: ["act", "other"] },
        ["run"],
      ),
    ).toEqual([["run", "act"]]);
  });
});
