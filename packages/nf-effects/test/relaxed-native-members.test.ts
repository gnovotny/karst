/**
 * A relaxed unit's native members run on the interpreter, so they contribute effects wherever they
 * are called: a callback's capability and a value kept by the result both reach the envelope the
 * gate derives. The non-exported helper is the case `admitsNativeArrayCallbacks` does not cover,
 * where an unknown member would read `undefined` and drop its callback, and where an array callback
 * on a parameter would escape with unknown arguments and refuse.
 */
import { RELAXED_NATIVE_MEMBERS, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeProjectModules } from "@karst/nf-transform";
import { describe, expect, test } from "vitest";

import { analyzeLinkedModuleFacts, renderEffect, type LinkedModuleEffectFacts } from "../src/index";

const HEADER = `"use server";
"use interpreter";
import {CapabilityRoot as ctx} from "effects-test-capability";
`;

async function factsOf(source: string, relaxedMembers = true): Promise<LinkedModuleEffectFacts> {
  const project = await normalizeProjectModules([{ path: "src/operations.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  return analyzeLinkedModuleFacts(project.files[0]!.nf, {
    grants: [],
    capabilityImports: [{ local: "ctx", path: [] }],
    modulePath: "src/operations.tsx",
    linkedImports: [],
    ...(relaxedMembers ? { relaxedMembers: true } : {}),
  });
}

async function effectsOf(source: string, name: string, relaxedMembers = true): Promise<string[]> {
  const functions = (await factsOf(source, relaxedMembers)).directFunctions;
  return functions[name]!.effects.map(renderEffect);
}

const POSITIONS: readonly (readonly [string, string, (body: string) => string])[] = [
  ["an exported function", "run", (body) => `${HEADER}export function run() { ${body} }`],
  [
    "a helper",
    "run",
    (body) => `${HEADER}function run() { ${body} }\nexport function entry() { return run(); }`,
  ],
  [
    "a class method",
    "Box",
    (body) =>
      `${HEADER}class Box { run() { ${body} } }\nexport function entry() { return new Box().run(); }`,
  ],
];

const CALL = `ctx.storage.grantUpload("v")`;
const callback = (returned: string) => `() => { ${CALL}; return ${returned}; }`;
const converts = `{ toString() { ${CALL}; return "a"; } }`;

/** `[kind, member, receiver, use]`: the capability reaches the envelope only through `R.member`. */
const ROWS: readonly (readonly ["string" | "array" | "object", string, string, string])[] = [
  ["string", "replace", `"a"`, `R.replace("a", ${callback(`"b"`)});`],
  ["string", "replaceAll", `"a"`, `R.replaceAll("a", ${callback(`"b"`)});`],
  ["string", "match", `"a"`, `R.match(${converts});`],
  ["string", "matchAll", `"a"`, `R.matchAll(${converts});`],
  ["string", "search", `"a"`, `R.search(${converts});`],
  ["string", "localeCompare", `"a"`, `R.localeCompare(${converts});`],
  ["string", "normalize", `"a"`, `R.normalize(${converts});`],
  ["string", "substring", `"a"`, `R.substring(${converts});`],
  ["string", "toLocaleLowerCase", `"a"`, `R.toLocaleLowerCase(${converts});`],
  ["string", "toLocaleUpperCase", `"a"`, `R.toLocaleUpperCase(${converts});`],
  ["string", "toLocaleString", `"a"`, `R.toLocaleString(${converts});`],
  ["string", "toString", `"a"`, `R.toString(${converts});`],
  ["string", "valueOf", `"a"`, `R.valueOf(${converts});`],
  ["array", "toSorted", `[0]`, `R.toSorted(${callback("0")});`],
  ["array", "findLast", `[0]`, `R.findLast(${callback("true")});`],
  ["array", "findLastIndex", `[0]`, `R.findLastIndex(${callback("true")});`],
  ["array", "reduceRight", `[0, 1]`, `R.reduceRight(${callback("0")});`],
  ["array", "with", `[0]`, `R.with(0, ctx)[0].storage.grantUpload("v");`],
  ["array", "toSpliced", `[0]`, `R.toSpliced(0, 0, ctx)[0].storage.grantUpload("v");`],
  ["array", "toReversed", `[ctx]`, `R.toReversed()[0].storage.grantUpload("v");`],
  ["array", "copyWithin", `[ctx]`, `R.copyWithin(0, 0)[0].storage.grantUpload("v");`],
  ["array", "keys", `[ctx]`, `R.keys();`],
  ["array", "values", `[ctx]`, `for (const c of R.values()) c.storage.grantUpload("v");`],
  ["array", "entries", `[ctx]`, `for (const e of R.entries()) e[1].storage.grantUpload("v");`],
  ["array", "toString", `[${converts}]`, `R.toString();`],
  [
    "array",
    "toLocaleString",
    `[{ toLocaleString() { ${CALL}; return "a"; } }]`,
    `R.toLocaleString();`,
  ],
  ["array", "hasOwnProperty", `[0]`, `R.hasOwnProperty(${converts});`],
  ["array", "propertyIsEnumerable", `[0]`, `R.propertyIsEnumerable(${converts});`],
  ["array", "isPrototypeOf", `[0]`, `R.isPrototypeOf(${converts});`],
  ["array", "valueOf", `[ctx]`, `R.valueOf()[0].storage.grantUpload("v");`],
  ["object", "hasOwnProperty", `({})`, `R.hasOwnProperty(${converts});`],
  ["object", "propertyIsEnumerable", `({})`, `R.propertyIsEnumerable(${converts});`],
  ["object", "isPrototypeOf", `({})`, `R.isPrototypeOf(${converts});`],
  ["object", "toString", `({})`, `R.toString(${converts});`],
  ["object", "toLocaleString", `(${converts})`, `R.toLocaleString();`],
  ["object", "valueOf", `({ c: ctx })`, `R.valueOf().c.storage.grantUpload("v");`],
];

const LITERAL_AND_LOCAL = ROWS.flatMap(([kind, member, receiver, use]) => [
  [kind, member, "a literal", use.replaceAll("R.", `${receiver}.`)],
  [kind, member, "a local", `const r = ${receiver}; ${use.replaceAll("R.", "r.")}`],
]) as readonly (readonly [string, string, string, string])[];

/** A capability reached through a call, or the whole-envelope escape of a value it holds. */
const REACHED = /storage\.grantUpload|capability|ctx|\*/;

describe.each(POSITIONS)("relaxed members in %s", (_position, name, wrap) => {
  test.each(LITERAL_AND_LOCAL)("%s %s on %s", async (_kind, _member, _receiver, body) => {
    expect((await effectsOf(wrap(`${body} return 1;`), name)).join("\n")).toMatch(REACHED);
  });

  test("a replacer reads its argument and keeps its capability", async () => {
    const source = wrap(`return "a".replace("a", (m) => { ${CALL}; return m.length; });`);
    expect((await effectsOf(source, name)).join()).toContain("storage.grantUpload");
  });
});

test("every member has a row", () => {
  for (const kind of ["string", "array", "object"] as const) {
    expect(
      ROWS.filter((row) => row[0] === kind)
        .map((row) => row[1])
        .sort(),
    ).toEqual([...RELAXED_NATIVE_MEMBERS[kind]].sort());
  }
});

describe("the value of a member", () => {
  const helper = (body: string) =>
    `${HEADER}function run() { ${body} return 1; }\nexport function entry() { return run(); }`;

  test.each([
    ["[0].with(0, ctx)", `[0].with(0, ctx)[0].storage.grantUpload("v");`],
    [
      "a read member, called",
      `const f = [ctx].values; for (const c of f()) c.storage.grantUpload("v");`,
    ],
    [
      "a destructured member",
      `const { values } = [ctx]; for (const c of values()) c.storage.grantUpload("v");`,
    ],
    ["a read replacer member", `const r = "a".replace; r("a", ${callback(`"b"`)});`],
    ["an own key", `const o = { toString: ${callback(`"b"`)} }; o.toString();`],
  ])("%s keeps its capability", async (_name, body) => {
    expect((await effectsOf(helper(body), "run")).join("\n")).toMatch(REACHED);
  });

  test("an own key a computed write may have added stays in the call", async () => {
    const source = `${HEADER}export function run() {
      const o = {}; o[String(1)] = ${callback(`"b"`)}; o.toString(); return 1;
    }`;
    expect((await effectsOf(source, "run")).join()).toContain("storage.grantUpload");
  });

  test("an own key wins over the native member", async () => {
    expect(await effectsOf(helper(`({ toString() { return "a"; } }).toString();`), "run")).toEqual(
      [],
    );
  });
});

test("outside a relaxed unit the read stays a gap the interpreter refuses", async () => {
  const body = `${HEADER}function run() { "a".replace("a", ${callback(`"b"`)}); return 1; }
    export function entry() { return run(); }`;
  expect(await effectsOf(body, "run", false)).toEqual([]);
});

/** `names` takes its array from the exported route, as `function h(rows) { return rows.map(...) }`. */
describe("an array callback on a helper's parameter", () => {
  const HELPERS: readonly (readonly [string, (body: string) => string])[] = [
    ["a declaration", (body) => `function names(rows) { return ${body}; }`],
    ["a const arrow", (body) => `const names = (rows) => ${body};`],
  ];
  const module = (helper: string) =>
    `${HEADER}${helper}\nexport function run(rows) { return names(rows); }`;

  describe.each(HELPERS)("as %s", (_form, helper) => {
    test.each([
      ["map", `rows.map((r) => r.name)`],
      ["filter, then map", `rows.filter((r) => r.ok).map((r) => r.name)`],
      ["forEach", `rows.forEach((r) => r.name)`],
      ["find", `rows.find((r) => r.name === "a")`],
      ["reduce", `rows.reduce((n, r) => n + r.size, 0)`],
      ["toSorted", `rows.toSorted((a, b) => a.at - b.at).map((r) => r.name)`],
    ])("%s reads its elements and publishes", async (_method, body) => {
      const facts = await factsOf(module(helper(body)));
      expect(facts.directFunctions["names"]!.effects).toEqual([]);
      expect(facts.lexicalCalls).toContainEqual({
        caller: { kind: "definition", localName: "run" },
        calleeLocalName: "names",
        mode: "direct-call",
      });
    });

    test("the callback's capability call is the helper's effect", async () => {
      const facts = await factsOf(
        module(helper(`rows.map((r) => { ctx.storage.grantUpload(r.name); return r.name; })`)),
      );
      expect(facts.directFunctions["names"]!.effects.map(renderEffect)).toEqual([
        "calls storage.grantUpload (exact)",
      ]);
    });

    test("outside a relaxed unit the callback escapes with unmodelled elements", async () => {
      const facts = await factsOf(module(helper(`rows.map((r) => r.name.run())`)), false);
      expect(facts.directFunctions["names"]!.effects).toEqual([]);
    });
  });
});

/**
 * `call`, `apply` and `bind` on a method reference or stdlib callable run on the relaxed
 * interpreter. The analysis does not model them: the call is opaque, so a callback, a converted
 * object or a receiver passed through them escapes and its capability reaches the envelope.
 */
const THROUGH_FUNCTION_MEMBERS: readonly string[] = [
  `[1].map.call([2], ${callback("0")});`,
  `const ys = [2]; ys.map.call(ys, ${callback("0")});`,
  `[].map.apply([2], [${callback("0")}]);`,
  `[].map.apply([2], { length: 1, 0: ${callback("0")} });`,
  `[].reduce.apply([1, 2], [${callback("0")}, 0]);`,
  `[0].toSorted.call([2, 1], ${callback("0")});`,
  `[].forEach.call({ length: 1, 0: 1 }, ${callback("0")});`,
  `const f = [].map; f.call([1], ${callback("0")});`,
  `const m = [1].map.call; m([1], ${callback("0")});`,
  `[].map.call.call([].map, [1], ${callback("0")});`,
  `const f = [1].map.bind([2], ${callback("0")}); f();`,
  `const f = [1].map.bind([2]); f(${callback("0")});`,
  `const b = [].map.bind([1]); const c = b.bind(null, ${callback("0")}); c();`,
  `const f = [].map.bind([1], ${callback("0")}); [1].forEach(f);`,
  `const xs = []; [].push.call(xs, ctx); xs[0].storage.grantUpload("v");`,
  `const xs = []; const p = xs.push.bind(xs); p(ctx); xs[0].storage.grantUpload("v");`,
  `"a".replace.call("a", "a", ${callback(`"b"`)});`,
  `"".trim.call(${converts});`,
  `({}).hasOwnProperty.call({}, ${converts});`,
  `({}).toLocaleString.call(${converts});`,
  `function g(c) { c.storage.grantUpload("v"); } const h = g.bind(null, ctx); h();`,
  `const f = ${callback("0")}; const g = f.bind(null); [1].map(g);`,
];

describe.each(POSITIONS)("call, apply and bind in %s", (_position, name, wrap) => {
  test.each(THROUGH_FUNCTION_MEMBERS)("%s", async (body) => {
    expect((await effectsOf(wrap(`${body} return 1;`), name)).join("\n")).toMatch(REACHED);
  });

  test("a bound callback returned keeps its capability", async () => {
    const source = wrap(`return [].map.bind([1], ${callback("0")});`);
    expect((await effectsOf(source, name)).join("\n")).toMatch(REACHED);
  });

  test("a callable read from an array through call keeps its capability", async () => {
    // The array escapes into the opaque call, so its callable is charged there; the
    // callback receives unmodelled data.
    const source = wrap(
      `const fns = [${callback("0")}]; [].forEach.call(fns, (fn) => fn()); return 1;`,
    );
    expect((await effectsOf(source, name)).join("\n")).toMatch(REACHED);
  });
});

test.each([
  `r.map((x, i, a) => (i === 0 ? a[1].storage.grantUpload("v") : 0));`,
  `r.reduce((acc, x, i, a) => a[1].storage.grantUpload("v"), 0);`,
  `r.findLast((x, i, a) => a[1].storage.grantUpload("v"));`,
])("a callback reaches the array it is passed: %s", async (body) => {
  const source = `${HEADER}export function run() { const r = [0, ctx]; ${body} return 1; }`;
  expect((await effectsOf(source, "run")).join()).toContain("storage.grantUpload");
});
