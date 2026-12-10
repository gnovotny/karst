import { normalizeProjectModules } from "@karst/nf-transform";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import { analyzeModule, analyzeProjectCallables, renderEffect } from "../src/index";

// A callback that code the analysis cannot read may call runs with unmodelled-data arguments and
// `this`: that code can pass only authority that already reached it, which was charged there.

const PACKAGE = ["on", "each"].map((local) => ({ local, specifier: "pkg", imported: local }));
const ON = "calls foreign:pkg#on (envelope)";
const EACH = "calls foreign:pkg#each (envelope)";
const GRANT = "calls storage.grantUpload (exact)";

async function routeEffects(body: string): Promise<string[]> {
  const root = await normalizeSource(
    `import { on, each } from "pkg";
    import { CapabilityRoot as ctx } from "effects-test-capability";
    export async function run(input) { "use server"; ${body} }`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  return analyzeModule(root, {
    foreignImports: PACKAGE,
    capabilityImports: [{ local: "ctx", path: [] }],
    grants: [],
  }).functions.run!.effects.map(renderEffect);
}

describe("a package callback", () => {
  test.each([
    ["reads a member of its argument", `on((e) => e.x);`],
    ["calls a member of its argument", `on((e) => e.go());`],
    ["reads its receiver", `on(function () { return this.x; });`],
    ["returns a callback that reads its argument", `on(() => (x) => x.y);`],
    ["is stored into an object the package holds", `const o = {}; on(o); o.f = (e) => e.x;`],
  ])("%s and publishes", async (_form, body) => {
    expect(await routeEffects(body)).toEqual([ON]);
  });

  test("is charged what its closure calls", async () => {
    expect(await routeEffects(`on(() => ctx.storage.grantUpload("x"));`)).toEqual([ON, GRANT]);
  });

  test("charges an argument's authority where the argument reaches the package", async () => {
    expect(
      await routeEffects(
        `each([{ save() { return ctx.storage.grantUpload("x"); } }], (u) => u.save());`,
      ),
    ).toEqual([EACH, GRANT]);
  });

  test("charges authority it passes on to the package", async () => {
    const effects = await routeEffects(`on((e) => e.go(ctx.storage));`);
    expect(effects).toContain("writes storage.* (envelope)");
  });
});

/** Route envelopes of `app/main.ts#run`, as server callable analysis derives them. */
async function crossModule(helper: string, imported: string, run: string) {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/helper.ts",
        source: `"use server";\nimport { Storage } from "karst/storage";\n${helper}`,
      },
      {
        path: "app/main.ts",
        source: `import { ${imported} } from "./helper";\nexport async function run() { "use server"; ${run} }`,
      },
    ],
    {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
      admitsServerTierSpecifier: () => true,
    },
  );
  const { closures } = analyzeProjectCallables({
    files: project.files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: file.imports,
      authority: { capabilityImports: [{ local: "Storage", path: ["storage"] }] },
    })),
    roots: [{ modulePath: "app/main.ts", localName: "run" }],
  });
  return [...closures[0]!.effects.direct, ...closures[0]!.effects.transitive].filter(
    (effect) => effect.startsWith("calls storage") || effect.includes("storage.*"),
  );
}

const USER = `{ name: "a", save() { return Storage.grantUpload("x"); } }`;
const HELPER = `
export async function getUser() { return ${USER}; }
export async function each(f) { return [${USER}].map(f); }
export async function find(f) { return [${USER}].find(f); }
export async function sort(f) { return [${USER}, ${USER}].sort(f); }
export async function withStorage(f) { return f(Storage); }
`;

