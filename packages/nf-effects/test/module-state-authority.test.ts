/**
 * Authority a reading route is not charged for (another module's function, class or value, and
 * callback data) refuses when written into module state, whatever form the write takes; data
 * written there and functions kept out of module state still publish.
 */
import { normalizeProjectModules } from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import { analyzeProjectCallables, renderEffect } from "../src/index";

const ACT = `import { Storage } from "karst/storage";
export async function act() { "use server"; return Storage.grantUpload("x"); }`;
const GRANT = "calls storage.grantUpload (exact)";

/** Analyzes the routes of `app/main.ts`, with `on` and `pkg` package functions; throws a refusal. */
async function analyze(
  files: Readonly<Record<string, string>>,
  roots: readonly (readonly [path: string, name: string])[] = [["app/main.ts", "run"]],
) {
  const project = await normalizeProjectModules(
    Object.entries({ "app/a.ts": ACT, ...files }).map(([path, source]) => ({ path, source })),
    {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsServerTierSpecifier: () => true,
      admitsVehicleSpecifier: () => true,
    },
  );
  return analyzeProjectCallables({
    files: project.files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: file.imports,
      authority: {
        ...(file.imports.some((binding) => binding.specifier === "karst/storage")
          ? { capabilityImports: [{ local: "Storage", path: ["storage"] }] }
          : {}),
        foreignImports: file.imports.filter((binding) => binding.specifier === "pkg"),
      },
    })),
    roots: roots.map(([modulePath, localName]) => ({ modulePath, localName })),
  }).closures.map((closure) => closure.envelope.effects.map(renderEffect));
}

