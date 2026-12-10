// Sync generators in the relaxed profile: a generator call returns a native generator object whose
// body runs on the resumable path, one resumption entry per `next`, `throw` or `return`; `yield*`
// forwards each resumption to its inner iterator; `for…of`, spread and array destructuring iterate
// interpreter-owned iterables through the protocol. Each case compares against the same source run
// by the host engine.

import { describe, expect, test } from "vitest";

import { isInterpError } from "../../src/evaluator/index";
import { caught, frameFixture, relaxedHarness } from "./relaxed-harness";

/** Runs `source`'s exported functions natively: TypeScript annotations are erased by hand. */
function native(source: string): Record<string, (...args: unknown[]) => unknown> {
  const body = source.replace(/export /g, "");
  const names = [...source.matchAll(/export function\*? (\w+)/g)].map((match) => match[1]!);
  return new Function(`${body}; return { ${names.join(", ")} };`)() as Record<
    string,
    (...args: unknown[]) => unknown
  >;
}

/** Runs `entry` on the interpreter and natively and expects equal results. */
async function same(source: string, entry: string, ...args: unknown[]): Promise<unknown> {
  const harness = await relaxedHarness(source, {});
  const interpreted = harness.invoke(entry, ...args);
  expect(interpreted).toEqual(native(source)[entry]!(...args));
  return interpreted;
}

const CONTROL = `
  export function* loop(n) {
    for (let i = 0; i < n; i++) yield i;
    let j = 0;
    while (j < 2) { yield "w" + j; j++; }
    for (const x of ["a", "b"]) yield x;
  }
  export function* sw(k) {
    switch (k) {
      case 1: yield "one";
      case 2: { yield "two"; break; }
      default: yield "other";
    }
    yield "end";
  }
  export function* guarded(log) {
    try {
      yield 1;
      yield 2;
    } finally {
      log.push("finally");
    }
  }
  export function* received(log) {
    const first = yield "a";
    log.push(first);
    let second;
    second = yield "b";
    log.push(second);
    return first + second;
  }
  export function run() {
    const out = [];
    for (const v of loop(3)) out.push(v);
    for (const v of sw(1)) out.push(v);
    for (const v of sw(5)) out.push(v);
    const log = [];
    for (const v of guarded(log)) { out.push(v); if (v === 1) break; }
    const g = received(log);
    out.push(g.next("ignored").value, g.next(10).value);
    const last = g.next(20);
    out.push(last.value, last.done, log.join(","));
    return out;
  }
`;

const OUTSIDE = `
  export function* cleanup(log) {
    try {
      yield 1;
      yield 2;
    } catch (e) {
      log.push("caught:" + e);
      yield "after-catch";
    } finally {
      log.push("finally");
      yield "in-finally";
      log.push("finally-end");
    }
  }
  export function* closes(log) {
    const it = { [Symbol.iterator]() { return { next() { return { done: false, value: 1 }; }, return() { log.push("inner-return"); return { done: true }; } }; } };
    for (const v of it) yield v;
  }
  export function* plain() { yield 1; yield 2; }
  export function run() {
    const log = [];
    const out = [];
    const a = cleanup(log);
    out.push(JSON.stringify(a.next()), JSON.stringify(a.throw("boom")), JSON.stringify(a.next()));
    out.push(JSON.stringify(a.next()), JSON.stringify(a.next()));
    const b = cleanup(log);
    b.next();
    out.push(JSON.stringify(b.return(7)), JSON.stringify(b.next()), JSON.stringify(b.next()));
    const c = closes(log);
    c.next();
    out.push(JSON.stringify(c.return(3)));
    const d = plain();
    out.push(JSON.stringify(d.return(9)), JSON.stringify(d.next()));
    const e = plain();
    let thrown;
    try { e.throw(new Error("early")); } catch (error) { thrown = error.message; }
    out.push(thrown, JSON.stringify(e.next()));
    return [out, log];
  }
`;

