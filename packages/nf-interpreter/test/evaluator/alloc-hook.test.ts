/**
 * Allocation-observation hook.
 * Observation-only — no pricing, no budgets. Pins deterministic events
 * at allocation sites, zero behavior change when absent, throw-propagation as
 * the enforcement seam. Adding a site is additive and re-pins goldens —
 * the alloc axis is an enforced bound, not telemetry that under-counts.
 */
import { describe, expect, it } from "vitest";

import { callClosure } from "../../src/evaluator/index";
import type { AllocLabel } from "../../src/evaluator/index";
import { run } from "./helpers";
import { frameFixture, relaxedHarness } from "./relaxed-harness";

type Event = readonly [label: AllocLabel, units: number];

function recorder(events: Event[]) {
  return (label: AllocLabel, units: number) => {
    events.push([label, units]);
  };
}

describe("alloc hook", () => {
  it("AllocLabel vocabulary is the closed, versioned set (incl. observer)", () => {
    // Widening coverage is a visible, re-pinned change. `"observer"` is
    // additive growth (sensor/scoped-DOM subscription budget).
    const pin: Record<AllocLabel, true> = {
      array: true,
      object: true,
      string: true,
      closure: true,
      observer: true,
    };
    expect(Object.keys(pin).sort()).toEqual(["array", "closure", "object", "observer", "string"]);
  });

  it("changes nothing when present: value and fuel identical with and without", async () => {
    const src = `
      let xs = [1, 2, 3];
      let o = { a: 1, b: 2 };
      \`x=\${xs.length}\`;
    `;
    const bare = await run(src);
    const events: Event[] = [];
    const hooked = await run(src, { alloc: recorder(events) });
    expect(hooked.value).toEqual(bare.value);
    expect(hooked.fuelUsed).toBe(bare.fuelUsed);
    expect(events.length).toBeGreaterThan(0);
  });

  it("emits a deterministic event sequence across runs", async () => {
    const src = `
      let out = [];
      for (const i of [1, 2, 3]) { out.push(\`n\${i}\`); }
      out;
    `;
    const a: Event[] = [];
    const b: Event[] = [];
    await run(src, { alloc: recorder(a) });
    await run(src, { alloc: recorder(b) });
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(0);
  });

  it("array literal: one event, units = element count", async () => {
    const events: Event[] = [];
    await run("[10, 20, 30];", { alloc: recorder(events) });
    expect(events).toEqual([["array", 3]]);
  });

  it("object literal: one event, units = property count", async () => {
    const events: Event[] = [];
    await run("({ a: 1, b: 2 });", { alloc: recorder(events) });
    expect(events).toEqual([["object", 2]]);
  });

  it("template literal: units = code units of the produced string", async () => {
    const events: Event[] = [];
    await run("let n = 1; `ab${n}c`;", { alloc: recorder(events) });
    expect(events).toEqual([["string", 4]]); // "ab1c"
  });

  it("string-producing + reports result length; numeric + reports nothing", async () => {
    const strEvents: Event[] = [];
    await run('"ab" + "cde";', { alloc: recorder(strEvents) });
    expect(strEvents).toEqual([["string", 5]]);

    const numEvents: Event[] = [];
    await run("1 + 2;", { alloc: recorder(numEvents) });
    expect(numEvents).toEqual([]);
  });

  it("closure creation: one unit per Arrow evaluation", async () => {
    const events: Event[] = [];
    await run(
      `
      let fns = [];
      for (const i of [1, 2, 3]) { fns.push(() => i); }
      fns.length;
      `,
      { alloc: recorder(events) },
    );
    expect(events.filter(([label]) => label === "closure")).toEqual([
      ["closure", 1],
      ["closure", 1],
      ["closure", 1],
    ]);
  });

  it("function declarations also report closure creation", async () => {
    const events: Event[] = [];
    await run("function f() { return 1; } f();", { alloc: recorder(events) });
    expect(events.filter(([label]) => label === "closure")).toEqual([["closure", 1]]);
  });

  it("names the allocating node: array event carries an ArrayLit node", async () => {
    const kinds: string[] = [];
    await run("[1];", {
      alloc: (_label, _units, node) => {
        kinds.push(node.kind);
      },
    });
    expect(kinds).toEqual(["ArrayLit"]);
  });

  it("a throwing hook aborts evaluation and propagates the throw (enforcement seam)", async () => {
    const sentinel = new Error("alloc budget exceeded (host policy)");
    let after = false;
    await expect(
      run(
        `
        let xs = [1, 2];
        let marker = { hit: true };
        `,
        {
          alloc: (label) => {
            if (label === "object") throw sentinel;
          },
        },
      ).then(() => {
        after = true;
      }),
    ).rejects.toBe(sentinel);
    expect(after).toBe(false);
  });

  it("callClosure crosses the hook: body allocations are observed", async () => {
    const { value: closure } = await run("() => [1, 2];");
    const events: Event[] = [];
    callClosure(closure, [], { budgetKind: "handler", alloc: recorder(events) });
    expect(events).toEqual([["array", 2]]);
  });

  // ── stdlib-native allocator coverage (goldens v0.2) ─────────
  // Every stdlib call that materializes a fresh array/string/object charges the
  // hook with RESULT-size units (result length, not input length), after the
  // result is computed and before it is returned.

  it("array.map charges ('array', result length) after the source-array and callback", async () => {
    const events: Event[] = [];
    await run("[1, 2, 3].map(x => x * 2);", { alloc: recorder(events) });
    // source literal, then the arrow closure, then the map result.
    expect(events).toEqual([
      ["array", 3],
      ["closure", 1],
      ["array", 3],
    ]);
  });

  it("array.filter charges ('array', filtered length), not input length", async () => {
    const events: Event[] = [];
    await run("[1, 2, 3, 4].filter(x => x > 2);", { alloc: recorder(events) });
    expect(events).toEqual([
      ["array", 4],
      ["closure", 1],
      ["array", 2], // only 3 and 4 survive
    ]);
  });

  it("array.flatMap charges ('array', flattened length)", async () => {
    const events: Event[] = [];
    await run("[1, 2].flatMap(x => [x, x]);", { alloc: recorder(events) });
    // outer literal, closure, two inner literals materialized during callbacks,
    // then the flattened result of length 4.
    expect(events).toEqual([
      ["array", 2],
      ["closure", 1],
      ["array", 2],
      ["array", 2],
      ["array", 4],
    ]);
  });

  it("array.slice charges ('array', result length)", async () => {
    const events: Event[] = [];
    await run("[10, 20, 30, 40].slice(1, 3);", { alloc: recorder(events) });
    expect(events).toEqual([
      ["array", 4],
      ["array", 2],
    ]);
  });

  it("array.concat charges ('array', combined length)", async () => {
    const events: Event[] = [];
    await run("[1, 2].concat([3, 4, 5]);", { alloc: recorder(events) });
    expect(events).toEqual([
      ["array", 2],
      ["array", 3],
      ["array", 5],
    ]);
  });

  it("array.join charges ('string', piece length) per appended piece, summing to the joined length", async () => {
    const events: Event[] = [];
    await run('[1, 2, 3].join("-");', { alloc: recorder(events) });
    expect(events).toEqual([
      ["array", 3],
      ["string", 1], // "1"
      ["string", 2], // "-2"
      ["string", 2], // "-3"
    ]);
  });

  it("string.slice charges ('string', result length)", async () => {
    const events: Event[] = [];
    await run('"hello".slice(1, 3);', { alloc: recorder(events) });
    expect(events).toEqual([["string", 2]]); // "el"
  });

  it("string.split charges ('array', piece count)", async () => {
    const events: Event[] = [];
    await run('"a,b,c".split(",");', { alloc: recorder(events) });
    expect(events).toEqual([["array", 3]]);
  });

  it("string.repeat charges ('string', n·s.length) — the ADR under-count", async () => {
    const events: Event[] = [];
    await run('"ab".repeat(3);', { alloc: recorder(events) });
    expect(events).toEqual([["string", 6]]); // "ababab"
  });

  it("string.toUpperCase / concat charge ('string', result length)", async () => {
    const up: Event[] = [];
    await run('"abc".toUpperCase();', { alloc: recorder(up) });
    expect(up).toEqual([["string", 3]]);

    const cat: Event[] = [];
    await run('"ab".concat("cde");', { alloc: recorder(cat) });
    expect(cat).toEqual([["string", 5]]);
  });

  it("number.toString charges ('string', result length)", async () => {
    const events: Event[] = [];
    await run("(255).toString();", { alloc: recorder(events) });
    expect(events).toEqual([["string", 3]]); // "255"
  });

  it("scalar-returning stdlib methods charge nothing", async () => {
    const events: Event[] = [];
    await run('[1, 2, 3].indexOf(2); "abc".includes("b"); [1, 2].length;', {
      alloc: recorder(events),
    });
    // only the two array literals materialize; no method result is a fresh
    // array/string, so no stdlib event fires.
    expect(events).toEqual([
      ["array", 3],
      ["array", 2],
    ]);
  });

  it("emits an identical stdlib event sequence across runs (determinism)", async () => {
    const src = '"ab".repeat(4); [1, 2, 3].map(x => x + 1).filter(x => x > 2);';
    const a: Event[] = [];
    const b: Event[] = [];
    await run(src, { alloc: recorder(a) });
    await run(src, { alloc: recorder(b) });
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(0);
  });

  it("stdlib amplification aborts past a host budget with NO literal allocation in the hot path", async () => {
    // `base.repeat(1000)` materializes 4000 code units through stdlib alone —
    // the exact under-count documented. A host that injects a budgeted
    // hook now sees the charge and aborts; the trailing object literal never
    // runs. Before this task, repeat charged nothing and the budget held.
    const BUDGET = 100;
    let charged = 0;
    const overBudget = new Error("alloc budget exceeded (host policy)");
    let reached = false;
    await expect(
      run(
        `
        let base = "abcd";
        let big = base.repeat(1000);
        let after = { done: true };
        after;
        `,
        {
          alloc: (_label, units) => {
            charged += units;
            if (charged > BUDGET) throw overBudget;
          },
        },
      ).then(() => {
        reached = true;
      }),
    ).rejects.toBe(overBudget);
    expect(reached).toBe(false);
    expect(charged).toBeGreaterThan(BUDGET); // the stdlib charge is what tripped it
  });

  // ── free-function materializer coverage (goldens v0.3) ──
  // Shape convention: fresh containers charge at their own size; nested
  // structure the native fn itself creates is charged in full (graph walk for
  // JSON.parse, pair-arrays + key strings for entries, key strings for keys);
  // pre-existing element/value references are never re-charged.

  it("Object.keys charges the fresh array plus its fresh key strings", async () => {
    const events: Event[] = [];
    await run("let o = { aa: 1, b: 2 }; Object.keys(o);", { alloc: recorder(events) });
    expect(events).toEqual([
      ["object", 2], // the literal
      ["array", 2], // keys result
      ["string", 2], // "aa"
      ["string", 1], // "b"
    ]);
  });

  it("Object.values charges the fresh array only — pre-existing values are not re-charged", async () => {
    const events: Event[] = [];
    await run("let o = { a: { x: 1 }, b: 2 }; Object.values(o);", { alloc: recorder(events) });
    expect(events).toEqual([
      ["object", 1], // inner literal { x: 1 }
      ["object", 2], // outer literal
      ["array", 2], // values result — shallow: the inner object is a reference, not a fresh materialization
    ]);
  });

  it("Object.entries charges the outer array, each fresh pair-array, and each key string", async () => {
    const events: Event[] = [];
    await run("let o = { a: 1, bb: 2 }; Object.entries(o);", { alloc: recorder(events) });
    expect(events).toEqual([
      ["object", 2], // the literal
      ["array", 2], // entries result
      ["array", 2], // ["a", 1] pair
      ["string", 1], // "a"
      ["array", 2], // ["bb", 2] pair
      ["string", 2], // "bb"
    ]);
  });

  it("Object.fromEntries charges ('object', #keys)", async () => {
    const events: Event[] = [];
    await run('Object.fromEntries([["a", 1], ["b", 2]]);', { alloc: recorder(events) });
    expect(events).toEqual([
      ["array", 2], // ["a", 1]
      ["array", 2], // ["b", 2]
      ["array", 2], // outer literal
      ["object", 2], // fromEntries result
    ]);
  });

  it("Array.of charges ('array', n); String.fromCharCode charges ('string', length)", async () => {
    const ofEvents: Event[] = [];
    await run("Array.of(1, 2, 3);", { alloc: recorder(ofEvents) });
    expect(ofEvents).toEqual([["array", 3]]);

    const fccEvents: Event[] = [];
    await run("String.fromCharCode(104, 105);", { alloc: recorder(fccEvents) });
    expect(fccEvents).toEqual([["string", 2]]); // "hi"
  });

  it("JSON.stringify charges ('string', result length)", async () => {
    const events: Event[] = [];
    await run("JSON.stringify({ a: 1 });", { alloc: recorder(events) });
    expect(events).toEqual([
      ["object", 1], // the literal
      ["string", 7], // '{"a":1}'
    ]);
  });

  it("JSON.parse charges the FULL materialized graph (every node it creates)", async () => {
    const events: Event[] = [];
    await run('JSON.parse(\'{"a":[1,2],"b":"xy"}\');', { alloc: recorder(events) });
    expect(events).toEqual([
      ["object", 2], // root
      ["array", 2], // .a
      ["string", 2], // .b = "xy"
    ]);
  });

  it("scalar free functions charge nothing", async () => {
    const events: Event[] = [];
    await run('Math.max(1, 2); Number.isFinite(3); Number.parseInt("42");', {
      alloc: recorder(events),
    });
    expect(events).toEqual([]);
  });

  it("HO x free-function amplification trips a budget the method-only charges could not (reviewer's vector)", async () => {
    // list.map(_ => Object.entries(bigObj)) — method-only pricing charges the
    // literal (5) + closure (1) + map result (5) = 11 units; the RETAINED
    // materialization is 5 x entries(bigObj) ~ 5 x (100 + 100·(2+key)) units.
    // The free-function charge is what trips the budget.
    const bigObj = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, i]));
    const BUDGET = 50;
    let charged = 0;
    const overBudget = new Error("alloc budget exceeded (host policy)");
    let reached = false;
    await expect(
      run("[1, 2, 3, 4, 5].map(_ => Object.entries(bigObj));", {
        inputs: { bigObj },
        alloc: (_label, units) => {
          charged += units;
          if (charged > BUDGET) throw overBudget;
        },
      }).then(() => {
        reached = true;
      }),
    ).rejects.toBe(overBudget);
    expect(reached).toBe(false);
    expect(charged).toBeGreaterThan(BUDGET);
  });

  it("JSON.parse amplification trips a small budget with no literal allocation in source", async () => {
    // The JSON text arrives as an input (Ident read — no alloc event); the
    // only charges are the parsed graph itself.
    const s = `[${Array.from({ length: 200 }, () => "1").join(",")}]`;
    const BUDGET = 100;
    let charged = 0;
    const overBudget = new Error("alloc budget exceeded (host policy)");
    await expect(
      run("JSON.parse(s);", {
        inputs: { s },
        alloc: (_label, units) => {
          charged += units;
          if (charged > BUDGET) throw overBudget;
        },
      }),
    ).rejects.toBe(overBudget);
    expect(charged).toBeGreaterThan(BUDGET); // ("array", 200) alone exceeds it
  });

  it("graph walk survives input-shaped depth: 50k-deep JSON.parse charges completely", async () => {
    // The charge walk must not add a host-recursion exposure of its own: any
    // JSON depth the engine's parse survives, the walk survives (iterative,
    // explicit work stack — re-review follow-up). 50k nested arrays → 50k
    // ("array", ·) events, every one length 1 except the empty innermost.
    const DEPTH = 50_000;
    const s = "[".repeat(DEPTH) + "]".repeat(DEPTH);
    const events: Event[] = [];
    await run("JSON.parse(s);", { inputs: { s }, alloc: recorder(events) });
    expect(events.length).toBe(DEPTH);
    expect(events.every(([label]) => label === "array")).toBe(true);
    expect(events.reduce((sum, [, units]) => sum + units, 0)).toBe(DEPTH - 1); // innermost is empty
  });

  it("free-function charges are deterministic run-to-run", async () => {
    const src = `
      let g = JSON.parse('{"a":[1,"x"],"b":{"c":2}}');
      Object.entries(g);
      JSON.stringify(g);
    `;
    const a: Event[] = [];
    const b: Event[] = [];
    await run(src, { alloc: recorder(a) });
    await run(src, { alloc: recorder(b) });
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(0);
  });
});

