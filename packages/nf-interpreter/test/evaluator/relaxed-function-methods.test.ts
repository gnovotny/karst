// `call`, `apply` and `bind` on method references (`[].push`, `({}).toString`) and stdlib callables
// (`Math.max`, `parseInt`) in relaxed code: each case runs under the interpreter and natively, on
// both hosts' tables, and must agree or refuse with a code. Strict interpretation refuses them all.

import { describe, expect, test } from "vitest";

import { FuelMeter, isInterpError, type AllocLabel } from "../../src/evaluator/index";
import {
  caught,
  CLIENT_TABLE,
  frameFixture,
  relaxedHarness,
  SERVER_TABLE,
  stubAmbientValues,
} from "./relaxed-harness";

const CLIENT = { ambient: { table: CLIENT_TABLE, values: stubAmbientValues() } };
const SERVER = { ambient: { table: SERVER_TABLE, values: stubAmbientValues({}, SERVER_TABLE) } };
const HOSTS = [
  ["client", CLIENT],
  ["server", SERVER],
] as const;

/** What native JS returns for `body`. */
function native(body: string): unknown {
  // oxlint-disable-next-line no-new-func -- the reference side of a differential test
  return new Function(body)() as unknown;
}

async function interpreted(body: string, options: object): Promise<unknown> {
  const harness = await relaxedHarness(`export function read() { ${body} }`, {}, options);
  return harness.invoke("read");
}