describe("a callback of another module's code", () => {
  test("reads the settled value of an imported async call", async () => {
    expect(
      await crossModule(
        `export async function getUser() { return { name: "a" }; }`,
        "getUser",
        "return getUser().then((u) => u.name);",
      ),
    ).toEqual([]);
  });

  test.each([
    ["a Promise of an imported call", "getUser", "return getUser().then((u) => u.save());"],
    // The helper's own envelope carries it: a plain callback is a parameter a linked caller fills.
    ["an imported helper's map", "each", "return each((u) => u.save());"],
    ["an imported helper's find", "find", "return find((u) => u.save());"],
    ["an imported helper's sort", "sort", "return sort((a, b) => a.save() && 0);"],
  ])("charges a method on the value %s passes it", async (_form, imported, run) => {
    expect(await crossModule(HELPER, imported, run)).toEqual([GRANT]);
  });

  // A plain callee is a parameter the caller may fill: what the helper hands it, as `this` or
  // an argument, escapes and is charged to the helper.
  const SAVE = `{ save() { return Storage.grantUpload("x"); } }`;
  const THIS = "function () { return this.u.save(); }";
  test.each([
    ["a method call", `const o = { m: f, u: ${SAVE} }; return o.m();`, THIS],
    ["an optional call", `const o = { m: f, u: ${SAVE} }; return o.m?.();`, THIS],
    ["a stored member", `const o = { u: ${SAVE} }; o.m = f; return o.m();`, THIS],
    [
      "an index call",
      `const a = [f, ${SAVE}]; return a[0]();`,
      "function () { return this[1].save(); }",
    ],
    ["a template conversion", `const o = { toString: f, u: ${SAVE} }; return \`\${o}\`;`, THIS],
    ["an arithmetic conversion", `const o = { valueOf: f, u: ${SAVE} }; return o + 1;`, THIS],
    ["instanceof", `return ${SAVE} instanceof { [Symbol.hasInstance]: f };`, "(u) => u.save()"],
    ["a bare instanceof", `return ${SAVE} instanceof f;`, "(u) => u.save()"],
    ["await", `await { then: f, u: ${SAVE} }; return 1;`, "function (r) { this.u.save(); r(1); }"],
  ])("charges what a helper hands a parameter callee through %s", async (_form, body, callback) => {
    expect(
      await crossModule(`export async function h(f) { ${body} }`, "h", `return h(${callback});`),
    ).toEqual([GRANT]);
  });

  test("charges a capability the callee passes it to the callee", async () => {
    expect(
      await crossModule(HELPER, "withStorage", `return withStorage((s) => s.grantUpload("x"));`),
    ).toEqual(["reads storage.* (envelope)", "writes storage.* (envelope)"]);
  });
});

describe("a callee read through a receiver", () => {
  const SAVE = `{ save() { return ctx.storage.grantUpload("x"); } }`;
  test.each([
    [
      "a computed key may name a built-in",
      `const a = [${SAVE}]; return a[input]((u) => u.save());`,
    ],
    [
      "a computed key may name a borrowed then",
      `const o = { then: [].forEach, 0: ${SAVE}, length: 1 }; return o[input]((u) => u.save());`,
    ],
    [
      "a computed key may name a package function",
      `const o = { m: on, c: ${SAVE} }; return o[input]();`,
    ],
    [
      "awaiting a borrowed then",
      `const u = await { then: [].forEach, 0: ${SAVE}, length: 1 }; return u.save();`,
    ],
  ])("charges the receiver's authority: %s", async (_form, body) => {
    expect(await routeEffects(body)).toContain(GRANT);
  });
});

/** Analyzes `app/main.ts#run` with `on` a package function, beside `others` modules. */
async function moduleState(source: string, others: Readonly<Record<string, string>> = {}) {
  const project = await normalizeProjectModules(
    [
      { path: "app/main.ts", source: `import { on } from "pkg";\n${source}` },
      ...Object.entries(others).map(([path, text]) => ({ path, source: text })),
    ],
    {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
      admitsServerTierSpecifier: () => true,
    },
  );
  return () =>
    analyzeProjectCallables({
      files: project.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
        authority: { foreignImports: [{ local: "on", specifier: "pkg", imported: "on" }] },
      })),
      roots: [{ modulePath: "app/main.ts", localName: "run" }],
    });
}

