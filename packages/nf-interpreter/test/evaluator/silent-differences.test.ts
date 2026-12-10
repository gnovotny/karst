// A value native code gives that the interpreter cannot reproduce exactly refuses with a code; it
// is never a different value. Each case runs under the relaxed interpreter on both hosts' tables,
// and under strict interpretation, against native JS: it matches native or refuses with the code
// its row names for that profile.

import { describe, expect, test } from "vitest";

import { isInterpError } from "../../src/evaluator/errors";
import { compileFnClosure, Interpreter } from "../../src/evaluator/index";
import { nf } from "./helpers";
import { CLIENT_TABLE, relaxedHarness, SERVER_TABLE, stubAmbientValues } from "./relaxed-harness";

const CLIENT = { ambient: { table: CLIENT_TABLE, values: stubAmbientValues() } };
const SERVER = { ambient: { table: SERVER_TABLE, values: stubAmbientValues({}, SERVER_TABLE) } };
const STRICT = { relaxed: false };

/** A throw as its name and message, so both sides compare as values. */
const settled = (body: string): string =>
  `try { ${body} } catch (e) { return ["threw", e.name, e.message]; }`;

function native(body: string): unknown {
  // oxlint-disable-next-line no-new-func -- the reference side of a differential test
  return new Function(settled(body))() as unknown;
}

/** The entry's value, or `{ refused: code }` for an interpreter refusal. */
async function interpreted(source: string, options: object): Promise<unknown> {
  const harness = await relaxedHarness(source, {}, options);
  try {
    return await harness.invoke("read");
  } catch (error) {
    if (isInterpError(error)) return { refused: error.code };
    throw error;
  } finally {
    harness.instance.dispose();
  }
}

/** A row: the body, and the code a profile refuses it with; no code means it matches native. */
type Row = readonly [body: string, refused?: string];

const NAMED: readonly Row[] = [
  // NamedEvaluation: an anonymous function takes the name of what it initializes
  [`const f = () => 1; const g = function () {}; return [f.name, g.name];`],
  [
    `const o = { g: () => 1, ["k" + 1]: () => 1, 2: function () {} }; return [o.g.name, o.k1.name, o[2].name];`,
  ],
  [`function h(a = () => 1) { return a.name; } return h();`],
  [
    `const { a = () => 1, x: y = () => 1 } = {}; const [b = () => 1] = []; return [a.name, y.name, b.name];`,
  ],
  [`let x; x = () => 1; return x.name;`],
  [`const f = (() => 1); const g = f; return g.name;`],
  // no NamedEvaluation: a member write, an array element, an own name
  [
    `const o = {}; o.k = () => 1; const f = function own() {}; return [o.k.name, [() => 1][0].name, f.name];`,
  ],
  [`const f = () => 1; return [f.length, ((a, b = 1) => a).length];`],
];

/** A method reference compares as the native function it names, stored or freshly read (#1494). */
const METHOD_IDENTITY: readonly Row[] = [
  [
    `const a = [1]; const o = { pub: a.push }; return [o.pub === a.push, o.pub !== a.push, a.push === a.push, Object.is(o.pub, a.push)];`,
  ],
  [
    `const a = [1]; const o = { pub: a.push }; return [[o.pub].includes(a.push), [a.push].includes(o.pub), [o.pub].indexOf(a.push)];`,
  ],
  [
    `const a = [1]; const o = { pub: a.push }; switch (a.push) { case o.pub: return "matched"; default: return "missed"; }`,
  ],
  [
    `return [[].push === [1].push, "a".toUpperCase === "b".toUpperCase, [].push === [].pop, (1).toFixed === (2).toFixed];`,
  ],
];

const RELAXED_NAMED: readonly Row[] = [
  [
    `const o = { [Symbol("s")]: () => 1, [Symbol()]: () => 1 }; return Object.getOwnPropertySymbols(o).map((s) => o[s].name);`,
  ],
  [`const h = async () => 1; const f = () => 1; return [h.name, f.bind(null).name];`],
];

