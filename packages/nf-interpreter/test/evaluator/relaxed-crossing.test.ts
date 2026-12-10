// Relaxed crossing mode.
// Live host references and exception identity through the shared evaluator.
// Ordinary instantiation (`relaxed: false`) keeps copy/freeze/recode.

import { runInNewContext } from "node:vm";

import type { NfRecordView, NormNode } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import {
  FuelMeter,
  HostDiagnostic,
  isClosure,
  isInterpError,
  isUncaughtThrow,
  mintCallableHandleDiagnostic,
  mintInterpreterHostAbort,
  runtimeErrorOrigin,
} from "../../src/evaluator/index";
import {
  caught,
  frameFixture,
  relaxedHarness,
  SERVER_TABLE,
  stubAmbientValues,
} from "./relaxed-harness";

describe("relaxed live references", () => {
  test("an imported store is the live host object: later host writes are visible", async () => {
    const reads: PropertyKey[] = [];
    const target = { count: 1, list: [1, 2] };
    const store = new Proxy(target, {
      get(object, key, receiver) {
        reads.push(key);
        return Reflect.get(object, key, receiver);
      },
    });
    const harness = await relaxedHarness(
      `
        import { store } from "app-state";
        let saved = null;
        export function keep() { saved = store; return saved === store; }
        export function readSaved() { return saved.count; }
        export function length() { return store.list.length; }
        export function same(value: unknown) { return value === store; }
      `,
      { store },
    );

    expect(harness.invoke("keep")).toBe(true);
    expect(harness.invoke("readSaved")).toBe(1);
    target.count = 5;
    expect(harness.invoke("readSaved")).toBe(5);
    target.list.push(3);
    expect(harness.invoke("length")).toBe(3);
    expect(reads).toContain("list");
    expect(harness.invoke("same", store)).toBe(true);
    expect(Object.isFrozen(target)).toBe(false);
  });

  test("prototype getters and methods run with the live receiver", async () => {
    class Counter {
      n = 1;
      get doubled(): number {
        return this.n * 2;
      }
      increment(): number {
        return ++this.n;
      }
    }
    const counter = new Counter();
    const harness = await relaxedHarness(
      `
        import { counter } from "app-state";
        export function bump() { counter.increment(); return counter.doubled; }
        export function write() { counter.n = 10; counter.n += 1; return counter.n; }
      `,
      { counter },
    );

    expect(harness.invoke("bump")).toBe(4);
    expect(counter.n).toBe(2);
    expect(harness.invoke("write")).toBe(11);
    expect(counter.n).toBe(11);
  });

  test("a host setter receives an unfrozen interpreted value and a callable updater", async () => {
    const seen: unknown[] = [];
    let count = 1;
    const setItems = (items: unknown): void => {
      seen.push(items);
    };
    const setCount = (next: unknown): void => {
      seen.push(next);
      count =
        typeof next === "function" ? (next as (value: number) => number)(count) : (next as number);
    };
    const harness = await relaxedHarness(
      `
        import { setItems, setCount } from "app-state";
        export function add() { const item = { name: "x", tags: ["a"] }; setItems([item]); return item; }
        export function increment() { setCount((value: number) => value + 1); }
      `,
      { setItems, setCount },
    );

    const returned = harness.invoke("add") as { name: string };
    const sent = seen[0] as Array<{ name: string; tags: string[] }>;
    expect(sent).toEqual([{ name: "x", tags: ["a"] }]);
    expect(Object.isFrozen(sent)).toBe(false);
    expect(Object.isFrozen(sent[0])).toBe(false);
    expect(Object.isFrozen(sent[0]!.tags)).toBe(false);
    // Interpreted objects cross by identity.
    expect(sent[0]).toBe(returned);

    harness.invoke("increment");
    expect(count).toBe(2);
    const updater = seen[1];
    expect(typeof updater).toBe("function");
    expect(isClosure(updater)).toBe(false);
    expect(harness.entries.count).toBe(1);
  });

  test("a host array method runs with an interpreted callback and tracks proxy reads", async () => {
    const reads: PropertyKey[] = [];
    const rows = new Proxy([{ name: "a" }, { name: "b" }], {
      get(object, key, receiver) {
        reads.push(key);
        return Reflect.get(object, key, receiver);
      },
    });
    const items = (): unknown => rows;
    const harness = await relaxedHarness(
      `
        import { items } from "app-state";
        export function labels() { return items().map((item: { name: string }) => item.name + "!"); }
        export function iterate() { const out: string[] = []; for (const item of items()) out.push(item.name); return out; }
      `,
      { items },
    );

    expect(harness.invoke("labels")).toEqual(["a!", "b!"]);
    expect(reads).toEqual(expect.arrayContaining(["map", "length", "0", "1"]));
    expect(harness.entries.count).toBe(2);
    expect(harness.invoke("iterate")).toEqual(["a", "b"]);
  });

  test("a helper's array callback runs on its parameter, as a declaration and a const arrow", async () => {
    const harness = await relaxedHarness(
      `
        function names(rows) { return rows.filter((r) => r.ok).map((r) => r.name); }
        const sorted = (rows) => rows.toSorted((a, b) => b.at - a.at).map((r) => r.name);
        export function declared(rows) { return names(rows); }
        export function arrow(rows) { return sorted(rows); }
        export function authored() { return [names([{ ok: true, name: "x" }]), sorted([{ at: 1, name: "y" }, { at: 2, name: "z" }])]; }
      `,
      {},
      { ambient: { table: SERVER_TABLE, values: stubAmbientValues({}, SERVER_TABLE) } },
    );
    const rows = [
      { ok: true, at: 1, name: "a" },
      { ok: false, at: 3, name: "b" },
      { ok: true, at: 2, name: "c" },
    ];

    expect(harness.invoke("declared", rows)).toEqual(["a", "c"]);
    expect(harness.invoke("arrow", rows)).toEqual(["b", "c", "a"]);
    expect(harness.invoke("authored")).toEqual([["x"], ["z", "y"]]);
  });

  test("a block `let` without initializer binds undefined", async () => {
    const harness = await relaxedHarness(
      "export function get() { let box: number; const before = box; box = 2; return [before, box]; }",
      {},
    );

    expect(harness.invoke("get")).toEqual([undefined, 2]);
  });

  test("a returned native Promise passes back out by identity", async () => {
    const promise = Promise.resolve(1);
    const harness = await relaxedHarness(
      `
        import { load } from "app-state";
        export function get() { return load(); }
      `,
      { load: () => promise },
    );

    expect(harness.invoke("get")).toBe(promise);
  });
});

describe("relaxed exception identity", () => {
  class NotReady extends Error {}
  const source = `
    import { store, NotReady, fail } from "app-state";
    export function probe() { try { return store.value; } catch (error) { return error; } }
    export function isPending() { try { store.value; return false; } catch (error) { return error instanceof NotReady; } }
    export function leak() { return store.value; }
    export function callFail() { try { fail(); return "none"; } catch (error) { return error; } }
    export function authored() { throw "boom"; }
  `;

  function hostValues(thrown: unknown, failure: unknown = thrown) {
    return {
      store: {
        get value(): never {
          throw thrown;
        },
      },
      NotReady,
      fail: (): never => {
        throw failure;
      },
    };
  }

  test("a host throw reaches interpreted catch and escapes an entry as the same object", async () => {
    const pending = new NotReady("pending");
    const harness = await relaxedHarness(source, hostValues(pending));

    expect(harness.invoke("probe")).toBe(pending);
    expect(harness.invoke("isPending")).toBe(true);
    expect(harness.invoke("callFail")).toBe(pending);
    expect(caught(() => harness.invoke("leak"))).toBe(pending);
    expect(caught(() => harness.invoke("authored"))).toBe("boom");
  });

  test("host aborts stay coded and uncatchable", async () => {
    const diagnostic = mintCallableHandleDiagnostic("retired-instance");
    const harness = await relaxedHarness(
      `
        import { store, NotReady, fail } from "app-state";
        export function spin() { try { while (true) {} } catch (error) { return "caught"; } }
        export function callFail() { try { fail(); return "none"; } catch (error) { return "caught"; } }
      `,
      hostValues(diagnostic),
    );

    expect(caught(() => harness.invoke("callFail"))).toBe(diagnostic);
    const fuel = caught(() => harness.instance.invoke("spin", [], frameFixture(500)));
    expect(isInterpError(fuel) && fuel.code).toBe("KST_FUEL_EXHAUSTED");
  });

  test("recodeHostThrows restores message-only recoding; only an authored throw exits as UncaughtThrow", async () => {
    const pending = new NotReady("pending");
    const harness = await relaxedHarness(source, hostValues(pending), {
      controls: { recodeHostThrows: true },
    });

    const recoded = harness.invoke("callFail") as { message: string };
    expect(recoded).not.toBe(pending);
    expect(recoded.message).toBe("pending");
    expect(isUncaughtThrow(caught(() => harness.invoke("authored")))).toBe(true);
    expect(caught(() => harness.invoke("leak"))).toBe(pending);
  });
});

