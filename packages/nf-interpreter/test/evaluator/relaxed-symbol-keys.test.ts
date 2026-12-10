// Symbol property keys on the relaxed interpreter: authored records and arrays hold them as native
// objects do, live values read them with [[Get]], and conversions that native ToString refuses
// throw the catchable TypeError. A well-known symbol a host operation would call refuses at the
// authored key site, and an authored iterator refuses where the interpreter would iterate it.
// Strict interpretation keeps refusing every Symbol key.

import { describe, expect, test } from "vitest";

import { isInterpError } from "../../src/evaluator/index";
import {
  caught,
  CLIENT_TABLE,
  relaxedHarness,
  SERVER_TABLE,
  stubAmbientValues,
} from "./relaxed-harness";

const CLIENT = { ambient: { table: CLIENT_TABLE, values: stubAmbientValues({}) } };
const SERVER = { ambient: { table: SERVER_TABLE, values: stubAmbientValues({}, SERVER_TABLE) } };

/** What native strict-mode JS returns for `body`. Modules are strict code. */
function native(body: string): unknown {
  // oxlint-disable-next-line no-new-func -- the reference side of a differential test
  return new Function(`"use strict"; ${body}`)() as unknown;
}

async function interpreted(body: string, options: object = CLIENT): Promise<unknown> {
  const harness = await relaxedHarness(`export function read() { ${body} }`, {}, options);
  return harness.invoke("read");
}

async function refusal(body: string, options: object = CLIENT): Promise<unknown> {
  const harness = await relaxedHarness(
    `export function read() { try { ${body} return "ran"; } catch { return "caught"; } }`,
    {},
    options,
  );
  const refused = caught(() => harness.invoke("read"));
  return isInterpError(refused) ? refused.code : refused;
}

/** The Symbol a host value keys its getter with (`k` of the module `host`). */
const harnessKey = Symbol("k");

const thrown = (body: string): string =>
  `try { ${body} return "none"; } catch (e) { return [e instanceof TypeError, e.message]; }`;