const DELEGATE = `
  export function* inner(log) {
    try {
      const got = yield "i1";
      log.push("inner got " + got);
      yield "i2";
      return "inner-done";
    } catch (e) {
      log.push("inner caught " + e);
      yield "i-recovered";
      return "inner-threw";
    } finally {
      log.push("inner finally");
    }
  }
  export function* outer(source, log) {
    try {
      const result = yield* source;
      log.push("result " + result);
      yield "outer-after";
    } catch (e) {
      log.push("outer caught " + (e instanceof TypeError ? "TypeError" : e));
      yield "outer-recovered";
    } finally {
      log.push("outer finally");
    }
  }
  export function run(host) {
    const log = [];
    const out = [];
    const a = outer(inner(log), log);
    out.push(a.next().value, a.next("x").value, a.next().value, a.next().done);
    const b = outer(inner(log), log);
    b.next();
    out.push(b.throw("t").value, b.next().value, b.next().value);
    const c = outer(inner(log), log);
    c.next();
    out.push(JSON.stringify(c.return("r")), JSON.stringify(c.next()));
    const d = outer([1, 2], log);
    out.push(d.next().value, d.throw("t").value, d.next().done);
    const e = outer([1, 2], log);
    out.push(e.next().value, e.next().value, e.next().value, e.next().done);
    const f = outer([1, 2], log);
    f.next();
    out.push(JSON.stringify(f.return(5)));
    const h = outer(host, log);
    out.push(h.next().value, h.next().value, h.next().value, h.next().done);
    return [out, log];
  }
`;

describe("generator bodies", () => {
  test("yield in loops, switch and try/finally, and values sent in by next", async () => {
    await same(CONTROL, "run");
  });

  // `return yield v`, Solid's action idiom: the generator returns what `next` sends in; a `return`
  // resumption returns its own value, and a `throw` one throws at the yield. `return yield* it`
  // returns the inner iterator's return value.
  test("return yield v returns the value sent in, the return resumption's value, or throws", async () => {
    await same(
      `
      export function* echo(v) { return yield v; }
      export function* bare() { return yield; }
      export function* inner() { yield 1; return 2; }
      export function* outer() { return yield* inner(); }
      export function run() {
        const a = echo(1);
        const b = echo(2);
        const c = echo(3);
        const d = bare();
        let thrown;
        b.next();
        c.next();
        try { c.throw("boom"); } catch (e) { thrown = e; }
        const o = outer();
        o.next();
        return [JSON.stringify(a.next()), JSON.stringify(a.next(10)), JSON.stringify(b.return(7)),
          thrown, JSON.stringify(d.next()), JSON.stringify(d.next(4)), JSON.stringify(o.next())];
      }
    `,
      "run",
    );
  });

  test("return yield v in try/finally runs finally on a return resumption; return yield* forwards return and throw", async () => {
    await same(
      `
      export function* guarded(log) { try { return yield 1; } finally { log.push("finally"); } }
      export function* inner(log) { try { yield 1; return 2; } finally { log.push("inner-finally"); } }
      export function* outer(log) { return yield* inner(log); }
      export function* catcher(log) { try { yield 1; } catch (e) { log.push("caught:" + e); return "handled"; } }
      export function* outerCatch(log) { return yield* catcher(log); }
      export function run() {
        const log = [];
        const a = guarded(log);
        a.next();
        const ra = JSON.stringify(a.return(7));
        const b = guarded(log);
        b.next();
        const rb = JSON.stringify(b.next(5));
        const c = outer(log);
        c.next();
        const rc = JSON.stringify(c.return(9));
        const rc2 = JSON.stringify(c.next());
        const d = outerCatch(log);
        d.next();
        const rd = JSON.stringify(d.throw("boom"));
        return [ra, rb, rc, rc2, rd, log.join(",")];
      }
    `,
      "run",
    );
  });

  // TypeScript types a yield's result as `any`, so an author casts it: the cast is erased.
  test("a yield under a type-only as or ! wrapper resumes with the value sent in", async () => {
    const harness = await relaxedHarness(
      `export function* cast(v: number) {
        const a = (yield v) as number;
        let b: number;
        b = (yield a)!;
        return (yield a + b) as number;
      }
      export function run() {
        const g = cast(1);
        return [g.next().value, g.next(2).value, g.next(3).value, JSON.stringify(g.next(4))];
      }`,
      {},
    );
    expect(harness.invoke("run")).toEqual([1, 2, 5, '{"value":4,"done":true}']);
  });

  test("next, throw and return from outside, a finally that yields again, and an inner iterator closed by return", async () => {
    await same(OUTSIDE, "run");
  });

  test("yield* over an authored generator, an array and a host iterator forwards next, throw and return", async () => {
    const host = (): Iterator<string> => new Set(["h1", "h2"]).values();
    const harness = await relaxedHarness(DELEGATE, {});
    expect(harness.invoke("run", host())).toEqual(native(DELEGATE).run!(host()));
  });
});