describe("alloc hook: relaxed classes", () => {
  const SOURCE = `
    export class Tally {
      n = 0;
      bump = () => this.n++;
      get twice() { return this.n * 2; }
      set twice(v: number) { this.n = v / 2; }
      static make() { return new Tally(); }
    }
    export class Failure extends Error {}
    export class Wrapped extends Tally {
      constructor() { super(); }
    }
    export function one() { return new Tally(); }
    export function viaStatic() { return Tally.make(); }
    export function derived() { return new Wrapped(); }
    export function host() { return new Failure("x"); }
  `;

  /** Allocation events at module initialization, and of `entry` when given. */
  async function events(entry?: string): Promise<{ init: Event[]; entry: Event[] }> {
    const init: Event[] = [];
    const entryEvents: Event[] = [];
    const harness = await relaxedHarness(
      SOURCE,
      {},
      {
        activationAlloc: recorder(init),
        frame: () => ({ ...frameFixture(), alloc: recorder(entryEvents) }),
      },
    );
    try {
      entryEvents.length = 0;
      if (entry !== undefined) harness.invoke(entry);
      return { init, entry: entryEvents };
    } finally {
      harness.instance.dispose();
    }
  }

  it("one closure per hoisted function and installed member, at definition", async () => {
    const { init } = await events();
    // Four functions; Tally: its implicit constructor, getter, setter, make; Failure: its
    // implicit constructor; Wrapped: its constructor.
    expect(init).toEqual(Array.from({ length: 4 + 4 + 1 + 1 }, () => ["closure", 1]));
  });

  it("one object per instance; an instance's arrow field is its one closure", async () => {
    expect((await events("one")).entry).toEqual([
      ["object", 1],
      ["closure", 1],
    ]);
    expect((await events("viaStatic")).entry).toEqual([
      ["object", 1],
      ["closure", 1],
    ]);
  });

  it("a derived authored class allocates the one instance its base creates", async () => {
    expect((await events("derived")).entry).toEqual([
      ["object", 1],
      ["closure", 1],
    ]);
  });

  it("a host parent's instance is the one object", async () => {
    expect((await events("host")).entry).toEqual([["object", 1]]);
  });
});