const AGREE: readonly string[] = [
  // own keys: reads, Object.keys and JSON skip them, getOwnPropertySymbols sees them
  `const s = Symbol("k"); const o = { [s]: 1, a: 2 }; return [o[s], Object.keys(o), Object.getOwnPropertySymbols(o).length, JSON.stringify(o)];`,
  `const s = Symbol.for("k"); const o = { a: 1, [s]: 2 }; return [o[Symbol.for("k")], Object.entries(o), Object.values(o)];`,
  `const s = Symbol("k"); const a = [1]; a[s] = 2; return [a[s], a.length, Object.keys(a), JSON.stringify(a)];`,
  `const s = Symbol("k"); const o = {}; o[s] = 4; o[s] += 1; o[s]++; return o[s];`,
  `const s = Symbol("k"); return [({})[s], [][s], (1)[s], ""[s], true[s]];`,
  // spread and rest copy enumerable own symbols, after the string keys
  `const s = Symbol("k"); const o = { [s]: 1, a: 2 }; const p = { ...o }; return [p[s], Object.keys(p), Object.getOwnPropertySymbols(p).length];`,
  `const s = Symbol("k"); const o = { a: 1, [s]: 2 }; const { a, ...r } = o; return [a, r[s], Object.keys(r)];`,
  `const s = Symbol("k"); const o = {}; Object.defineProperty(o, s, { value: 1, enumerable: false }); return [{ ...o }[s], s in o];`,
  `const s = Symbol("k"); const p = Object.assign({}, { [s]: 1 }); return p[s];`,
  `const s = Symbol("k"); const live = new Map(); live[s] = 1; return { ...live }[s];`,
  // freezing
  `const s = Symbol("k"); const o = Object.freeze({ [s]: 1 }); const d = Object.getOwnPropertyDescriptor(o, s); return [Object.isFrozen(o), d.writable, d.value];`,
  // methods keyed by a symbol: name, receiver
  `const s = Symbol("k"); const o = { n: 2, [s]() { return this.n; } }; return [o[s](), o[s].name];`,
  `const s = Symbol(); const o = { [s]() { return 1; } }; return [o[s](), o[s].name];`,
  `const o = { [Symbol.iterator]() { return 1; } }; return o[Symbol.iterator].name;`,
  `const s = Symbol("k"); const o = { [s]: (x) => x + 1 }; return o[s](1);`,
  `const s = Symbol("k"); const o = { async [s]() { return 1; } }; return typeof o[s]().then;`,
  // `in`
  `const s = Symbol("k"); return [s in { [s]: 1 }, s in {}, Symbol.iterator in [], Symbol.iterator in {}, Symbol.toStringTag in new Map()];`,
  // the definable well-known symbols
  `const o = { [Symbol.toStringTag]: "Box" }; return [String(o), \`\${o}\`, o + "", o.toString(), [o] + ""];`,
  `const o = { [Symbol.asyncIterator]: 1, [Symbol.iterator]: 2 }; return [o[Symbol.asyncIterator], o[Symbol.iterator]];`,
  // realm data on a prototype; functions there are not readable (see the refusals)
  `return [new Map()[Symbol.toStringTag], new Set()[Symbol.toStringTag], ({})[Symbol.iterator], Symbol("x")[Symbol.toStringTag]];`,
  `const m = new Map([[1, 2]]); return [...m[Symbol.iterator]()];`,
  // an array's Symbol.iterator is its values
  `const a = [1, 2]; return [...a[Symbol.iterator](), a[Symbol.iterator].name];`,
  // a Symbol's own members
  `return [Symbol("x").description, Symbol().description, Symbol("x").toString(), Symbol.for("q").description, Symbol.keyFor(Symbol.for("q"))];`,
  `const s = Symbol("x"); return [s.valueOf() === s, typeof s.toString, s === Object(s).valueOf()];`,
  // a host operation runs an authored iterator natively
  `return Array.from({ [Symbol.iterator]() { let i = 0; return { next() { i++; return { done: i > 2, value: i }; } }; } });`,
  // a host route still defines a refused well-known symbol
  `const o = {}; Object.defineProperty(o, Symbol.toPrimitive, { value: () => 7 }); return typeof o[Symbol.toPrimitive];`,
  // conversions native ToString refuses throw its TypeError
  thrown("const s = Symbol('k'); `${s}`;"),
  thrown("const s = Symbol('k'); `${[s]}`;"),
  thrown(`const s = Symbol("k"); "" + s;`),
  thrown(`const s = Symbol("k"); [s] + "";`),
  thrown(`const s = Symbol("k"); [s].join();`),
  thrown(`const s = Symbol("k"); [1, 2].join(s);`),
  thrown(`const s = Symbol("k"); [s, s].sort();`),
  thrown(`const s = Symbol("k"); s * 1;`),
  thrown(`const s = Symbol("k"); let u; u[s];`),
  thrown(`const s = Symbol("k"); let u; u[s] = 1;`),
  thrown(`const s = Symbol("k"); const t = "abc"; t[s] = 1;`),
  thrown(`const s = Symbol("k"); s in "abc";`),
];

describe("Symbol keys agree with native JS", () => {
  test.each(AGREE)("client: %s", async (body) => {
    expect(await interpreted(body)).toEqual(native(body));
  });

  test.each(AGREE)("server: %s", async (body) => {
    expect(await interpreted(body, SERVER)).toEqual(native(body));
  });

  test("a Symbol-keyed record crosses to host code by identity, its closure as a function", async () => {
    let seen: unknown;
    const harness = await relaxedHarness(
      `import { inspect, seenBack } from "host";
      export function read() { const k = Symbol("k"); const o = { [k]: (x) => x * 3, a: 1 }; return [inspect(o), o === seenBack()]; }`,
      {
        inspect: (o: Record<PropertyKey, unknown>) => {
          seen = o;
          const [key] = Object.getOwnPropertySymbols(o);
          const fn = o[key!] as (x: number) => number;
          return [typeof fn, fn(2), Object.keys(o)];
        },
        seenBack: () => seen,
      },
      CLIENT,
    );
    expect(harness.invoke("read")).toEqual([["function", 6, ["a"]], true]);
  });

  test("a host Response body iterates through its Symbol.asyncIterator", async () => {
    const harness = await relaxedHarness(
      `export async function read() {
        const res = new Response("ab");
        const it = res.body[Symbol.asyncIterator]();
        const chunks = [];
        for (let step = await it.next(); !step.done; step = await it.next()) chunks.push(step.value.length);
        return [typeof res.body[Symbol.asyncIterator], chunks.reduce((a, b) => a + b, 0)];
      }`,
      {},
      SERVER,
    );
    expect(await (harness.invoke("read") as Promise<unknown>)).toEqual(["function", 2]);
  });
});