describe("relaxed containers and host values", () => {
  test("an interpreted container crosses out by identity; host writes are visible inside", async () => {
    const harness = await relaxedHarness(
      `
        let saved = null;
        export function make() { saved = { n: 1, list: [1, 2] }; return saved; }
        export function read() { return [saved.n, saved.list.length]; }
        export function stringify() { return [String([1, 2]), String(saved.list)]; }
        export function assign() { const target = { a: 1 }; const out = Object.assign(target, { b: 2 }); return out === target; }
      `,
      {},
    );

    const made = harness.invoke("make") as { n: number; list: number[] };
    expect(Object.isFrozen(made)).toBe(false);
    made.n = 5;
    made.list.push(3);
    expect(harness.invoke("read")).toEqual([5, 3]);
    expect(harness.invoke("stringify")).toEqual([String([1, 2]), String([1, 2, 3])]);
    expect(harness.invoke("assign")).toBe(true);
  });

  test("a closure stored in a container is a host function and reads back as itself", async () => {
    const harness = await relaxedHarness(
      `
        import { echo } from "app-state";
        export function box() { return { f: () => 2, list: [() => 3] }; }
        export function same() { const fn = () => 1; const holder = { fn }; return holder.fn === fn; }
        export function echoed() { const fn = () => 1; return echo([fn])[0] === fn; }
      `,
      { echo: (value: unknown) => value },
    );

    const boxed = harness.invoke("box") as { f: () => number; list: Array<() => number> };
    expect(isClosure(boxed.f)).toBe(false);
    expect(boxed.f()).toBe(2);
    expect(boxed.list[0]!()).toBe(3);
    expect(harness.invoke("same")).toBe(true);
    expect(harness.invoke("echoed")).toBe(true);
  });

  test("live Dates and host constructors behave natively", async () => {
    class Klass {
      constructor(readonly value: number) {}
    }
    const when = new Date(10);
    const harness = await relaxedHarness(
      `
        import { when, Klass, plain } from "app-state";
        export function dates() { return [when - 4, when > 5, \`\${when.getTime()}\`, new Date(5) - new Date(2)]; }
        export function build() { const made = new Klass(3); return [made instanceof Klass, made.value]; }
        export function notConstructor() { try { new plain(); return "built"; } catch (error) { return error instanceof TypeError; } }
        export function results() { const list = Array.from([1, 2]); list.push(3); return list; }
      `,
      { when, Klass, plain: () => 1 },
    );

    expect(harness.invoke("dates")).toEqual([when.getTime() - 4, true, "10", 3]);
    expect(harness.invoke("build")).toEqual([true, 3]);
    expect(harness.invoke("notConstructor")).toBe(true);
    expect(harness.invoke("results")).toEqual([1, 2, 3]);
  });

  test("a caught binding error is the realm's error, as native code sees it", async () => {
    const harness = await relaxedHarness(
      `
        const early = (() => { try { return late; } catch (error) { return [error instanceof ReferenceError, error.name]; } })();
        const late = 1;
        export function tdz() { return early; }
        const c = 1;
        export function constant() { try { c = 2; } catch (error) { return error instanceof TypeError; } }
      `,
      {},
    );

    expect(harness.invoke("tdz")).toEqual([true, "ReferenceError"]);
    expect(harness.invoke("constant")).toBe(true);
  });

  test("arrow consts and arrow components keep their TDZ; function declarations hoist", async () => {
    const harness = await relaxedHarness(
      `
        const early = (() => { try { return arrow(); } catch (error) { return error.name; } })();
        const earlyCard = (() => { try { return typeof Card; } catch (error) { return error.name; } })();
        const hoisted = typeof Panel;
        const arrow = () => "arrow";
        const Card = () => <p />;
        function Panel() { return <p />; }
        export function results() { return [early, earlyCard, hoisted, arrow(), typeof Card]; }
        export const direct = (x: number) => x + 1;
      `,
      {},
    );

    expect(harness.invoke("results")).toEqual([
      "ReferenceError",
      "ReferenceError",
      "function",
      "arrow",
      "function",
    ]);
    // A `const` arrow is a callable entry like a function declaration.
    expect(harness.invoke("direct", 1)).toBe(2);
  });

  test("module initialization runs in a frame: imports, host callbacks and the host clock", async () => {
    const before = Date.now();
    const harness = await relaxedHarness(
      `
        import { store } from "app-state";
        const initial = store.count;
        const mapped = Array.from([1, 2], (n: number) => n + initial);
        const started = Date.now();
        export function state() { return [initial, mapped, started]; }
      `,
      { store: { count: 3 } },
    );

    const [initial, mapped, started] = harness.invoke("state") as [number, number[], number];
    expect([initial, mapped]).toEqual([3, [4, 5]]);
    expect(started).toBeGreaterThanOrEqual(before);
  });
});