const MATCHES_NATIVE: readonly string[] = [
  // stdlib callables
  `return Math.max.apply(null, [1, 3, 2]);`,
  `return [Math.max.apply(null, null), Math.max.apply(null)];`,
  `return Math.max.apply(null, { length: 2, 0: 4, 1: 9 });`,
  `return Math.max.apply(null, { length: "2", 0: 4, 1: 9, 2: 99 });`,
  `return Math.max.apply(null, { length: -1, 0: 4 });`,
  `return [Math.min.call(null, 3, 1), Math.abs.call(undefined, -2)];`,
  `return parseInt.call(null, "12");`,
  `const f = parseInt.bind(null, "ff"); return [f(16), f.name, f.length];`,
  `const p = Math.max.bind(null, 5); return [p(1, 9), p(1), p.name, p.length];`,
  `return Math.max.call.call(Math.max, null, 1, 2);`,
  // array members on authored arrays
  `const xs = [1]; return [[].push.call(xs, 2, 3), xs];`,
  `const xs = [1]; return [[].push.apply(xs, [2, 3]), xs];`,
  `return [3, 1, 2].toSorted.call([9, 8], (a, b) => a - b);`,
  `return [].reduce.apply([1, 2, 3], [(a, b) => a + b, 10]);`,
  `return [].slice.apply([1, 2, 3], [1]);`,
  `return [].concat.call([1], [2], 3);`,
  `return [].join.call([1, 2], "-");`,
  `return [].toString.call([1, [2]]);`,
  `const a = [1]; a.join = () => "own"; return [].toString.call(a);`,
  `const a = [1]; a.push = () => "own"; [].push.call(a, 2); return [a.length, a[1]];`,
  // array members on other receivers, which run natively
  `return [].slice.call({ length: 2, 0: "a", 1: "b" });`,
  `return [].map.call({ length: 2, 0: 1, 1: 2 }, (x) => x * 10);`,
  `const o = { length: 0 }; [].push.call(o, "a"); return o;`,
  `return [].slice.call("abc");`,
  `return [].map.call("abc", (c) => c + c);`,
  `return [].includes.call("abc", "b");`,
  `return [].toString.call({});`,
  `return [].slice.call(5);`,
  // record members on any receiver
  `return ({}).toString.call([]);`,
  `return [({}).toString.call("x"), ({}).toString.call(1), ({}).toString.call(true), ({}).toString.call(null), ({}).toString.call(undefined)];`,
  `const o = { toString: () => "own" }; return ({}).toString.call(o);`,
  `return [({}).hasOwnProperty.call([1], "0"), ({}).hasOwnProperty.call("ab", "1"), ({}).hasOwnProperty.call({ a: 1 }, "a")];`,
  `return ({}).propertyIsEnumerable.call([1], "length");`,
  `return [({}).isPrototypeOf.call({}, []), ({}).valueOf.call("x") === "x", typeof ({}).valueOf.call("x")];`,
  `return ({}).toLocaleString.call([1, [2, 3]]);`,
  // string members, the receiver converted as natively
  `return "".trim.call(" a ");`,
  `return ["".trim.call(5), "".toUpperCase.call(true), "".padStart.call(7, 3, "0")];`,
  `return "".trim.call({ toString() { return " o "; } });`,
  `return "".toUpperCase.call(["a", ["b"]]);`,
  `return "abc".replace.call("xbx", "b", (m) => m + m);`,
  `return "".replace.apply("aa", ["a", "b"]);`,
  `return "".split.call(12, "");`,
  `return ["".toString.call("x"), "".valueOf.call("y")];`,
  // number members
  `return (1).toFixed.call(2.5, 1);`,
  // function members of a method reference
  `return [[].push.call.name, [].push.call.length, [].push.apply.name, [].push.bind.name, Math.max.call.name];`,
  `return [typeof [].push.call, typeof [].push.bind([])];`,
  `return [].push.call.call([].push, [], 1);`,
  `const f = [].push.call.bind([].push); const xs = []; f(xs, 1); return xs;`,
  // bind
  `const xs = []; const f = xs.push.bind(xs); f(1); f(2, 3); return [xs, f.name, f.length];`,
  `const xs = []; const f = xs.push.bind(xs, 0); f(1); return [xs, f.name, f.length];`,
  `const ys = []; const f = [].push.bind(ys); f.call([9], 1); return ys;`,
  `const m = [1, 2].map.bind([3, 4]); return m((x) => x + 1);`,
  `const m = [].map.bind([3, 4], (x) => x + 1); return [m(), m.name, m.length];`,
  `const t = "".trim.bind(" a "); return [t(), t.name, t.length];`,
  `const s = ({}).toString.bind([]); return s();`,
  `const b = [].push.bind([]); const bb = b.bind(null, 1); return [bb(2), bb.name, bb.length];`,
  `const xs = []; [1, 2].forEach((x) => xs.push.bind(xs)(x)); return xs;`,
  `const f = (a, b) => a + b; return f.apply(null, { length: 2, 0: 1, 1: 2 });`,
  // constructor-sensitive statics with a receiver that is not an interpreted function
  `return [Array.of.call(null, 1), Array.of.call({}, 2), Array.from.call(undefined, [3])];`,
  // Reflect.apply and Reflect.construct with a host target, or an interpreted function as an argument
  `return [Reflect.apply(Math.max, null, [1, 3]), Reflect.apply(Array.of, null, [1])];`,
  `return Reflect.apply((a, b) => a + b, null, [1, 2]);`,
  `return Reflect.construct(Map, [[[1, 2]]]).get(1);`,
];

/** Native throws that a `try` catches, by constructor name. */
const CATCHABLE: readonly string[] = [
  `"".trim.call(null);`,
  `"".trim.call(undefined);`,
  `"".trim.call(Symbol("s"));`,
  `({}).hasOwnProperty.call(null, "x");`,
  `(1).toFixed.call("2");`,
  `[].push.call(Object.freeze([]), 1);`,
  `const xs = Object.freeze([]); xs.push.bind(xs)(1);`,
  `[].slice.call(null);`,
  `[].push.call(undefined, 1);`,
  `[].map.call([1], 5);`,
  `Math.max.apply(null, "ab");`,
  `Math.max.apply(null, 5);`,
  `Math.max.apply(null, { length: Symbol("s") });`,
  `[].map.call([1], () => { throw new RangeError("mine"); });`,
  `"".toString.call({});`,
  `"".valueOf.call(5);`,
];

const thrownName = (body: string): string =>
  `try { ${body} return "none"; } catch (e) { return e.name; }`;