/** Every route of the project is a root, as publication analyzes them. */
const refusalOf = (files: Readonly<Record<string, string>>) =>
  analyze(
    files,
    Object.entries(files).flatMap(([path, source]) =>
      [...source.matchAll(/export async function (\w+)\(\) \{ "use server"/g)].map(
        (match) => [path, match[1]!] as const,
      ),
    ),
  ).then(
    () => undefined,
    (error: { code?: string; message?: string }) => error.code ?? error.message,
  );

const imports = (names: string, from: string): string => `import { ${names} } from "${from}";\n`;
const route = (name: string, body: string): string =>
  `export async function ${name}() { "use server"; ${body} }\n`;
const U =
  imports("act", "./a") +
  "export function h() { return act(); }\n" +
  "export const REC = { k: () => act() };\n" +
  "export function mk(f) { return { h: f }; }\n";

// Another route writes an imported function or value into module state; `run` calls it later.
// Given first to a callee not proven to consume it (`Object.freeze`, `id`, which returns it), an
// imported function refuses there as data (KST_HELPER_CALL_TARGET_UNRESOLVED), as main refused it.
describe("another module's authority written into module state", () => {
  it.each([
    [
      "a frozen object holding it",
      "cache.push(Object.freeze({ h }));",
      "cache[0].h()",
      "KST_HELPER_CALL_TARGET_UNRESOLVED",
    ],
    [
      "an Object.assign copy holding it",
      "cache.push(Object.assign({}, { h }));",
      "cache[0].h()",
      "KST_HELPER_CALL_TARGET_UNRESOLVED",
    ],
    [
      "a local identity of it",
      "cache.push(id(h));",
      "cache[0]()",
      "KST_HELPER_CALL_TARGET_UNRESOLVED",
    ],
    [
      "an imported wrapper's result",
      "cache.push(mk(h));",
      "cache[0].h()",
      "KST_HELPER_CALL_TARGET_UNRESOLVED",
    ],
    ["a member of an imported value", "cache.push(REC.k);", "cache[0]()"],
    ["a spread of an imported value", "cache.push({ ...REC });", "cache[0].k()"],
    [
      "a local identity of an imported value",
      "cache.push(id(REC));",
      "cache[0].k()",
      "KST_UNSUPPORTED_SOURCE_FORM",
    ],
    ["an imported value itself", "cache.push(REC);", "cache[0].k()"],
    ["an imported class", "cache.push(C);", "new cache[0]()"],
  ])("refuses %s", async (_form, put, call, code = "KST_VALUE_HELD_IN_MODULE_STATE") => {
    expect(
      await refusalOf({
        "app/u.ts": U + "export class C { constructor() { act(); } }\n",
        "app/w.ts":
          imports("h, REC, mk, C", "./u") +
          "export const cache = [];\nfunction id(x) { return x; }\n" +
          route("put", `${put} return 1;`),
        "app/main.ts": imports("cache", "./w") + route("run", `return ${call};`),
      }),
    ).toBe(code);
  });

  it.each([
    ["an alias of the container", "const alias = cache; alias.push(h);"],
    ["a destructured container", "const { list } = CFG; list.push(h);"],
    [
      "a bound push",
      "const add = cache.push.bind(cache); add(h);",
      "KST_HELPER_CALL_TARGET_UNRESOLVED",
    ],
  ])("refuses a write through %s", async (_form, put, code = "KST_VALUE_HELD_IN_MODULE_STATE") => {
    expect(
      await refusalOf({
        "app/u.ts": U,
        "app/w.ts":
          imports("h", "./u") +
          "export const cache = [];\nexport const CFG = { list: [] };\n" +
          route("put", `${put} return 1;`),
        "app/main.ts": imports("cache, CFG", "./w") + route("run", "return [cache, CFG];"),
      }),
    ).toBe(code);
  });
});

it("refuses a function pushed through another module's alias of a member", async () => {
  expect(
    await refusalOf({
      "app/u.ts": "export const CFG = { hooks: [] };\nexport const H = CFG.hooks;\n",
      "app/main.ts":
        imports("H", "./u") +
        imports("act", "./a") +
        route("put", "H.push(() => act()); return 1;") +
        route("run", "return H[0]();"),
    }),
  ).toBe("KST_VALUE_HELD_IN_MODULE_STATE");
});

it("refuses another module's function written to the global object", async () => {
  expect(
    await refusalOf({
      "app/u.ts": U,
      "app/w.ts": imports("h", "./u") + route("put", "(globalThis as any).h = h; return 1;"),
      "app/main.ts": route("run", "return (globalThis as any).h();"),
    }),
  ).toBe("KST_UNSUPPORTED_SOURCE_FORM");
});

// A cast or non-null assertion names the same module value: a write through it is a write to it.
describe("a function written into a module value through a cast", () => {
  const FORMS = [
    ["no cast", "E"],
    ["as any", "(E as any)"],
    ["a non-null assertion", "E!"],
    ["both", "(E as any)!"],
  ] as const;
  it.each(FORMS)("refuses an Object.assign onto a local const through %s", async (_form, e) => {
    expect(
      await refusalOf({
        "app/main.ts":
          imports("act", "./a") +
          "const E: any = { a: 1 };\n" +
          route("put", `Object.assign(${e}, { f: () => act() }); return 1;`) +
          route("run", `return ${e}.f();`),
      }),
    ).toBe("KST_VALUE_HELD_IN_MODULE_STATE");
  });
  it.each(FORMS)("refuses an Object.assign onto an imported const through %s", async (_form, e) => {
    expect(
      await refusalOf({
        "app/e.ts": "export const E: any = { a: 1 };\n",
        "app/main.ts":
          imports("act", "./a") +
          imports("E", "./e") +
          route("put", `Object.assign(${e}, { f: () => act() }); return 1;`) +
          route("run", `return ${e}.f();`),
      }),
    ).toBe("KST_VALUE_HELD_IN_MODULE_STATE");
  });
});

// Ruling 3: a function given to another module's helper that may store it refuses at the call.
describe("a function passed to a helper that may store it", () => {
  it.each([
    ["through a local alias", "export function reg(f) { const g = f; list.push(g); }", "reg(h)"],
    ["inside an object", "export function reg(o) { list.push(o); }", "reg({ f: h })"],
    ["as a rest parameter", "export function reg(...fs) { list.push(...fs); }", "reg(h)"],
    ["through for…of", "export function reg(fs) { for (const f of fs) list.push(f); }", "reg([h])"],
    [
      "through a bound push",
      "const add = list.push.bind(list);\nexport function reg(f) { add(f); }",
      "reg(h)",
    ],
    [
      "through an authored record's method",
      "const REG = { get(f) { list.push(f); } };\nexport function reg(f) { return REG.get(f); }",
      "reg(h)",
    ],
    ["a callback literal", "export function reg(f) { list.push(f); }", "reg(() => act())"],
  ])("refuses one stored %s", async (_form, helper, call) => {
    expect(
      await refusalOf({
        "app/u.ts": U,
        "app/reg.ts": "const list = [];\n" + helper,
        "app/main.ts":
          imports("h", "./u") +
          imports("act", "./a") +
          imports("reg", "./reg") +
          route("run", `${call}; return 1;`),
      }),
    ).toBe("KST_VALUE_HELD_IN_MODULE_STATE");
  });
});

// T2: callback data (what package code hands a callback) refuses in module state.
describe("callback data written into module state", () => {
  it.each([
    [
      "through a helper's local alias",
      "function put(v) { const w = v; box.push(w); }\non((x) => put(x));",
    ],
    ["through for…of over it", "on((xs) => { for (const f of xs) box.push(f); });"],
    ["through a bound push", "on((x) => box.push.bind(box)(x));"],
    ["through a module-level bound push", "const add = box.push.bind(box);\non((x) => add(x));"],
    [
      "through a getter",
      'on((x) => { const o = {}; Object.defineProperty(o, "g", { get: () => x }); box.push(o); });',
    ],
    ["through an alias of the container", "on((x) => { const alias = box; alias.push(x); });"],
    [
      "in a closure kept in a module let",
      "let held;\non((x) => { held = () => x.save(); });",
      "held()",
    ],
  ])("refuses it %s", async (_form, setup, call = "box[0].save()") => {
    expect(
      await refusalOf({
        "app/main.ts":
          imports("on", "pkg") + `const box = [];\n${setup}\n` + route("run", `return ${call};`),
      }),
    ).toBe("KST_VALUE_HELD_IN_MODULE_STATE");
  });
});

// An iteration method of a receiver not known to be a built-in may keep its callback.
it("refuses callback data given to a helper that calls it in an object's own forEach", async () => {
  expect(
    await refusalOf({
      "app/reg.ts":
        "const list = [];\n" +
        "export function reg(fn) { const s = { forEach(cb) { list.push(cb); } }; s.forEach(() => fn()); }\n" +
        "export function fire() { return list[0](); }",
      "app/main.ts":
        imports("on", "pkg") +
        imports("reg, fire", "./reg") +
        "on((x) => reg(x));\n" +
        route("run", "return fire();"),
    }),
  ).toBe("KST_VALUE_HELD_IN_MODULE_STATE");
});

describe("ordinary module state", () => {
  it.each([
    [
      "a cache of package results",
      "const cache = [];",
      "cache.push(JSON.parse(await pkg())); return cache.length;",
    ],
    ["a counter", "let count = 0;", "count += 1; return count;"],
    ["a route-local array of imported functions", "", "const fs = [h, act]; return fs[0]();"],
    [
      "a cache of an imported helper's data",
      "const cache = new Map();",
      "cache.set(1, await h()); return cache.size;",
    ],
    [
      "a map of imported data with an imported formatter",
      "const cache = [];",
      "cache.push(...[1, 2].map(fmt)); return 1;",
    ],
  ])("publishes %s", async (_form, declarations, body) => {
    const [effects] = await analyze({
      "app/u.ts": U + "export function fmt(n) { return String(n); }\n",
      "app/main.ts":
        imports("pkg", "pkg") +
        imports("h, fmt", "./u") +
        imports("act", "./a") +
        `${declarations}\n` +
        route("run", body),
    });
    expect(effects).toBeDefined();
  });

  it("charges a route-local array of imported functions it calls", async () => {
    const [effects] = await analyze({
      "app/u.ts": U,
      "app/main.ts": imports("h", "./u") + route("run", "const fs = [h]; return fs[0]();"),
    });
    expect(effects).toContain(GRANT);
  });
});