describe("ordinary instantiation", () => {
  test("type declarations, `as` and host clocks stay refused", async () => {
    for (const source of [
      "type P = { a: number }; export function f() { return 1; }",
      "export function f(x: unknown) { return x as number; }",
    ]) {
      const harness = await relaxedHarness(source, {}, { relaxed: false }).then(
        (h) => caught(() => h.invoke("f", 1)),
        (error: unknown) => error,
      );
      expect(isInterpError(harness) && harness.code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
    }
  });

  test("crossings keep copy/freeze/recode and components stay refused", async () => {
    const target = { count: 1 };
    const harness = await relaxedHarness(
      `
        import { store } from "app-state";
        export function read() { return store; }
      `,
      { store: target },
      { relaxed: false },
    );

    const snapshot = harness.invoke("read");
    expect(snapshot).not.toBe(target);
    expect(Object.isFrozen(snapshot)).toBe(true);

    await expect(
      relaxedHarness(
        "export function Row(props: { label: string }) { return <b>{props.label}</b>; }",
        {},
        { relaxed: false },
      ),
    ).rejects.toThrow(/KST_INTERPRETER_EVALUATION_INVALID: hoist references unknown binding/);
  });
});

/** A counting host iterator yielding 1..length; `Infinity` never ends. */
function countingIterable(length: number) {
  const counts = { next: 0, return: 0 };
  const iterable = {
    [Symbol.iterator]() {
      let index = 0;
      return {
        next() {
          counts.next += 1;
          index += 1;
          return index > length ? { done: true, value: undefined } : { done: false, value: index };
        },
        return() {
          counts.return += 1;
          return { done: true, value: undefined };
        },
      };
    },
  };
  return { counts, iterable };
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...values: unknown[]) => Promise<unknown>;

/**
 * Runs `body` natively (V8, strict) and as an exported function of a relaxed module, each on
 * fresh host values from `makeHosts`, and asserts the same result and the same `trace`.
 * Returns the native result, so a case can check that it is not vacuous.
 */
async function sameAsNative(
  body: string,
  makeHosts: (trace: unknown[]) => Record<string, unknown>,
): Promise<{ readonly expected: unknown; readonly trace: unknown[] }> {
  const names = Object.keys(makeHosts([]));
  const trace: unknown[] = [];
  const expected = await new AsyncFunction(...names, `"use strict"; ${body}`)(
    ...Object.values(makeHosts(trace)),
  );
  const interpretedTrace: unknown[] = [];
  const harness = await relaxedHarness(
    `import { ${names.join(", ")} } from "app-state"; export async function run() { ${body} }`,
    makeHosts(interpretedTrace),
  );
  expect(await harness.invoke("run")).toEqual(expected);
  expect(interpretedTrace).toEqual(trace);
  return { expected, trace };
}

describe("relaxed iteration", () => {
  test("spread, rest, for…of and destructuring work over direct imports", async () => {
    const harness = await relaxedHarness(
      `
        import { obj, arr, set } from "app-state";
        export function spreadObject() { return { ...obj }; }
        export function restObject() { const { a, ...rest } = obj; return [a, rest]; }
        export function loop() { const out: number[] = []; for (const x of arr) out.push(x); return out; }
        export function spreadArray() { return [...arr, ...set]; }
        export function destructure() { const [first, , third] = arr; return [first, third]; }
      `,
      { obj: { a: 1, b: 2 }, arr: [1, 2, 3], set: new Set([4, 5]) },
    );

    expect(harness.invoke("spreadObject")).toEqual({ a: 1, b: 2 });
    expect(harness.invoke("restObject")).toEqual([1, { b: 2 }]);
    expect(harness.invoke("loop")).toEqual([1, 2, 3]);
    expect(harness.invoke("spreadArray")).toEqual([1, 2, 3, 4, 5]);
    expect(harness.invoke("destructure")).toEqual([1, 3]);
  });

  test("early exit and abrupt completion close the host iterator", async () => {
    const source = `
      import { items } from "app-state";
      export function firstTwo() { const out: number[] = []; for (const x of items) { if (x > 2) break; out.push(x); } return out; }
      export function first() { const [x] = items; return x; }
      export function thrown() { try { for (const x of items) throw "stop"; } catch (error) { return error; } }
      export function all() { return [...items]; }
    `;
    const breakCase = countingIterable(10);
    const breaking = await relaxedHarness(source, { items: breakCase.iterable });
    expect(breaking.invoke("firstTwo")).toEqual([1, 2]);
    expect(breakCase.counts).toEqual({ next: 3, return: 1 });

    const destructureCase = countingIterable(10);
    const destructuring = await relaxedHarness(source, { items: destructureCase.iterable });
    expect(destructuring.invoke("first")).toBe(1);
    expect(destructureCase.counts).toEqual({ next: 1, return: 1 });

    const throwCase = countingIterable(10);
    const throwing = await relaxedHarness(source, { items: throwCase.iterable });
    expect(throwing.invoke("thrown")).toBe("stop");
    expect(throwCase.counts.return).toBe(1);

    const drainCase = countingIterable(3);
    const draining = await relaxedHarness(source, { items: drainCase.iterable });
    expect(draining.invoke("all")).toEqual([1, 2, 3]);
    expect(drainCase.counts).toEqual({ next: 4, return: 0 });
  });

  test("an infinite host iterator stops on fuel", async () => {
    const harness = await relaxedHarness(
      `
        import { items } from "app-state";
        export function loop() { for (const x of items) {} }
        export function spread() { return [...items]; }
      `,
      { items: countingIterable(Infinity).iterable },
    );

    for (const entry of ["loop", "spread"]) {
      const aborted = caught(() => harness.instance.invoke(entry, [], frameFixture(2_000)));
      expect(isInterpError(aborted) && aborted.code).toBe("KST_FUEL_EXHAUSTED");
    }
  });

  test("a non-iterable array-like throws the native TypeError, catchable", async () => {
    const harness = await relaxedHarness(
      `
        import { arrayLike } from "app-state";
        export function loop() { try { for (const x of arrayLike) {} return "none"; } catch (error) { return error; } }
        export function destructure() { try { const [x] = arrayLike; return x; } catch (error) { return error; } }
      `,
      { arrayLike: { length: 3, 0: "a" } },
    );

    expect(harness.invoke("loop")).toBeInstanceOf(TypeError);
    expect(harness.invoke("destructure")).toBeInstanceOf(TypeError);
  });

  test("in and instanceof answer ordinary JS on live values", async () => {
    class Klass {}
    const harness = await relaxedHarness(
      `
        import { obj, instance, Klass } from "app-state";
        export function check() { return ["a" in obj, "z" in obj, instance instanceof Klass, obj instanceof Klass]; }
      `,
      { obj: Object.create({ a: 1 }), instance: new Klass(), Klass },
    );

    expect(harness.invoke("check")).toEqual([true, false, true, false]);
  });

  test("object spread: later wins, key order follows the first definition (P1)", async () => {
    await sameAsNative(
      `
        const a = { x: 1, y: 2 };
        const y = 9;
        const forms = [{ ...a, y }, { y, ...a }, { ...a, ...host }, { ...host, ...a }, { ...host, y: 0, ...a }];
        return forms.map((form) => Object.entries(form));
      `,
      () => ({ host: { y: "h", z: "z", x: "hx" } }),
    );
  });

  test("spread evaluates in source order and reads each getter once (P2)", async () => {
    const { trace } = await sameAsNative(
      `
        const auth = { m: log("m") };
        const merged = { a: log("a"), ...auth, ...src, c: log("c") };
        const ys = [log(3)];
        const called = f(log(1), ...gen(), log(2), ...ys, log(4));
        const xs = [1, 2];
        const pushed = f(...xs, xs.push(9));
        const hostPushed = f(...hostXs, hostXs.push(9));
        return [Object.entries(merged), called, pushed, xs, hostPushed, hostXs];
      `,
      (trace) => ({
        log: (value: unknown) => (trace.push(value), value),
        src: {
          get p() {
            trace.push("get p");
            return 1;
          },
          get q() {
            trace.push("get q");
            return 2;
          },
        },
        gen: function* () {
          trace.push("g1");
          yield 1;
          trace.push("g2");
          yield 2;
        },
        f: (...args: unknown[]) => args,
        hostXs: [1, 2],
      }),
    );
    expect(trace).toContain("get q");
  });

  test("object spread copies own enumerable properties only (P4)", async () => {
    const { expected } = await sameAsNative(
      `
        const child = Object.assign(Object.create({ inh: 1 }), { own: 2 });
        const hidden = Object.defineProperty({ shown: 1 }, "hidden", { value: 2 });
        const sources = [
          child, inherited, hidden, masked, [1, 2], list, "ab", text, () => 1, tagged,
          new Date(0), new Map([[1, 2]]), new Set([1]),
        ];
        return sources.map((source) => Object.entries({ ...source }));
      `,
      () => ({
        inherited: Object.assign(Object.create({ inh: 1 }), { own: 2 }),
        masked: Object.defineProperty({ shown: 1 }, "hidden", { value: 2 }),
        list: ["a", "b"],
        text: "cd",
        tagged: Object.assign(() => 1, { tag: "t" }),
      }),
    );
    expect((expected as unknown[][])[9]).toEqual([["tag", "t"]]);
  });

  test("array spread iterates strings by code point, Set, Map, map.entries() and generators (P7)", async () => {
    const { expected } = await sameAsNative(
      `
        const mine = new Map([["a", 1], ["b", 2]]);
        return [
          [..."a\u{1F600}b"], [...text], [...new Set([3, 3, 4])], [...set], [...mine], [...map],
          [...mine.entries()], [...map.entries()], [...gen()], Math.max(...set),
        ];
      `,
      () => ({
        text: "c\u{1F600}d",
        set: new Set([1, 2]),
        map: new Map([["k", 1]]),
        gen: function* () {
          yield "g1";
          yield "g2";
        },
      }),
    );
    expect((expected as unknown[][])[0]).toHaveLength(3);
  });

  test("argument spread into host and interpreted callees, and awaited spread operands (P10)", async () => {
    await sameAsNative(
      `
        function two(a, b) { return [a, b]; }
        function rest(a, ...others) { return [a, others]; }
        const authored = [72, 105];
        const target = [0];
        target.push(...authored);
        hostTarget.push(...authored, ...codes);
        return [
          Math.max(...[]), String.fromCharCode(...authored), String.fromCharCode(...codes),
          target, hostTarget, two(...[1]), two(...[1, 2, 3]), two(...codes), rest(...codes), rest(...[5]),
          f(...[]), { ...(await pendingObject) }, f(...(await pendingList)),
          { ...(await Promise.resolve({ c: 3 })) }, f(...(await Promise.resolve([7]))),
        ];
      `,
      () => ({
        codes: [72, 105],
        hostTarget: [1],
        f: (...args: unknown[]) => args,
        pendingObject: Promise.resolve({ a: 1, b: 2 }),
        pendingList: Promise.resolve([3, 4]),
      }),
    );
  });
});

describe("relaxed catchable runtime errors", () => {
  test("a non-iterable spread, call spread or for…of is the realm's TypeError when caught", async () => {
    const harness = await relaxedHarness(
      `
        const f = (...args: unknown[]) => args;
        export function spread() { try { [...(5 as any)]; return "none"; } catch (e) { return [e instanceof TypeError, e.name, e.message]; } }
        export function call() { try { f(...(null as any)); return "none"; } catch (e) { return [e instanceof TypeError, e.name]; } }
        export function loop() { try { for (const x of 5 as any) {} return "none"; } catch (e) { return [e instanceof TypeError, e.name]; } }
      `,
      {},
    );

    expect(harness.invoke("spread")).toEqual([true, "TypeError", "5 is not iterable"]);
    expect(harness.invoke("call")).toEqual([true, "TypeError"]);
    expect(harness.invoke("loop")).toEqual([true, "TypeError"]);
  });

  test("a member read of null is the realm's TypeError when caught", async () => {
    const harness = await relaxedHarness(
      `export function read() { try { return (null as any).x; } catch (e) { return [e instanceof TypeError, e.message]; } }`,
      {},
    );

    expect(harness.invoke("read")).toEqual([true, "Cannot read properties of null (reading 'x')"]);
  });

  test("fuel exhaustion inside the same try stays an uncatchable abort", async () => {
    const harness = await relaxedHarness(
      `export function spin() { try { while (true) {} [...(5 as any)]; } catch (e) { return "caught"; } }`,
      {},
    );

    const aborted = caught(() => harness.instance.invoke("spin", [], frameFixture(2_000)));
    expect(isInterpError(aborted) && aborted.code).toBe("KST_FUEL_EXHAUSTED");
  });

  test("uncaught, it leaves as the realm TypeError whose origin is KST_INTERPRETED_FORM_UNSUPPORTED at the spread", async () => {
    const harness = await relaxedHarness(`export function leak() { return [...(5 as any)]; }`, {});

    const error = caught(() => harness.invoke("leak"));
    expect(error).toBeInstanceOf(TypeError);
    expect(isInterpError(error)).toBe(false);
    const origin = runtimeErrorOrigin(error);
    expect(origin?.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(origin?.message).toMatch(/number is not iterable/);
    expect(origin?.nodeId).toBe(nodesOfKind(harness.view, "Spread")[0]!.id);
  });

  test.each([
    ["a string method", `"x".repeat(-1)`, RangeError, /Invalid count value/],
    ["a stdlib function", `JSON.parse("{")`, SyntaxError, /JSON/],
  ])(
    "a built-in's own throw from %s, uncaught, keeps its identity with a KST_INTERPRETED_FORM_UNSUPPORTED origin at the call",
    async (_label, expression, type, message) => {
      const harness = await relaxedHarness(
        `export function leak() { return ${expression}; }
         export function caughtBy() { try { return ${expression}; } catch (e) { return e instanceof ${type.name}; } }`,
        {},
      );

      expect(harness.invoke("caughtBy")).toBe(true);
      const error = caught(() => harness.invoke("leak"));
      expect(error).toBeInstanceOf(type);
      const origin = runtimeErrorOrigin(error);
      expect(origin?.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
      expect(origin?.message).toMatch(message);
      expect(origin?.nodeId).toBe(nodesOfKind(harness.view, "Call")[0]!.id);
    },
  );

  test.each([
    ["a binary operator", `return (BigInt(1) as any) + 1;`],
    ["`++`", `let b: any = Symbol(); b++; return b;`],
    ["an array length write", `const a: number[] = []; a.length = -1; return a;`],
  ])("%s's own throw, uncaught, has the same origin", async (_label, body) => {
    const harness = await relaxedHarness(`export function leak() { ${body} }`, {});
    const error = caught(() => harness.invoke("leak"));
    expect(runtimeErrorOrigin(error)?.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
  });
});

describe("relaxed finally and iterator close around a catchable error", () => {
  test("`finally` runs, then the realm TypeError propagates with its KST_INTERPRETED_FORM_UNSUPPORTED origin", async () => {
    let noted = 0;
    const harness = await relaxedHarness(
      `
        import { note } from "app-state";
        export function leak() { try { return (null as any).x; } finally { note(); } }
      `,
      { note: () => (noted += 1) },
    );

    const error = caught(() => harness.invoke("leak"));
    expect(error).toBeInstanceOf(TypeError);
    expect(runtimeErrorOrigin(error)?.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(noted).toBe(1);
  });

  test("`return` in `finally` replaces it", async () => {
    const harness = await relaxedHarness(
      `export function replaced() { try { return (null as any).x; } finally { return "replaced"; } }`,
      {},
    );

    expect(harness.invoke("replaced")).toBe("replaced");
  });

  test("a catchable error in a for…of body closes the live iterator once", async () => {
    const { counts, iterable } = countingIterable(10);
    const harness = await relaxedHarness(
      `
        import { items } from "app-state";
        export function loop() {
          try { for (const x of items) { (null as any).x; } return "none"; } catch (e) { return e.name; }
        }
      `,
      { items: iterable },
    );

    expect(harness.invoke("loop")).toBe("TypeError");
    expect(counts).toEqual({ next: 1, return: 1 });
  });
});

describe("relaxed host aborts stay uncatchable inside try/catch", () => {
  // Each class that stays an abort, produced inside `try { … } catch { return "caught"; }`.
  // KST_ALLOCATION_EXHAUSTED is pinned in fuel-determinism.test.ts. A frozen write needs the closed server
  // `globalThis` record: ordinary frozen values in the relaxed profile throw the realm's TypeError.
  // The depth row lowers `maxEntryDepth`: Node's default stack runs out near the default 128
  // entries of this shape, and an overflow below the bound refuses KST_HOST_STACK_EXHAUSTED instead.
  const hostFail = (make: () => unknown) => (): never => {
    throw make();
  };
  interface Row {
    readonly name: string;
    readonly code: string;
    readonly imports?: string;
    readonly body: string;
    readonly values?: Record<string, unknown>;
    readonly server?: true;
    readonly budget?: number;
    readonly maxEntryDepth?: number;
  }
  const ROWS: readonly Row[] = [
    { name: "fuel", code: "KST_FUEL_EXHAUSTED", body: "while (true) {}", budget: 2_000 },
    {
      name: "depth",
      code: "KST_EVALUATION_DEPTH_EXCEEDED",
      imports: "callWith",
      body: "return callWith(() => work());",
      values: { callWith: (callback: () => unknown) => callback() },
      maxEntryDepth: 64,
    },
    {
      name: "frozen write",
      code: "KST_FROZEN_VALUE_MUTATED",
      body: "globalThis.injected = 1;",
      server: true,
    },
    {
      name: "null.__proto__",
      code: "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
      body: "return (null as any).__proto__;",
    },
    {
      name: "capability HostDiagnostic",
      code: "KST_UNKNOWN_FIELD",
      imports: "fail",
      body: "return fail();",
      values: {
        fail: hostFail(() => new HostDiagnostic({ code: "KST_UNKNOWN_FIELD", fault: "user" })),
      },
    },
    {
      name: "Interpreter host abort",
      code: "KST_TEST_HOST_ABORT",
      imports: "fail",
      body: "return fail();",
      values: {
        fail: hostFail(() =>
          mintInterpreterHostAbort({ code: "KST_TEST_HOST_ABORT", fault: "system" }),
        ),
      },
    },
    {
      name: "callable handle diagnostic",
      code: "KST_CALLABLE_HANDLE_INVALID",
      imports: "fail",
      body: "return fail();",
      values: { fail: hostFail(() => mintCallableHandleDiagnostic("retired-instance")) },
    },
  ];

  test.each(ROWS)("$name escapes `catch` with its code", async (row) => {
    const harness = await relaxedHarness(
      `${row.imports === undefined ? "" : `import { ${row.imports} } from "app-state";`}
       export function work() { try { ${row.body} } catch { return "caught"; } }`,
      row.values ?? {},
      {
        ...(row.server === true
          ? { ambient: { table: SERVER_TABLE, values: stubAmbientValues({}, SERVER_TABLE) } }
          : {}),
        ...(row.maxEntryDepth === undefined ? {} : { maxEntryDepth: row.maxEntryDepth }),
      },
    );

    const aborted = caught(() =>
      harness.instance.invoke("work", [], frameFixture(row.budget ?? 1_000_000)),
    );
    expect((aborted as { code?: unknown }).code).toBe(row.code);
  });
});

/** Every node of `kind` in the harness module, in source order. */
function nodesOfKind(view: NfRecordView, kind: string): NormNode[] {
  const found: NormNode[] = [];
  const walk = (node: NormNode): void => {
    if (node.kind === kind) found.push(node);
    for (const child of node.children) walk(child);
  };
  for (const file of view.project.files) walk(file.module);
  return found;
}

describe("relaxed native member gaps and non-callable callees", () => {
  const GAP_READS: readonly (readonly [name: string, body: string])[] = [
    ["typeof gap", 'return typeof "a".substr;'],
    ["optional gap call", 'return "a".substr?.(0);'],
    ["record __lookupGetter__", 'return ({}).__lookupGetter__("a");'],
    ["string substr", 'return "abc".substr(1);'],
    [
      "computed record key",
      'const counts = {}; const word = "__defineGetter__"; return counts[word];',
    ],
  ];

  test.each(GAP_READS)(
    "%s inside try aborts KST_INTERPRETED_FORM_UNSUPPORTED at the read",
    async (_name, body) => {
      const harness = await relaxedHarness(
        `export function read() { try { ${body} } catch (e) { return "caught"; } }`,
        {},
      );
      const aborted = caught(() => harness.invoke("read"));
      expect(isInterpError(aborted) && aborted.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
      expect((aborted as Error).message).toMatch(/is not available on the interpreted tier/);
    },
  );

  test("an own key wins over a gap name; a key in no list reads undefined", async () => {
    const harness = await relaxedHarness(
      `export function own() { return [({ toString: () => "x" }).toString(), [].foo, "ab"[5]]; }`,
      {},
    );
    expect(harness.invoke("own")).toEqual(["x", undefined, undefined]);
  });

  test("calling a missing member or a non-function is the realm's TypeError", async () => {
    const harness = await relaxedHarness(
      `
        export function member() { const o = { a: 1 } as any; try { o.missing(); return "none"; } catch (e) { return [e instanceof TypeError, e.message]; } }
        export function value() { const x = 3 as any; try { x(1); return "none"; } catch (e) { return [e instanceof TypeError, e.message]; } }
        export function callback() { try { [1].map(5 as any); return "none"; } catch (e) { return [e instanceof TypeError, e.message]; } }
        export function empty() { try { [].map(5 as any); return "none"; } catch (e) { return e.name; } }
        export function leak() { const o = {} as any; return o.missing(); }
      `,
      {},
    );
    expect(harness.invoke("member")).toEqual([true, "o.missing is not a function"]);
    expect(harness.invoke("value")).toEqual([true, "x is not a function"]);
    expect(harness.invoke("callback")).toEqual([true, "5 is not a function"]);
    expect(harness.invoke("empty")).toBe("TypeError");
    const error = caught(() => harness.invoke("leak"));
    expect(error).toBeInstanceOf(TypeError);
    expect(runtimeErrorOrigin(error)?.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(runtimeErrorOrigin(error)?.nodeId).toBe(nodesOfKind(harness.view, "Call")[0]!.id);
  });
});

describe("relaxed identity round trips", () => {
  test("an authored Error leaves as a host Error and re-enters as itself", async () => {
    const seen: unknown[] = [];
    const callWith = (callback: () => unknown): unknown => {
      try {
        return callback();
      } catch (error) {
        seen.push(error);
        throw error;
      }
    };
    const harness = await relaxedHarness(
      `
        import { callWith } from "app-state";
        let saved = null;
        export function nested() {
          try { callWith(() => { saved = new Error("boom"); throw saved; }); return false; }
          catch (error) { return error === saved && error.message === "boom"; }
        }
        export function escape() { throw new Error("out"); }
      `,
      { callWith },
    );

    expect(harness.invoke("nested")).toBe(true);
    expect(seen[0]).toBeInstanceOf(Error);
    expect((seen[0] as Error).message).toBe("boom");
    const escaped = caught(() => harness.invoke("escape"));
    expect(escaped).toBeInstanceOf(Error);
    expect((escaped as Error).message).toBe("out");
  });

  test("an interpreted record thrown through a host frame is caught as itself", async () => {
    const harness = await relaxedHarness(
      `
        import { callWith } from "app-state";
        export function thrownRecord() {
          const record = { k: 1 };
          try { callWith(() => { throw record; }); return false; } catch (error) { return error === record; }
        }
      `,
      { callWith: (callback: () => unknown) => callback() },
    );

    expect(harness.invoke("thrownRecord")).toBe(true);
  });

  test("an interpreter TypeError/ReferenceError leaves as the matching host constructor", async () => {
    const escaped = await relaxedHarness(
      "let early = later; let later = 1; export function get() { return early; }",
      {},
    ).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(escaped).toBeInstanceOf(ReferenceError);
    expect((escaped as Error).name).toBe("ReferenceError");
  });

  test("a host throw crosses host -> interpreted -> host frames by identity", async () => {
    const pending = new Error("pending");
    const harness = await relaxedHarness(
      `
        import { callWith, fail } from "app-state";
        export function outer() { try { callWith(() => fail()); return null; } catch (error) { return error; } }
      `,
      {
        callWith: (callback: () => unknown) => callback(),
        fail: (): never => {
          throw pending;
        },
      },
    );

    expect(harness.invoke("outer")).toBe(pending);
  });

  test("a thrown record's closure is exposed; a closure written to a live object reads back as itself", async () => {
    const store: Record<string, unknown> = {};
    const harness = await relaxedHarness(
      `
        import { store } from "app-state";
        export function throwRecord() { throw { f: () => 1 }; }
        export function roundTrip() { const fn = () => 1; store.handler = fn; return store.handler === fn; }
      `,
      { store },
    );

    const thrown = caught(() => harness.invoke("throwRecord")) as { f: () => unknown };
    expect(isClosure(thrown.f)).toBe(false);
    expect(thrown.f()).toBe(1);
    expect(harness.invoke("roundTrip")).toBe(true);
    expect(typeof store.handler).toBe("function");
    expect(isClosure(store.handler)).toBe(false);
  });

  test("a stdlib function returned by the host keeps its stdlib price", async () => {
    const harness = await relaxedHarness(
      `
        import { echo } from "app-state";
        const max = Math.max;
        let saved = max;
        export function keep() { saved = echo(max); return saved === max; }
        export function run() { return saved(1, 2); }
      `,
      { echo: (value: unknown) => value },
    );
    const before = harness.instance.invoke("run", [], frameFixture());

    expect(harness.invoke("keep")).toBe(true);
    const after = harness.instance.invoke("run", [], frameFixture());
    expect(after.value).toBe(2);
    expect(after.fuelUsed).toBe(before.fuelUsed);
  });
});

describe("relaxed exposed callback shape", () => {
  test("an exposed closure carries its native length and name", async () => {
    const seen: Array<(...args: unknown[]) => unknown> = [];
    // Solid's `Errored`: a function fallback is called as (err, reset) only when it declares parameters.
    const errored = (fallback: unknown): unknown => {
      seen.push(fallback as (...args: unknown[]) => unknown);
      return typeof fallback === "function" && fallback.length
        ? fallback(new Error("bad"), () => {})
        : fallback;
    };
    const harness = await relaxedHarness(
      `
        import { errored, record } from "app-state";
        export function Row(props: { label: string }) { return props.label; }
        function named(a: number) { return a; }
        export function shapes() {
          record((a: number, b = 1, c: number) => a + c);
          record((...rest: number[]) => rest);
          record(({ a }: { a: number }, [b]: number[]) => a);
          record(Row);
          record(named);
          return errored((error: { message: string }, reset: unknown) => error.message);
        }
      `,
      {
        errored,
        record: (fn: unknown) => {
          seen.push(fn as (...args: unknown[]) => unknown);
        },
      },
    );

    expect(harness.invoke("shapes")).toBe("bad");
    expect(seen.map((fn) => fn.length)).toEqual([1, 0, 2, 1, 1, 2]);
    expect(seen[3]!.name).toBe("Row");
    expect(seen[4]!.name).toBe("named");
    expect(Object.getOwnPropertyDescriptor(seen[5], "length")?.writable).toBe(false);
  });
});

describe("relaxed re-entry depth", () => {
  test("recursion through host calls stops with an uncatchable KST_EVALUATION_DEPTH_EXCEEDED", async () => {
    // Below the default 128: Node's default stack runs out near 128 entries of this shape, and
    // an overflow below the bound refuses KST_HOST_STACK_EXHAUSTED (host-stack dependent, unlike KST_EVALUATION_DEPTH_EXCEEDED).
    const harness = await relaxedHarness(
      `
        import { callWith } from "app-state";
        export function f(n: number) { try { return callWith(() => f(n + 1)); } catch (error) { return "caught"; } }
      `,
      { callWith: (callback: () => unknown) => callback() },
      { maxEntryDepth: 64 },
    );

    const refused = caught(() => harness.invoke("f", 0));
    expect(isInterpError(refused) && refused.code).toBe("KST_EVALUATION_DEPTH_EXCEEDED");
    expect((refused as Error).message).toMatch(/re-entry depth exceeded \(64\)/);
  });

  // The engine's own overflow error, and a meter that throws a given error
  // from the evaluator's own frames at the first `Binary` it charges: where a
  // real overflow lands depends on the host stack, so the tests place it.
  const engineOverflow = ((): unknown => {
    const recurse = (): number => recurse() + 1;
    try {
      recurse();
    } catch (error) {
      return error;
    }
    throw new Error("no stack overflow");
  })();
  class ThrowingMeter extends FuelMeter {
    constructor(private readonly error: unknown) {
      super(1_000_000);
    }
    override charge(
      kind: Parameters<FuelMeter["charge"]>[0],
      node: Parameters<FuelMeter["charge"]>[1],
      surcharge?: number,
    ): void {
      if (kind === "Binary") throw this.error;
      super.charge(kind, node, surcharge);
    }
  }
  const invokeWith = (
    harness: Awaited<ReturnType<typeof relaxedHarness>>,
    error: unknown,
  ): unknown =>
    caught(() =>
      harness.instance.invoke("f", [], { ...frameFixture(), meter: new ThrowingMeter(error) }),
    );

  test("the engine's stack overflow in the evaluator's frames leaves an entry as a coded KST_HOST_STACK_EXHAUSTED", async () => {
    const harness = await relaxedHarness(
      "export function f() { try { return 1 + 1; } catch (error) { return 'caught'; } }",
      {},
    );

    const refused = invokeWith(harness, engineOverflow);
    expect(isInterpError(refused) && refused.code).toBe("KST_HOST_STACK_EXHAUSTED");
    expect((refused as Error).message).toMatch(/host stack exhausted/);
  });

  test("another RangeError keeps its identity; it is not reported as stack exhaustion", async () => {
    const harness = await relaxedHarness("export function f() { return 1 + 1; }", {});
    const other = new RangeError("Invalid string length");
    const lookalike = new RangeError((engineOverflow as Error).message.replace(/./, "x"));

    expect(invokeWith(harness, other)).toBe(other);
    expect(invokeWith(harness, lookalike)).toBe(lookalike);
  });

  test("V8's regular-expression stack overflow is stack exhaustion too", async () => {
    // Chrome's nesting measurement first failed this way (see MAX_ENTRY_DEPTH).
    const harness = await relaxedHarness("export function f() { return 1 + 1; }", {});
    const regexp = new SyntaxError(
      "Invalid regular expression: /^KST_[A-Z0-9_]+$/: Stack overflow",
    );
    const other = new SyntaxError("Invalid regular expression: /(/: Unterminated group");

    const refused = invokeWith(harness, regexp);
    expect(isInterpError(refused) && refused.code).toBe("KST_HOST_STACK_EXHAUSTED");
    expect(invokeWith(harness, other)).toBe(other);
    const engineWorded = new SyntaxError(
      `Invalid regular expression: /a/: ${(engineOverflow as Error).message}`,
    );
    const worded = invokeWith(harness, engineWorded);
    expect(isInterpError(worded) && worded.code).toBe("KST_HOST_STACK_EXHAUSTED");
  });

  test("the engine's stack overflow during module initialization is a coded KST_HOST_STACK_EXHAUSTED", async () => {
    const refused = await relaxedHarness(
      "const two = 1 + 1; export function f() { return two; }",
      {},
      { activationMeter: new ThrowingMeter(engineOverflow) },
    ).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(isInterpError(refused) && refused.code).toBe("KST_HOST_STACK_EXHAUSTED");
  });

  // #1370: an overflow in a host frame used to reach authored `catch` as the host's RangeError.
  describe("a host stack overflow under an authored try/catch refuses KST_HOST_STACK_EXHAUSTED", () => {
    const hostOverflow = (): number => {
      const recurse = (): number => recurse() + 1;
      return recurse();
    };
    // Built by the host, so no authored recursion builds it. V8's JSON.stringify
    // walks it iteratively; array-to-string conversion and `flat` recurse natively.
    let nested: unknown = [];
    for (let depth = 0; depth < 1_000_000; depth += 1) nested = [nested];
    const foreignOverflow = (): never => {
      throw runInNewContext(
        "(() => { const r = () => r() + 1; try { r(); } catch (e) { return e; } })()",
      );
    };
    const CASES: readonly (readonly [string, string, Readonly<Record<string, unknown>>])[] = [
      ["a host function that recurses", "hostOverflow()", { hostOverflow }],
      [
        "a host function that recurses inside a host callback",
        "callWith(() => hostOverflow())",
        { callWith: (callback: () => unknown) => callback(), hostOverflow },
      ],
      ["String() of a host array nested a million deep", "String(nested)", { nested }],
      ["flat(Infinity) of a host array nested a million deep", "nested.flat(Infinity)", { nested }],
      ["an overflow error from another realm", "foreignOverflow()", { foreignOverflow }],
    ];
    test.each(CASES)("%s", async (_name, call, values) => {
      const imports = Object.keys(values).join(", ");
      const harness = await relaxedHarness(
        `
          import { ${imports} } from "app-state";
          export function f() { try { return ${call}; } catch (error) { return "caught"; } }
        `,
        values,
      );

      const refused = caught(() => harness.invoke("f"));
      expect(isInterpError(refused) && refused.code).toBe("KST_HOST_STACK_EXHAUSTED");
      expect((refused as Error).message).toMatch(/host stack exhausted/);
    });
  });

  test("an unrelated host RangeError stays catchable with its identity", async () => {
    const digits = 200;
    const thrown: unknown[] = [];
    const record = (run: () => unknown) => (): unknown => {
      try {
        return run();
      } catch (error) {
        thrown.push(error);
        throw error;
      }
    };
    const harness = await relaxedHarness(
      `
        import { badLength, badDigits } from "app-state";
        export function f() {
          const out = [];
          try { badLength(); } catch (error) { out.push(error); }
          try { badDigits(); } catch (error) { out.push(error); }
          try { new Array(-1); } catch (error) { out.push(error.name); }
          try { (1).toFixed(200); } catch (error) { out.push(error.name); }
          return out;
        }
      `,
      {
        badLength: record(() => new Array(-1)),
        badDigits: record(() => (1).toFixed(digits)),
      },
    );

    const out = harness.invoke("f") as unknown[];
    expect(out.slice(0, 2)).toEqual(thrown);
    expect(thrown.every((error) => error instanceof RangeError)).toBe(true);
    expect(out.slice(2)).toEqual(["RangeError", "RangeError"]);
  });

  test("maxEntryDepth sets the nested entry budget", async () => {
    const source = `
      import { callWith } from "app-state";
      export function depth(n: number, limit: number): number { return n >= limit ? n : callWith(() => depth(n + 1, limit)); }
    `;
    const values = { callWith: (callback: () => unknown) => callback() };
    const harness = await relaxedHarness(source, values, { maxEntryDepth: 5 });

    // The entry itself is depth 1; four nested callbacks fit, a fifth refuses.
    expect(harness.invoke("depth", 0, 4)).toBe(4);
    const refused = caught(() => harness.invoke("depth", 0, 5));
    expect(isInterpError(refused) && refused.code).toBe("KST_EVALUATION_DEPTH_EXCEEDED");
    expect((refused as Error).message).toMatch(/\(5\)/);

    await expect(relaxedHarness(source, values, { maxEntryDepth: 0 })).rejects.toThrow(
      /KST_INTERPRETER_EVALUATION_INVALID/,
    );
  });
});

describe("import cells in value positions", () => {
  // Relaxed mode resolves an imported binding on every read inside an
  // invocation; only a direct callee keeps the cell. Each case runs the same
  // expression natively over the same host values.
  const values = {
    empty: null,
    zero: 0,
    text: "7",
    store: { count: 1 },
    list: [3, 1, 2],
    fn: (x: number) => x * 2,
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { empty, zero, text, store, list, fn }: Record<string, any> = values;
  const id = (x: unknown): unknown => x;
  const CASES: readonly (readonly [string, string, () => unknown])[] = [
    ["not", "return [!empty, !zero, !store];", () => [!empty, !zero, !store]],
    ["negate", "return [-zero, -text];", () => [-zero, -text]],
    [
      "typeof",
      "return [typeof empty, typeof zero, typeof store, typeof fn];",
      () => [typeof empty, typeof zero, typeof store, typeof fn],
    ],
    [
      "and",
      "return [empty && 1, store && store.count, zero && 1];",
      () => [empty && 1, store && store.count, zero && 1],
    ],
    [
      "or",
      "return [zero || 7, empty || text, (store || 1) === store];",
      () => [zero || 7, empty || text, true],
    ],
    ["nullish", "return [empty ?? 8, zero ?? 9];", () => [empty ?? 8, zero ?? 9]],
    [
      "conditional",
      "return [store ? 't' : 'f', empty ? 't' : 'f', zero ? 't' : 'f'];",
      () => [store ? "t" : "f", empty ? "t" : "f", zero ? "t" : "f"],
    ],
    ["template", "return `${zero}-${text}-${empty}`;", () => `${zero}-${text}-${empty}`],
    [
      "binary",
      "return [zero + 1, text + 1, zero === 0, empty === null, store === store, 'count' in store];",
      () => [zero + 1, text + 1, zero === 0, empty === null, store === store, "count" in store],
    ],
    [
      "stdlib args",
      "return [Object.keys(store), JSON.stringify(store), Array.isArray(list), Math.max(...list)];",
      () => [Object.keys(store), JSON.stringify(store), Array.isArray(list), Math.max(...list)],
    ],
    [
      "array element",
      "const a = [store, list, empty]; return [a[0] === store, a[1] === list, a[2]];",
      () => [true, true, null],
    ],
    [
      "object property",
      "const o = { s: store, z: zero }; return [o.s === store, o.z];",
      () => [true, 0],
    ],
    [
      "spread",
      "return [[...list], JSON.stringify({ ...store })];",
      () => [[...list], JSON.stringify({ ...store })],
    ],
    [
      "alias",
      "const s = store; const z = zero; return [s === store, z, s.count];",
      () => [true, 0, 1],
    ],
    [
      "argument",
      "return [id(store) === store, id(zero), fn(zero)];",
      () => [id(store) === store, id(zero), fn(zero)],
    ],
    ["if test", "if (empty) return 1; if (zero) return 2; if (store) return 3; return 4;", () => 3],
    ["switch", "switch (zero) { case 0: return 'zero'; default: return 'other'; }", () => "zero"],
    ["for-of", "let sum = 0; for (const x of list) sum += x; return sum;", () => 6],
    ["callee", "return [fn(2), store.count];", () => [fn(2), store.count]],
  ];

  test("every value position reads the import's value, as native code does", async () => {
    const harness = await relaxedHarness(
      `
        import { empty, zero, text, store, list, fn } from "app-state";
        function id(x: unknown) { return x; }
        ${CASES.map(([name, body], index) => `export function c${index}() { /* ${name} */ ${body} }`).join("\n")}
      `,
      values,
    );
    for (const [index, [name, , native]] of CASES.entries()) {
      expect([name, harness.invoke(`c${index}`)]).toEqual([name, native()]);
    }
  });
});

describe("ordinary imported callables in value positions (#1010)", () => {
  // Ordinary linked NF keeps an import as its symbolic cell while it flows
  // (so a captured import resolves against each later frame) and resolves it
  // where a value is observed. `alias` imports the same function under a
  // second local; `give()` returns it through a host call. Each row runs the
  // same expression natively, or names the coded refusal the interpreter
  // raises where native code would stringify or coerce the function.
  const double = (x: number): number => x * 2;
  const self = (): unknown => self;
  const values = {
    fn: double,
    alias: double,
    give: () => double,
    self,
    pass: (x: unknown): unknown => x,
  };
  const fn = double;
  const alias = double;
  const give = values.give;
  const pass = values.pass;
  const id = (x: unknown): unknown => x;
  type Row = readonly [
    name: string,
    body: string,
    native: (() => unknown) | { readonly refused: string },
  ];
  const ROWS: readonly Row[] = [
    ["callee", "return fn(2);", () => fn(2)],
    ["typeof", "return typeof fn;", () => typeof fn],
    [
      "strict equality",
      "return [fn === alias, fn === give(), fn !== give(), give() === fn];",
      () => [fn === alias, fn === give(), fn !== give(), give() === fn],
    ],
    // eslint-disable-next-line eqeqeq
    ["loose equality", "return [fn == alias, fn != give()];", () => [fn == alias, fn != give()]],
    ["switch", "switch (give()) { case fn: return 'fn'; default: return 'other'; }", () => "fn"],
    [
      "includes/indexOf",
      "return [[fn].includes(give()), [give()].indexOf(alias), [fn, 1].lastIndexOf(give())];",
      () => [[fn].includes(give()), [give()].indexOf(alias), [fn, 1].lastIndexOf(give())],
    ],
    ["not", "return !fn;", () => !fn],
    [
      "logical",
      "return [fn && 1, (fn || 1) === give(), (fn ?? 1) === alias];",
      () => [1, true, true],
    ],
    ["conditional", "return fn ? 't' : 'f';", () => "t"],
    ["if test", "if (fn) return 1; return 2;", () => 1],
    ["alias", "const f = fn; return [f === give(), f(3)];", () => [true, 6]],
    [
      "argument",
      "return [id(fn) === give(), id(fn)(3)];",
      () => [id(fn) === give(), (id(fn) as typeof fn)(3)],
    ],
    [
      "container",
      "const box = { f: fn }; return [[fn][0] === give(), box.f(2), [fn].map((g) => g(1))];",
      () => [true, 4, [2]],
    ],
    ["callback", "return [1, 2].map(fn);", () => [1, 2].map((x) => fn(x))],
    ["Array.isArray", "return Array.isArray(fn);", () => Array.isArray(fn)],
    ["Object.keys", "return Object.keys(fn);", () => Object.keys(fn)],
    ["JSON.stringify", "return JSON.stringify(fn);", () => JSON.stringify(fn)],
    // The instance sees an adapter per import; equality compares the function it wraps.
    [
      "self-returning callee",
      "switch (self()) { case self: return [self() === self, [self].includes(self()), [self()].indexOf(self)]; default: return 'other'; }",
      () => [self() === self, ([self] as unknown[]).includes(self()), [self()].indexOf(self)],
    ],
    [
      "host round trip",
      "return [pass(fn) === fn, pass(fn) === give(), [pass(fn)].includes(alias)];",
      () => [pass(fn) === fn, pass(fn) === give(), [pass(fn)].includes(alias)],
    ],
    [
      "typeof stored",
      "const o = { f: fn }; return [typeof o.f, typeof [fn][0], typeof pass(fn)];",
      () => [typeof fn, typeof fn, typeof pass(fn)],
    ],
    [
      "JSON.stringify local function",
      "return JSON.stringify([id, { f: id }]);",
      () => JSON.stringify([id, { f: id }]),
    ],
    ["JSON.stringify nested", "return JSON.stringify([fn]);", () => JSON.stringify([fn])],
    [
      "JSON.stringify nested property",
      "return JSON.stringify({ f: fn });",
      () => JSON.stringify({ f: fn }),
    ],
    ["template", "return `${fn}`;", { refused: "KST_VALUE_HAS_NO_TEXT" }],
    ["template nested", "return `${[fn]}`;", { refused: "KST_VALUE_HAS_NO_TEXT" }],
    ["template nested host value", "return `${[give()]}`;", { refused: "KST_VALUE_HAS_NO_TEXT" }],
    ["string concatenation", "return fn + '';", { refused: "KST_VALUE_HAS_NO_TEXT" }],
    // `String()` converts primitives natively; a function has no exact text.
    ["String()", "return String(fn);", { refused: "KST_VALUE_HAS_NO_TEXT" }],
    ["numeric coercion", "return [-fn, fn * 1];", { refused: "KST_INTERPRETED_FORM_UNSUPPORTED" }],
    ["in", "return 'name' in fn;", { refused: "KST_INTERPRETED_FORM_UNSUPPORTED" }],
  ];

  test("each position matches native or refuses with a code", async () => {
    const harness = await relaxedHarness(
      `
        import { fn, alias, give, self, pass } from "app-state";
        function id(x: unknown) { return x; }
        ${ROWS.map(([name, body], index) => `export function c${index}() { /* ${name} */ ${body} }`).join("\n")}
      `,
      values,
      { relaxed: false },
    );
    const outcome = (entry: string): unknown => {
      try {
        return harness.invoke(entry);
      } catch (error) {
        return { refused: isInterpError(error) ? error.code : String(error) };
      }
    };
    for (const [index, [name, , native]] of ROWS.entries()) {
      expect([name, outcome(`c${index}`)]).toEqual([
        name,
        typeof native === "function" ? native() : native,
      ]);
    }
  });

  test("an interpreted function has no exact text either (#1012)", async () => {
    const harness = await relaxedHarness(
      "function local() { return 1; } export function show() { return `${local}`; } export function add() { return local + ''; }",
      {},
      { relaxed: false },
    );
    for (const entry of ["show", "add"]) {
      const refused = caught(() => harness.invoke(entry));
      expect(isInterpError(refused) && refused.code).toBe("KST_VALUE_HAS_NO_TEXT");
    }
  });
});

describe("ordinary interpretation of host functions, String, Object.is and bindings (#1012)", () => {
  // Each body runs interpreted (ordinary linked NF, imports adapted as in
  // production) and natively through `new Function` with the same imports.
  // A row either matches native or names the coded refusal where exact
  // parity is impossible.
  function double(x: number): number {
    return x * 2;
  }
  const HOST = { fn: double, alias: double, give: () => double, hmap: new Map([["k", 1]]) };
  const NAMES = Object.keys(HOST);
  type Row = readonly [name: string, body: string, refused?: string];
  const ROWS: readonly Row[] = [
    ["JSON host function", "return JSON.stringify([give(), { h: give(), n: 1 }]);"],
    ["JSON import cell", "return JSON.stringify([fn, { f: fn, n: 1 }, [[alias]]]);"],
    ["JSON local function", "const local = (x) => x; return JSON.stringify([local, { local }]);"],
    ["JSON space", "return JSON.stringify({ a: [1, { b: 2 }] }, null, 2);"],
    [
      "JSON replacer",
      "return JSON.stringify({ a: 1 }, (key, value) => value);",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    ],
    ["name/length", "return [fn.name, fn.length, give().name, give().length, alias.name];"],
    [
      "stdlib name/length",
      "return [Math.max.name, Math.max.length, JSON.stringify.name, JSON.stringify.length, " +
        "Object.keys.name, Object.assign.length, Object.is.length, Array.of.length, String.name, String.length];",
    ],
    [
      "String of primitives",
      "return [String(), String(1), String(1.5e21), String(-0), String(null), String(undefined), " +
        "String(true), String('a'), String.fromCharCode(65)];",
    ],
    ["String of an array", "return String([1, 2]);", "KST_VALUE_HAS_NO_TEXT"],
    ["String of a function", "return String(fn);", "KST_VALUE_HAS_NO_TEXT"],
    [
      "Object.is",
      "return [Object.is(NaN, NaN), Object.is(0, -0), Object.is(fn, give()), Object.is(fn, fn), " +
        "Object.is(fn, alias), Object.is({}, {}), Object.is('a', 'a')];",
    ],
    [
      "TDZ read",
      "try { x; return 'none'; } catch (error) { return [error.name, error.message]; } const x = 1;",
    ],
    [
      "TDZ read shadowing an outer binding",
      "const y = 1; function inner() { try { return y; } catch (error) { return error.name; } const y = 2; } return inner();",
    ],
    [
      "typeof in the TDZ",
      "try { return typeof z; } catch (error) { return error.name; } let z = 1;",
    ],
    ["TDZ write", "try { w = 2; return 'none'; } catch (error) { return error.name; } let w = 1;"],
    [
      "const assignment",
      "const c = 1; try { c = 2; return 'none'; } catch (error) { return [error.name, error.message]; }",
    ],
    [
      "block TDZ",
      "if (true) { try { b; } catch (error) { return error.name; } let b = 1; } return 'none';",
    ],
    [
      "JSON toJSON closure",
      "return JSON.stringify({ toJSON: () => 5 });",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    ],
    [
      "JSON nested toJSON",
      "return JSON.stringify([{ toJSON: () => 5 }]);",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    ],
    [
      "JSON toJSON bound method",
      "return JSON.stringify({ toJSON: [].join });",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    ],
    [
      "JSON Date",
      "return JSON.stringify([new Date(0), { at: new Date(86400000) }, new Date('2020-02-03T04:05:06.007Z')]);",
    ],
    ["JSON invalid Date", "return JSON.stringify([new Date(NaN)]);"],
    [
      "Error fields",
      "const e = new Error('x'); return [JSON.stringify(e), Object.keys(e), JSON.stringify({ ...e }), " +
        "Object.entries(e), e.message, e.name];",
    ],
    [
      "closure name/length",
      "function foo(a, b = 1, c) {} const named = function inner(x, y) {}; " +
        "return [foo.name, foo.length, named.name, named.length, ((x, ...rest) => x).length, (() => 1).length];",
    ],
    ["anonymous closure name", "return [((x) => x).name, [() => 1][0].name];"],
    [
      "inferred closure name",
      "const f = (x) => x; const o = { g: () => 1 }; return [f.name, o.g.name];",
    ],
    [
      "bound method name/length",
      "return [[].push.name, [].push.length, 'a'.toUpperCase.length, 'a'.slice.name, " +
        "'a'.slice.length, (1).toFixed.length, [1].map.length];",
    ],
    ["Object.is on a host Map import", "return [Object.is(hmap, hmap), hmap === hmap];"],
    ["closure in a template", "function foo() {} return `${foo}`;", "KST_VALUE_HAS_NO_TEXT"],
    ["closure concatenated", "function foo() {} return foo + '';", "KST_VALUE_HAS_NO_TEXT"],
  ];

  test("each row matches native or refuses with a code", async () => {
    const harness = await relaxedHarness(
      `
        import { ${NAMES.join(", ")} } from "app-state";
        ${ROWS.map(([name, body], index) => `export function r${index}() { /* ${name} */ ${body} }`).join("\n")}
      `,
      HOST,
      { relaxed: false },
    );
    const outcome = (entry: string): unknown => {
      try {
        return harness.invoke(entry);
      } catch (error) {
        return { refused: isInterpError(error) ? error.code : String(error) };
      }
    };
    for (const [index, [name, body, refused]] of ROWS.entries()) {
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      const native =
        refused === undefined
          ? new Function(...NAMES, body)(...NAMES.map((key) => HOST[key as keyof typeof HOST]))
          : { refused };
      expect([name, outcome(`r${index}`)]).toEqual([name, native]);
    }
  });

  test("an uncaught TDZ read reaches the host as a coded authored throw", async () => {
    const harness = await relaxedHarness(
      "export function f() { x; const x = 1; }",
      {},
      { relaxed: false },
    );
    const thrown = caught(() => harness.invoke("f"));
    expect(isUncaughtThrow(thrown)).toBe(true);
    expect((thrown as Error).message).toMatch(
      /ReferenceError: Cannot access 'x' before initialization/,
    );
  });
});

describe("relaxed inline server sites", () => {
  test("a site without its reserved binding in scope refuses KST_INTERPRETER_EVALUATION_INVALID and never runs its body", async () => {
    const seen: number[] = [];
    const harness = await relaxedHarness(
      `import { seen } from "app-state";
export function called(v: number) { return (async (x: number) => { "use server"; seen.push(x); return x; })(v); }
export function held() { const run = async (x: number) => { "use server"; seen.push(x); return x; }; return run; }
`,
      { seen },
    );
    for (const entry of ["called", "held"]) {
      const error = caught(() => harness.invoke(entry, 1));
      expect(isInterpError(error) && error.code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
    }
    expect(seen).toEqual([]);
  });
});

describe("locale formatting (relaxed/v10)", () => {
  const SOURCE = `export function money(n: number) { return n.toLocaleString(undefined, { style: "currency", currency: "EUR", minimumFractionDigits: 2 }); }
export function plain(n: number) { return n.toLocaleString(); }
export function day(d: Date) { return d.toLocaleDateString(undefined, { dateStyle: "long", timeZone: "UTC" }); }
`;
  const day = new Date(Date.UTC(2026, 9, 4, 23, 30));

  test("relaxed numbers format with the realm's Intl, and options cross as host values", async () => {
    const harness = await relaxedHarness(SOURCE, {});
    expect(harness.invoke("money", 1234.5)).toBe(
      (1234.5).toLocaleString(undefined, {
        style: "currency",
        currency: "EUR",
        minimumFractionDigits: 2,
      }),
    );
    expect(harness.invoke("plain", 1234567.891)).toBe((1234567.891).toLocaleString());
    expect(harness.invoke("day", day)).toBe(
      day.toLocaleDateString(undefined, { dateStyle: "long", timeZone: "UTC" }),
    );
  });

  test("the ordinary interpreter keeps the deterministic number table", async () => {
    const harness = await relaxedHarness(SOURCE, {}, { relaxed: false });
    const error = caught(() => harness.invoke("plain", 1));
    expect(isInterpError(error) && error.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((error as Error).message).toMatch(
      /Number\.prototype\.toLocaleString is not available on the interpreted tier/,
    );
  });
});