describe("Symbol keys the interpreter does not implement refuse KST_INTERPRETED_FORM_UNSUPPORTED", () => {
  const REFUSED_WELL_KNOWN = [
    "toPrimitive",
    "hasInstance",
    "species",
    "replace",
    "match",
    "matchAll",
    "search",
    "split",
    "isConcatSpreadable",
    "unscopables",
  ];

  test.each(REFUSED_WELL_KNOWN)("Symbol.%s at an authored key site", async (name) => {
    for (const body of [
      `({ [Symbol.${name}]: 1 });`,
      `({ [Symbol.${name}]() { return 1; } });`,
      `const o = {}; o[Symbol.${name}] = 1;`,
      `const a = []; a[Symbol.${name}] = () => 1;`,
      `const live = new Map(); live[Symbol.${name}] = 1;`,
    ]) {
      expect(await refusal(body)).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
      expect(await refusal(body, SERVER)).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    }
  });

  test.each([`""[Symbol.iterator];`, `(() => 1)[Symbol.hasInstance];`])(
    "a native method found on a realm prototype: %s",
    async (body) => {
      expect(await refusal(body)).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    },
  );

  test("an own iterator on an authored array, which iterates by index", async () => {
    const body = `const a = []; a[Symbol.iterator] = () => ({ next: () => ({ done: true }) }); for (const x of a) {}`;
    expect(await refusal(body)).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(await refusal(body, SERVER)).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
  });

  test("a Symbol.toStringTag accessor on an interpreter-owned record runs in a template", async () => {
    // A host function that defines the accessor and returns nothing leaves the record
    // interpreter-owned; one that returns it (`Object.defineProperty`) makes it live and native.
    const harness = await relaxedHarness(
      `import { tag } from "host";
      export function read() { const o = {}; tag(o); return [\`\${o}\`, "" + o, [o].join()]; }`,
      {
        tag: (o: object) => {
          Object.defineProperty(o, Symbol.toStringTag, { get: () => "x" });
        },
      },
      CLIENT,
    );
    expect(harness.invoke("read")).toEqual(["[object x]", "[object x]", "[object x]"]);
  });
});

describe("host-defined members of an interpreter-owned record", () => {
  // A host function that defines a member and returns nothing leaves the record interpreter-owned.
  const prim = `Object.defineProperty({}, Symbol.toPrimitive, { value: () => "PRIM", enumerable: true })`;

  test.each([`const p = { ...${prim} };`, `const { ...r } = ${prim};`])(
    "copying an enumerable Symbol.toPrimitive is an authored key site: %s",
    async (body) => {
      expect(await refusal(body)).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
      expect(await refusal(body, SERVER)).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    },
  );

  test.each([
    ["`${o}`", "PRIM:string"],
    [`o + ""`, "PRIM:default"],
    ["`${[o]}`", "PRIM:string"],
    [`[o, o].sort()[0] === o`, true],
    [`+o`, NaN],
  ])("an own Symbol.toPrimitive runs in an interpreter conversion: %s", async (use, expected) => {
    const harness = await relaxedHarness(
      `import { define } from "host";
        export function read() { const o = {}; define(o); return ${use}; }`,
      {
        define: (o: object) => {
          Object.defineProperty(o, Symbol.toPrimitive, { value: (hint: string) => `PRIM:${hint}` });
        },
      },
      CLIENT,
    );
    expect(harness.invoke("read")).toEqual(expected);
  });

  test.each([
    `return o[k];`,
    `return o.s;`,
    `return { ...o };`,
    `const { ...r } = o; return r;`,
    `const { s, ...r } = o; return r;`,
  ])("a throwing getter's error is catchable: %s", async (use) => {
    const harness = await relaxedHarness(
      `import { define, k } from "host";
      export function read() { const o = {}; define(o); try { ${use} } catch (e) { return [e instanceof Error, e.message]; } }`,
      {
        k: harnessKey,
        define: (o: object) => {
          const get = (): never => {
            throw new Error("boom");
          };
          Object.defineProperty(o, "s", { get, enumerable: true });
          Object.defineProperty(o, harnessKey, { get, enumerable: true });
        },
      },
      CLIENT,
    );
    expect(harness.invoke("read")).toEqual([true, "boom"]);
  });
});

describe("strict interpretation keeps refusing Symbol keys", () => {
  test.each([`return o[k];`, `return { [k]: 1 };`, `const r = {}; r[k] = 1; return r;`])(
    "%s",
    async (body) => {
      const harness = await relaxedHarness(
        `export function read(o: object, k: symbol) { ${body} }`,
        {},
        { relaxed: false },
      );
      const refused = caught(() => harness.invoke("read", {}, Symbol("k")));
      expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    },
  );
});