describe.each(HOSTS)("%s: call, apply and bind agree with native JS", (_host, options) => {
  test.each(MATCHES_NATIVE)("%s", async (body) => {
    expect(await interpreted(body, options)).toEqual(native(body));
  });

  test.each(CATCHABLE)("the native throw is catchable: %s", async (body) => {
    const expected = native(thrownName(body));
    expect(expected).not.toBe("none");
    expect(await interpreted(thrownName(body), options)).toBe(expected);
  });
});

describe("a receiver or list native cannot match exactly refuses", () => {
  test.each([
    `({}).toString.call(() => 1);`,
    `({}).hasOwnProperty.call(function f() {}, "prototype");`,
    `[].slice.call(() => 1);`,
    `"".trim.call(() => 1);`,
    `"".trim.call([() => 1]);`,
    `[].push.call([].push, 1);`,
    `({}).toString.call(Math.max);`,
    `({}).toLocaleString.call([() => 1]);`,
    `Math.max.apply(null, { length: { valueOf: () => 1 }, 0: 5 });`,
    `Math.max.apply(null, () => 1);`,
    `new ([].push.bind([]))();`,
    `function F() {} Array.of.call(F, 1);`,
    `function F() {} Array.of.apply(F, [1]);`,
    `function F() {} Array.of.bind(F)(1);`,
    `function F() {} Array.from.call(F, [1]);`,
    `function F() {} Array.of.call.call(Array.of, F, 1);`,
    `const F = () => 1; Promise.resolve.call(F, 1);`,
    `function F() {} Reflect.apply(Array.of, F, [1]);`,
    `function F() {} Reflect.apply(Array.from, F, [[1]]);`,
    `function F() {} Reflect.apply(Reflect.apply, null, [Array.of, F, [1]]);`,
    `Reflect.apply(Object.getPrototypeOf(Math.max).toString, () => 1, []);`,
    `function F() {} Reflect.construct(F, []);`,
    `function F() {} Reflect.construct(Map, [], F);`,
    `const F = () => 1; Reflect.apply(Reflect.construct, null, [Map, [], F]);`,
  ])("%s", async (body) => {
    for (const [, options] of HOSTS) {
      const harness = await relaxedHarness(
        `export function read() { try { ${body} return "ran"; } catch { return "caught"; } }`,
        {},
        options,
      );
      const refused = caught(() => harness.invoke("read"));
      expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    }
  });
});

test.each(HOSTS)(
  "%s: Reflect.construct builds an interpreted class as natively",
  async (_host, options) => {
    const harness = await relaxedHarness(
      `class C { a: number; constructor() { this.a = 1; } m() { return 2; } }
class D extends C {}
export function read() {
  const c = Reflect.construct(C, []);
  const d = Reflect.construct(C, [], D);
  const m = Reflect.construct(Map, [], C);
  return [c.a, c instanceof C, d instanceof D, d.m(), m instanceof C, m instanceof Map];
}`,
      {},
      options,
    );
    expect(harness.invoke("read")).toEqual([1, true, true, 2, true, false]);
  },
);

describe("live receivers run the native member", () => {
  const SOURCE = `
    export function own(o: object, k: string) { return ({}).hasOwnProperty.call(o, k); }
    export function sliced(list: unknown) { return [].slice.call(list, 1); }
    export function mapped(list: unknown) { return [].map.call(list, (x) => x + 1); }
    export function trimmed(o: unknown) { return "".trim.call(o); }
    export function tagged(o: unknown) { return ({}).toString.call(o); }
    export function spread(list: unknown) { return Math.max.apply(null, list); }
  `;

  test.each(HOSTS)("%s", async (_host, options) => {
    const harness = await relaxedHarness(SOURCE, {}, options);
    const record = Object.create({ inherited: 1 }) as Record<string, unknown>;
    record.mine = 1;
    expect(harness.invoke("own", record, "mine")).toBe(true);
    expect(harness.invoke("own", record, "inherited")).toBe(false);
    expect(harness.invoke("sliced", { length: 3, 0: "a", 1: "b", 2: "c" })).toEqual(["b", "c"]);
    expect(harness.invoke("sliced", new Set([1]))).toEqual([]);
    expect(harness.invoke("mapped", [1, 2])).toEqual([2, 3]);
    expect(harness.invoke("trimmed", { toString: () => " t " })).toBe("t");
    expect(harness.invoke("tagged", new Map())).toBe("[object Map]");
    expect(harness.invoke("spread", { length: 2, 0: 3, 1: 8 })).toBe(8);
    expect(harness.invoke("spread", [3, 8])).toBe(8);
  });
});