describe("callback data in module state", () => {
  test.each([
    ["pushed into a module array", "const box = [];\non((x) => box.push(x));", "box[0]()"],
    ["written to a module object", "const box = {};\non((x) => { box.v = x; });", "box.v()"],
    ["read and written", "const box = {};\non((x) => { box.v = x.inner; });", "box.v()"],
    ["assigned to a module let", "let box;\non((x) => { box = x; });", "box()"],
    // Any method but a non-storing built-in, or a call given the module value first, writes it.
    ["set in a module Map", "const box = new Map();\non((x) => box.set(1, x));", "box"],
    ["added to a module Set", "const box = new Set();\non((x) => box.add(x));", "box"],
    ["spliced into a module array", "const box = [];\non((x) => box.splice(0, 0, x));", "box"],
    ["unshifted into a module array", "const box = [];\non((x) => box.unshift(x));", "box"],
    [
      "assigned in as an object",
      "const box = {};\non((x) => Object.assign(box, { v: x }));",
      "box",
    ],
    ["assigned in as an array", "const box = {};\non((x) => Object.assign(box, [x]));", "box"],
    // What a call or `new` makes from callback data is callback data.
    [
      "through Object.values",
      "const box = [];\non((x) => box.push(Object.values({ x })[0]));",
      "box",
    ],
    [
      "through Object.fromEntries",
      'const box = [];\non((x) => box.push(Object.fromEntries([["a", x]]).a));',
      "box",
    ],
    ["through new", "const box = [];\non((x) => box.push(new x()));", "box"],
    ["through concat", "let box = [];\non((x) => { box = box.concat([x]); });", "box"],
    // A module function that stores its parameter.
    [
      "through a storing helper",
      "const box = [];\nfunction put(v) { box.push(v); }\non((x) => put(x));",
      "box",
    ],
    [
      "through a let-storing helper",
      "let box;\nfunction put(v) { box = v; }\non((x) => put(x));",
      "box",
    ],
    [
      "through a helper that passes it on",
      "const box = [];\nfunction put(v) { box.push({ v }); }\nfunction pass(w) { put(w); }\non((x) => pass(x));",
      "box",
    ],
    // Another module's function that stores its parameter, or passes it on to one that does.
    [
      "through another module's storing helper",
      'import { put } from "./store";\non((x) => put(x));',
      "1",
    ],
    [
      "through another module's helper that passes it on",
      'import { pass } from "./pass";\non((x) => pass(x));',
      "1",
    ],
  ])("refuses a callback's argument %s", async (_form, setup, use) => {
    const analyze = await moduleState(
      `${setup}\nexport async function run() { "use server"; return ${use}; }`,
      {
        "app/store.ts": "const box = [];\nexport function put(v) { box.push(v); }",
        "app/pass.ts": 'import { put } from "./store";\nexport function pass(w) { put({ w }); }',
      },
    );
    let refusal: { code?: string; meta?: { diagnostic?: { repair?: unknown } } } | undefined;
    try {
      analyze();
    } catch (error) {
      refusal = error as typeof refusal;
    }
    expect(refusal?.code).toBe("KST_VALUE_HELD_IN_MODULE_STATE");
    expect(refusal?.meta?.diagnostic?.repair).toEqual({
      id: "keep-value-out-of-module-state",
      params: { cell: "box" },
    });
  });

  // Given to project code, callback data goes only where the callee is proven to consume it;
  // code outside the project, which handed it in, may take it back.
  test("refuses a callback's argument given to a project helper that may keep it", async () => {
    const analyze = await moduleState(
      'import { show } from "./show";\non((x) => show(x));\nexport async function run() { "use server"; return 1; }',
      { "app/show.ts": "export function show(v) { return v.name; }" },
    );
    expect(analyze).toThrow("passes callback data to 'show', which is not shown to only call it");
  });

  test.each([
    [
      "passes it to a project helper that only calls it",
      'import { run1 } from "./show";\non((x) => run1(x));',
    ],
    ["passes it back to code outside the project", "on((x) => on(x));"],
    ["reads its argument", "on((x) => x.name);"],
    ["stores a primitive conversion of it", "const box = [];\non((x) => box.push(String(x)));"],
    ["looks it up in a module Set", "const box = new Set();\non((x) => box.has(x));"],
  ])("publishes a callback that %s", async (_form, setup) => {
    const analyze = await moduleState(
      `${setup}\nexport async function run() { "use server"; return 1; }`,
      { "app/show.ts": "export function run1(f) { f(); }" },
    );
    expect(analyze().closures[0]!.effects.direct).toEqual([]);
  });
});

// #1320: an array of actions hands each server function to the router package at load.
test("an array of actions analyzes each server function with unmodelled arguments", async () => {
  const root = await normalizeSource(
    `import { action } from "@solidjs/router";
import { Storage } from "karst/storage";
export async function caughtInfo(blob: Blob) {
  "use server";
  let code = "none";
  try {
    await Storage.metadata(blob);
  } catch (error) {
    code = (error as any).code;
  }
  return code;
}
export const actions = [action(caughtInfo)];
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const functions = analyzeModule(root, {
    foreignImports: [{ local: "action", specifier: "@solidjs/router", imported: "action" }],
    capabilityImports: [{ local: "Storage", path: ["storage"] }],
    grants: [],
  }).functions;
  expect(functions.caughtInfo!.effects.map(renderEffect)).toEqual(["reads storage (exact)"]);
});