const RELAXED: readonly Row[] = [
  // `in` finds what native code finds on the realm prototype, as a read of the member does
  [
    `return ["toString" in {}, "map" in [], "hasOwnProperty" in {}, "toSorted" in [], "valueOf" in [], "x" in {}, "x" in [], "length" in []];`,
  ],
  [
    `const f = () => 1; const o = { m() {} }; return ["name" in f, "length" in f, "call" in f, "x" in f, "prototype" in f, "prototype" in o.m];`,
  ],
  [`return "constructor" in {};`, "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
  [`function g() {} return "prototype" in g;`, "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
  [`return "__defineGetter__" in {};`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`const f = async function g() {}; return ["prototype" in f, "prototype" in (async () => 1)];`],
  [`function g() {} return ["prototype" in g.bind(null), "prototype" in (() => 1).bind(null)];`],
  [`const f = () => 1; return "toString" in f;`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  // an interpreted function's text is its source, which the interpreter does not have
  [`const f = () => 1; return String(f);`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`const f = () => 1; return "" + f;`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  ["const f = () => 1; return `${f}`;", "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`const f = () => 1; return f + 1;`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`const f = () => 1; return [f].join();`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`const f = () => 1; return String([f]);`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`const f = () => 1; return [f].map(String);`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`const f = () => 1; return encodeURIComponent(f);`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [
    `const f = () => 1; return new URLSearchParams({ a: f }).toString();`,
    "KST_INTERPRETED_FORM_UNSUPPORTED",
  ],
  [
    `const f = () => 1; return Object.getPrototypeOf([]).toString.call([f]);`,
    "KST_INTERPRETED_FORM_UNSUPPORTED",
  ],
  [
    `const f = () => 1; return Object.getPrototypeOf(f).toString.call(f);`,
    "KST_INTERPRETED_FORM_UNSUPPORTED",
  ],
  [
    `const f = () => 1; return Object.getPrototypeOf(f).toString.bind(f)();`,
    "KST_INTERPRETED_FORM_UNSUPPORTED",
  ],
  [`const f = () => 1; return String(f.bind(null));`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`const o = { m() {} }; return String(o.m);`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  // the exposed function's own Symbol.toPrimitive is the interpreter's; native functions have none
  [
    `const f = () => 1; return Object.getOwnPropertySymbols(f);`,
    "KST_INTERPRETED_FORM_UNSUPPORTED",
  ],
  [
    `const f = () => 1; return Object.getOwnPropertyDescriptor(f, Symbol.toPrimitive);`,
    "KST_INTERPRETED_FORM_UNSUPPORTED",
  ],
  [
    `const f = () => 1; return [Object.getOwnPropertyDescriptor(f, "name").value, Object.getOwnPropertySymbols({}).length];`,
  ],
  [
    `const f = () => 1; const g = new Map([[1, f]]).get(1); return [typeof g[Symbol.toPrimitive], Symbol.toPrimitive in g];`,
  ],
  // a method reference converts as the native member it names
  ["return [\"\" + [].push, `${''.trim}`, [].push == String([].push), String([].push)];"],
  // joins: the separator converts before the cycle check, as engines do
  [`const a = [1, 2]; return a.join({ toString() { return "<" + a.join() + ">"; } });`],
  [
    `const a = [1]; a.push(a); return [a.join(), "" + a, a.toLocaleString(), [a, [a]].toLocaleString()];`,
  ],
  [`const o = { toString() { return a.join(); } }; const a = [1, o]; return [a.join(), "" + o];`],
  // an engine join and an interpreted join of one array do not see each other's cycle check
  [
    `const a = [1]; a.push({ toString() { return a.join(); } }); return String(a);`,
    "KST_INTERPRETED_FORM_UNSUPPORTED",
  ],
  [
    `const a = [1]; a.push({ toString() { return a.join(); } }); return encodeURIComponent(a);`,
    "KST_INTERPRETED_FORM_UNSUPPORTED",
  ],
  [
    `const a = [1]; a.push({ toString() { return String(a); } }); return a.join();`,
    "KST_INTERPRETED_FORM_UNSUPPORTED",
  ],
  [
    `const a = [1]; a.push({ toString() { return "x".concat(a); } }); return a.join();`,
    "KST_INTERPRETED_FORM_UNSUPPORTED",
  ],
  // natively no cycle, but the host converting an element of the array it joins refuses too
  [
    `const o = { toString() { return a.join(); } }; const a = [1, o]; return String(o);`,
    "KST_INTERPRETED_FORM_UNSUPPORTED",
  ],
  // Symbols answer as natively
  [`const s = Symbol("z"); return [s.description, s.toString(), String(s), Symbol().description];`],
  [`return "" + Symbol("z");`],
];

const SERVER_ONLY: readonly Row[] = [
  // the clone error would name the function by the interpreter's own source
  [`return structuredClone({ f: () => 1 });`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`return structuredClone(new Map([[1, [() => 1]]]));`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`return structuredClone({ n: 1, s: "x", d: [1, { e: null }] });`],
];

const STRICT_ROWS: readonly Row[] = [
  [`return ["map" in [], "x" in {}, "x" in [], "length" in [], "0" in [1]];`],
  // strict code has no record `toString`, so it refuses where native finds one
  [`return "toString" in {};`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`return "toSorted" in [];`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`const f = () => 1; return "call" in f;`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`const f = () => 1; return String(f);`, "KST_VALUE_HAS_NO_TEXT"],
  [`const f = () => 1; return "" + f;`, "KST_VALUE_HAS_NO_TEXT"],
  ["const f = () => 1; return `${f}`;", "KST_VALUE_HAS_NO_TEXT"],
  // the default sort order converts each function to its source text
  [`const f = () => 1; const g = () => 2; return [f, g].sort().length;`, "KST_VALUE_HAS_NO_TEXT"],
  // an interpreted error has no stack, where a native one has
  [`const e = new Error("m"); return "stack" in e;`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`const e = new Error("m"); return typeof e.stack;`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`try { null.x; } catch (e) { return typeof e.stack; }`, "KST_INTERPRETED_FORM_UNSUPPORTED"],
  [`const e = new Error("m"); return [e.message, e.name, "message" in e, "cause" in e];`],
];

async function expectRow(
  source: string,
  body: string,
  refused: string | undefined,
  options: object,
) {
  expect(await interpreted(source, options), body).toEqual(
    refused === undefined ? native(body) : { refused },
  );
}

const entry = (body: string): string => `export function read() { ${settled(body)} }`;

const cases = (rows: readonly Row[]) => rows.map(([body, refused]) => ({ body, refused }));

describe("silent differences match native or refuse with a code", () => {
  test.each(cases([...NAMED, ...METHOD_IDENTITY, ...RELAXED_NAMED, ...RELAXED]))(
    "relaxed: $body",
    async ({ body, refused }) => {
      for (const options of [CLIENT, SERVER]) await expectRow(entry(body), body, refused, options);
    },
  );

  test.each(cases(SERVER_ONLY))("relaxed server: $body", async ({ body, refused }) => {
    await expectRow(entry(body), body, refused, SERVER);
  });

  test.each(cases([...NAMED, ...METHOD_IDENTITY, ...STRICT_ROWS]))(
    "strict: $body",
    async ({ body, refused }) => {
      await expectRow(entry(body), body, refused, STRICT);
    },
  );

  test("a host method a public or #private field stores equals a fresh read (#1494)", async () => {
    const source = `class Holder {
        pub: unknown;
        #priv: unknown;
        constructor(a: number[]) { this.pub = a.push; this.#priv = a.push; }
        check(a: number[]) {
          return [this.pub === a.push, this.#priv === a.push, this.#priv !== a.push, Object.is(this.pub, a.push), this.pub === this.#priv];
        }
      }
      export function read() { const a = [1]; return new Holder(a).check(a); }`;
    for (const options of [CLIENT, SERVER])
      expect(await interpreted(source, options)).toEqual([true, true, false, true, true]);
  });

  test("a class names its fields' functions, converts by its own statics, and has no text", async () => {
    const source = `class C { m = () => 1; static s = () => 2; k = function () {}; }
      class D extends C {}
      class S { static toString() { return "S!"; } static valueOf() { return 7; } }
      export function read() { const c = new C(); return [c.m.name, C.s.name, c.k.name]; }
      export function statics() { return [String(S), S + 1, \`\${S}\`, [S].join(), encodeURIComponent(S)]; }
      export function text() { return String(C); }
      export function sum() { return D + 1; }
      export function own() { return typeof C[Symbol.toPrimitive]; }
      export function has() { return Symbol.toPrimitive in D; }
      export function listed() { return Object.getOwnPropertySymbols(D); }`;
    for (const options of [CLIENT, SERVER]) {
      const harness = await relaxedHarness(source, {}, options);
      try {
        expect(await harness.invoke("read")).toEqual(["m", "s", "k"]);
        expect(await harness.invoke("statics")).toEqual(["S!", 8, "S!", "S!", "S!"]);
        for (const entry of ["text", "sum", "own", "has", "listed"])
          expect(() => harness.invoke(entry), entry).toThrow(
            expect.objectContaining({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" }),
          );
      } finally {
        harness.instance.dispose();
      }
    }
  });

  test("a module-level async function has no prototype", async () => {
    const source = `async function a() {} export function read() { return "prototype" in a; }`;
    for (const options of [CLIENT, SERVER]) expect(await interpreted(source, options)).toBe(false);
  });

  test("shaping an exposed function redefines a name or length that is not native-shaped", async () => {
    const closure = compileFnClosure(await nf("const f = () => 7; f;"));
    const shaped = { value: undefined, writable: false, enumerable: false, configurable: true };
    for (const [key, value] of [
      ["name", "f"],
      ["length", 0],
    ] as const) {
      for (const attributes of [
        { writable: true, enumerable: false },
        { writable: false, enumerable: true },
      ]) {
        const handle = function () {};
        Object.defineProperty(handle, key, { value, configurable: true, ...attributes });
        new Interpreter().shapeExposedHandle(handle, closure);
        expect(Object.getOwnPropertyDescriptor(handle, key), key).toEqual({ ...shaped, value });
      }
    }
    // A non-configurable own one stays as it is.
    const fixed = function () {};
    Object.defineProperty(fixed, "name", { value: "x", writable: true, configurable: false });
    new Interpreter().shapeExposedHandle(fixed, closure);
    expect(Object.getOwnPropertyDescriptor(fixed, "name")).toEqual({
      value: "x",
      writable: true,
      enumerable: false,
      configurable: false,
    });
  });

  test("a name passes through an erased assertion", async () => {
    const source = entry(`const f = (() => 1) as unknown as () => number; return f.name;`);
    for (const options of [CLIENT, SERVER]) expect(await interpreted(source, options)).toBe("f");
  });

  test("an exposed function refuses every host conversion, however host code reaches it", async () => {
    const harness = await relaxedHarness(
      "export function read() { return [() => 1, { m() {} }]; }",
      {},
      SERVER,
    );
    try {
      const [handle, record] = (await harness.invoke("read")) as [Function, { m: Function }];
      expect(handle.name).toBe("");
      expect(record.m.name).toBe("m");
      for (const convert of [
        () => String(handle),
        () => `${record.m as unknown as string}`,
        () => [handle].join(),
        () => Number(handle),
      ])
        expect(convert).toThrow(
          expect.objectContaining({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" }),
        );
      // The refusal is no own key a key walk or a spread sees.
      expect(Object.keys(handle)).toEqual([]);
      expect(Object.getOwnPropertyNames(handle).sort()).toEqual(["length", "name"]);
    } finally {
      harness.instance.dispose();
    }
  });

  test("strict code refuses a host Symbol's members and converts it as natively", async () => {
    const symbol = Symbol("h");
    for (const [body, expected] of [
      [`return s.description;`, { refused: "KST_INTERPRETED_FORM_UNSUPPORTED" }],
      [`return s.toString();`, { refused: "KST_INTERPRETED_FORM_UNSUPPORTED" }],
      [`return s.foo;`, undefined],
      [`return typeof s;`, "symbol"],
      [`return "" + s;`, ["threw", "TypeError", "Cannot convert a Symbol value to a string"]],
    ] as const) {
      const harness = await relaxedHarness(
        `import { s } from "x"; ${entry(body)}`,
        { s: symbol },
        STRICT,
      );
      try {
        let outcome: unknown;
        try {
          outcome = await harness.invoke("read");
        } catch (error) {
          if (!isInterpError(error)) throw error;
          outcome = { refused: error.code };
        }
        expect(outcome, body).toEqual(expected);
      } finally {
        harness.instance.dispose();
      }
    }
  });
});