test.each(HOSTS)(
  "%s: a constructor-sensitive static constructs a class receiver",
  async (_host, options) => {
    const harness = await relaxedHarness(
      `class C { n: number; constructor(n: number) { this.n = n; } }
       export function read() { return [Array.of.call(C, 7).n, Array.from.call(C, [1, 2]).length]; }`,
      {},
      options,
    );
    expect(harness.invoke("read")).toEqual([1, 2]);
  },
);

describe("a method reference crosses to a host as the native function, detached", () => {
  const SOURCE = `
    export async function detached() {
      const xs: number[] = [];
      return Promise.resolve(1).then(xs.push).then(() => "ran", (e) => e.name);
    }
    export function held(host: (o: { f: unknown; g: unknown[] }) => unknown) {
      const xs = [1];
      return host({ f: xs.push, g: [({}).hasOwnProperty] });
    }
    export function stored() {
      const xs = [1];
      const o = { f: xs.push };
      o.f(2);
      return [xs, o];
    }
    export async function rebound(p: Promise<number>) {
      const g = await p.then(Math.max.bind.bind(Math.max, null));
      return [typeof g, g(1, 5), g(1, 9)];
    }
  `;

  test.each(HOSTS)("%s", async (_host, options) => {
    const harness = await relaxedHarness(SOURCE, {}, options);
    expect(await (harness.invoke("detached") as Promise<unknown>)).toBe("TypeError");
    expect(
      harness.invoke("held", (o: { f: unknown; g: unknown[] }) => [
        o.f === Array.prototype.push,
        o.g[0] === Object.prototype.hasOwnProperty,
      ]),
    ).toEqual([true, true]);
    // Natively `o.f(2)` pushes onto `o`, its receiver.
    expect(harness.invoke("stored")).toEqual(
      native(`const xs = [1]; const o = { f: xs.push }; o.f(2); return [xs, o];`),
    );
    expect(await (harness.invoke("rebound", Promise.resolve(3)) as Promise<unknown>)).toEqual([
      "function",
      5,
      9,
    ]);
  });
});

describe("a bound method crosses to a host as a callable", () => {
  const SOURCE = `
    export async function settled(p: Promise<number>) {
      const xs: number[] = [];
      await p.then(xs.push.bind(xs));
      return xs;
    }
    export function handed(host: (f: unknown) => unknown) {
      const xs = [1];
      return [host(xs.push.bind(xs, 7)), xs];
    }
    export function stored(host: (fs: unknown[]) => unknown) {
      return host([Math.max.bind(null, 4), "".trim.bind(" s ")]);
    }
  `;

  test.each(HOSTS)("%s", async (_host, options) => {
    const harness = await relaxedHarness(SOURCE, {}, options);
    expect(await (harness.invoke("settled", Promise.resolve(5)) as Promise<unknown>)).toEqual([5]);
    const shape = (f: unknown) =>
      typeof f === "function"
        ? [f.name, f.length, (f as (...a: unknown[]) => unknown).call({ ignored: true }, 8, 9)]
        : "not callable";
    expect(harness.invoke("handed", shape)).toEqual([
      ["bound push", 0, 4],
      [1, 7, 8, 9],
    ]);
    expect(
      harness.invoke("stored", (fs: unknown[]) => fs.map((f) => (f as () => unknown)())),
    ).toEqual([4, "s"]);
  });
});