const CALLS = `
  function fail() { throw new Error("default"); }
  export function* withDefault(a = fail()) { yield a; }
  export function* counter() { yield 1; }
  export function call() {
    try { withDefault(); return "no throw"; } catch (e) { return "threw " + e.message; }
  }
  export function make() { return counter(); }
  export function makeTwo() { return [counter(), counter()]; }
  let self;
  function* reentrant() { yield self.next(); }
  export function running() {
    self = reentrant();
    try { self.next(); return "no throw"; } catch (e) { return [e instanceof TypeError, e.message]; }
  }
  function* fails() { yield 1; throw new Error("body"); }
  export function completed() {
    const g = fails();
    const out = [g.next()];
    try { g.next(); } catch (e) { out.push(e.message); }
    out.push(g.next(), g.next(5));
    return out;
  }
  export function step(g) { return g.next(); }
`;

describe("generator calls", () => {
  test("a parameter default's throw throws from the call", async () => {
    await same(CALLS, "call");
  });

  test("the generator object is native: per-function prototype, Generator tag, already-running", async () => {
    const harness = await relaxedHarness(CALLS, {});
    const generator = harness.invoke("make") as Generator<number>;
    const GeneratorPrototype = Object.getPrototypeOf(function* () {}.prototype) as object;
    const own = Object.getPrototypeOf(generator) as object;
    expect(Object.getPrototypeOf(own)).toBe(GeneratorPrototype);
    expect(Object.prototype.toString.call(generator)).toBe("[object Generator]");
    const [a, b] = harness.invoke("makeTwo") as [object, object];
    expect(Object.getPrototypeOf(a)).toBe(Object.getPrototypeOf(b));
    expect([...generator]).toEqual([1]);
    // Resuming a generator from inside its own body throws the native TypeError.
    await same(CALLS, "running");
  });

  test("a generator whose body throws is completed afterwards", async () => {
    await same(CALLS, "completed");
  });

  test("a resumption enters on the calling run's frame, else on the frame the generator was created on", async () => {
    let request = 0;
    const harness = await relaxedHarness(
      CALLS,
      {},
      {
        frame: () => ({ ...frameFixture(), requestId: `request:${++request}` }),
      },
    );
    const generator = harness.invoke("make") as Generator<number>;
    const created = request;
    const stepping = request + 1;
    harness.invoke("step", generator);
    expect(harness.resumeFrames.at(-1)?.requestId).toBe(`request:${stepping}`);
    generator.next();
    expect(harness.resumeFrames.at(-1)?.requestId).toBe(`request:${created}`);
  });
});

const ITERABLES = `
  export function query(items, log) {
    return {
      *[Symbol.iterator]() {
        try {
          for (const item of items) yield item;
        } finally {
          log.push("finally");
        }
      },
    };
  }
  class Q {
    constructor(items, log) { this.items = items; this.log = log; }
    *each() {
      try {
        for (const item of this.items) yield item * 10;
      } finally {
        this.log.push("class finally");
      }
    }
  }
  Q.prototype[Symbol.iterator] = Q.prototype.each;
  export function run() {
    const log = [];
    const out = [];
    for (const q of [query([1, 2, 3], log), new Q([1, 2, 3], log)]) {
      const looped = [];
      for (const v of q) looped.push(v);
      const broken = [];
      for (const v of q) { broken.push(v); if (broken.length === 2) break; }
      const [first, second] = q;
      out.push(looped, broken, [...q], [first, second], Array.from(q));
    }
    return [out, log];
  }
`;

describe("authored iterables", () => {
  test("an object literal and a class iterate by for…of, spread, destructuring and Array.from; break runs finally", async () => {
    await same(ITERABLES, "run");
  });
});

describe("refusals", () => {
  test("a yielded abort is not catchable", async () => {
    const harness = await relaxedHarness(
      `export function* spin() { while (true) { yield 1; } } export function run() { let n = 0; for (const v of spin()) n += v; return n; }`,
      {},
    );
    const error = caught(() => harness.invoke("run"));
    expect(isInterpError(error)).toBe(true);
  });
});