describe("call, apply and bind are metered as a direct call", () => {
  const fuelOf = async (body: string): Promise<number> => {
    const harness = await relaxedHarness(
      `export function read() { const xs = [1, 2]; const s = " a "; ${body} }`,
      {},
      CLIENT,
    );
    const meter = new FuelMeter(1_000_000);
    harness.instance.invoke("read", [], { ...frameFixture(), meter });
    return meter.used;
  };

  // `X.call(r, ...)` costs `X(...)` plus reading `call` and evaluating the receiver `r`.
  test.each([
    [`return xs.push(1);`, `return xs.push.call(xs, 1);`],
    [`return xs.map((x) => x);`, `return xs.map.call(xs, (x) => x);`],
    [`return s.trim();`, `return s.trim.call(s);`],
    [`return Math.max(1, 2);`, `return Math.max.call(null, 1, 2);`],
  ])("%s and %s", async (direct, viaCall) => {
    expect((await fuelOf(viaCall)) - (await fuelOf(direct))).toBe(2);
  });

  // A bound call costs the direct call, less its member read, once the bound function exists.
  test.each([
    [`const f = xs.push.bind(xs); return xs.push(1);`, `const f = xs.push.bind(xs); return f(1);`],
    [
      `const f = Math.max.bind(null); return Math.max(1);`,
      `const f = Math.max.bind(null); return f(1);`,
    ],
  ])("%s and %s", async (direct, bound) => {
    expect((await fuelOf(direct)) - (await fuelOf(bound))).toBe(1);
  });

  test("a callback passed through call runs on the invocation's meter", async () => {
    const harness = await relaxedHarness(
      `export function read() { const a = []; for (let i = 0; i < 100000; i++) a.push(i);
         try { return [].map.call(a, (x) => x + 1); } catch { return "caught"; } }`,
      {},
      CLIENT,
    );
    const aborted = caught(() => harness.instance.invoke("read", [], frameFixture(50_000)));
    expect(isInterpError(aborted) && aborted.code).toBe("KST_FUEL_EXHAUSTED");
  });

  test("an apply list charges per element", async () => {
    const short = await fuelOf(`return Math.max.apply(null, [1]);`);
    const long = await fuelOf(`return Math.max.apply(null, [1, 2, 3, 4, 5, 6, 7, 8, 9]);`);
    // Eight more literal elements and eight more list steps.
    expect(long - short).toBeGreaterThanOrEqual(16);
  });

  test("a string member charges what it builds on a converted live receiver", async () => {
    const harness = await relaxedHarness(
      `export function read(o: unknown) { return "".repeat.call(o, 1000); }`,
      {},
      CLIENT,
    );
    const strings: number[] = [];
    const frame = {
      ...frameFixture(),
      alloc: (label: AllocLabel, n: number) => {
        if (label === "string") strings.push(n);
      },
    };
    const value = harness.instance.invoke("read", [{ toString: () => "ab" }], frame).value;
    expect(value).toBe("ab".repeat(1000));
    expect(strings).toContain(2000);
  });

  test("bind allocates one closure and slice.call its fresh array", async () => {
    const harness = await relaxedHarness(
      `export function bound() { return [].push.bind(null); }
       export function sliced() { const xs = [1, 2, 3]; return [].slice.call(xs, 1); }`,
      {},
      CLIENT,
    );
    const events: [AllocLabel, number][] = [];
    const frame = () => ({
      ...frameFixture(),
      alloc: (label: AllocLabel, n: number) => {
        events.push([label, n]);
      },
    });
    harness.instance.invoke("bound", [], frame());
    expect(events.filter(([label]) => label === "closure")).toEqual([["closure", 1]]);
    events.length = 0;
    harness.instance.invoke("sliced", [], frame());
    expect(events).toContainEqual(["array", 2]);
  });
});

describe("strict interpretation still refuses", () => {
  test.each([
    `return [].push.call([], 1);`,
    `return Math.max.apply(null, [1]);`,
    `const xs = []; return xs.push.bind(xs);`,
    `return ({}).toString.call([]);`,
    `return "".trim.call(" a ");`,
    `return [1, 2].map(Math.max);`,
    `return [].hasOwnProperty;`,
  ])("%s", async (body) => {
    const harness = await relaxedHarness(
      `export function read() { ${body} }`,
      {},
      { relaxed: false },
    );
    const refused = caught(() => harness.invoke("read"));
    expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
  });
});
