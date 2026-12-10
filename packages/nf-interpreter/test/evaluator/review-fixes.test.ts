/**
 * Regression fixtures for an adversarial review (10 findings).
 * Each test exercises the specific leak/непdeterminism path the original
 * implementation missed; each FAILS against the pre-fix behavior. Grouped by
 * finding number.
 */
import { describe, expect, test } from "vitest";

import { Interpreter } from "../../src/evaluator/index";
import { expectCode, fuelOf, nf, rawNode, run, runRoot, val } from "./helpers";

// ── Finding 1 — prototype pollution via ObjectLit keys ──────────────────────
describe("F1: ObjectLit __proto__/constructor keys are refused (sandbox escape)", () => {
  test("computed __proto__ key raises KST_PROTOTYPE_MEMBER_AT_RUNTIME (does not reparent)", async () => {
    await expectCode(
      `const o = { ["__proto__"]: { polluted: 1 } }; o;`,
      "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
    );
  });
  test("dynamically-built __proto__ key raises KST_PROTOTYPE_MEMBER_AT_RUNTIME", async () => {
    await expectCode(
      `const k = "__pro" + "to__"; const o = { [k]: {} }; o;`,
      "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
    );
  });
  test("static __proto__ / constructor / prototype keys raise KST_PROTOTYPE_MEMBER_AT_RUNTIME", async () => {
    await expectCode(`({ __proto__: { p: 1 } });`, "KST_PROTOTYPE_MEMBER_AT_RUNTIME");
    await expectCode(`({ constructor: 1 });`, "KST_PROTOTYPE_MEMBER_AT_RUNTIME");
    await expectCode(`({ prototype: 1 });`, "KST_PROTOTYPE_MEMBER_AT_RUNTIME");
  });
  test("object spread, rest and Object.assign refuse a source owning a blocked key", async () => {
    const inputs = { inputs: { src: { constructor: 1, a: 2 } } };
    await expectCode(
      `const { a, ...rest } = src; rest;`,
      "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
      inputs,
    );
    await expectCode(`Object.assign({}, src);`, "KST_PROTOTYPE_MEMBER_AT_RUNTIME", inputs);
    await expectCode(`({ ...src });`, "KST_PROTOTYPE_MEMBER_AT_RUNTIME", inputs);
  });
  test("no pollution reaches a subsequently-built plain object", async () => {
    // Prove the guard actually holds: a plain object has no inherited `polluted`.
    expect(await val(`const clean = {}; typeof clean.polluted;`)).toBe("undefined");
  });
});

// ── Findings 2–5 — taint flows through every value derivation ────────────────
// Marginal fuel of the final call: (source with `h()`) − (source with `h`).
// A capability call must cost 25 (FUEL_SURCHARGE.capabilityCall); a plain call 5.
async function marginal(
  withCall: string,
  noCall: string,
  opts: Parameters<typeof fuelOf>[1],
): Promise<number> {
  return (await fuelOf(withCall, opts)) - (await fuelOf(noCall, opts));
}

describe("F-direct (baseline): a direct capability call charges 25", () => {
  test("cap.fn() marginal is exactly the capability surcharge", async () => {
    const m = await marginal("cap.fn();", "cap.fn;", { capabilities: { cap: { fn: () => 0 } } });
    expect(m).toBe(25);
  });
  test("a plain (non-authority) call marginal is 5", async () => {
    const m = await marginal("obj.fn();", "obj.fn;", { inputs: { obj: { fn: () => 0 } } });
    expect(m).toBe(5);
  });
});

describe("F2: a callable RETURNED by a capability is authority", () => {
  test("invoking the returned handle charges 25, not 5", async () => {
    const caps = { api: { make: () => () => 0 } };
    const m = await marginal("const h = api.make(); h();", "const h = api.make(); h;", {
      capabilities: caps,
    });
    expect(m).toBe(25);
  });
  test("arguments to the returned handle cross out FROZEN (no mutable interp object leaks)", async () => {
    let received: unknown;
    const caps = { api: { make: () => (o: unknown) => ((received = o), 0) } };
    await val("const h = api.make(); h({ a: [1, 2] });", { capabilities: caps });
    expect(received).toEqual({ a: [1, 2] });
    expect(Object.isFrozen(received)).toBe(true);
    expect(Object.isFrozen((received as { a: unknown }).a)).toBe(true);
  });
});

describe("F3: taint launders through stdlib returns", () => {
  test("Object.values(cap)[0].fn() still charges 25", async () => {
    const prog = (tail: string) => `Object.values(cap)[0].fn${tail}`;
    const withCall = prog("();");
    const noCall = prog(";");
    const caps = { capabilities: { cap: { svc: { fn: () => 0 } } } };
    const inputs = { inputs: { cap: { svc: { fn: () => 0 } } } };
    expect(await marginal(withCall, noCall, caps)).toBe(25);
    // …and identical to reaching it directly (the plain-input version charges 5).
    expect(await marginal(withCall, noCall, inputs)).toBe(5);
  });
});

describe("F4: taint launders through for-of iteration", () => {
  test("a method call on a for-of binding over a capability array charges 25", async () => {
    const prog = "let n = 0; for (const item of feed) { item.fn(); n += 1; } n;";
    const capFuel = await fuelOf(prog, { capabilities: { feed: [{ fn: () => 0 }] } });
    const inputFuel = await fuelOf(prog, { inputs: { feed: [{ fn: () => 0 }] } });
    expect(capFuel - inputFuel).toBe(20); // one call: 25 vs 5
  });
});

describe("F5: method calls on a tainted receiver are authority", () => {
  test("a builtin method on a capability array charges 25", async () => {
    const capFuel = await fuelOf('log.join(",");', { capabilities: { log: ["a", "b"] } });
    const inputFuel = await fuelOf('log.join(",");', { inputs: { log: ["a", "b"] } });
    expect(capFuel - inputFuel).toBe(20);
  });
  test("map over a tainted array taints its callback elements", async () => {
    // Object.values(cap) is a tainted array; mapping it charges BOTH the .map()
    // call (a method on authority) AND each s.fn() at 25 — two surcharged calls
    // over one element ⇒ diff 40. The element reaching the callback is tainted:
    // that's the point (pre-fix s.fn() would launder to a plain 5-charge).
    const prog = "Object.values(cap).map((s: { fn: () => number }) => s.fn());";
    const capFuel = await fuelOf(prog, { capabilities: { cap: { a: { fn: () => 0 } } } });
    const inputFuel = await fuelOf(prog, { inputs: { cap: { a: { fn: () => 0 } } } });
    expect(capFuel - inputFuel).toBe(40); // .map() 25 vs 5, s.fn() 25 vs 5
  });

  test("a capability receives one frozen receiver/argument graph with exposed closures", async () => {
    const method = function (
      this: { value: number; callback: () => number },
      argument: { value: number; callback: () => number },
    ): readonly unknown[] {
      let mutationBlocked = false;
      try {
        this.value = 9;
      } catch {
        mutationBlocked = true;
      }
      return [
        this === argument,
        this.callback === argument.callback,
        Object.isFrozen(this),
        mutationBlocked,
        this.value,
        this.callback(),
      ];
    };

    expect(
      await val(
        `
        const callback = () => 7;
        const local = { value: 1, callback: callback, method: method };
        const observed = local.method(local);
        [observed, local.value];
      `,
        { capabilities: { method } },
      ),
    ).toEqual([[true, true, true, true, 1, 7], 1]);
  });
});

// ── Finding 6 — taint is per-run, never module-global ────────────────────────
describe("F6: capability taint does not bleed across runs (determinism)", () => {
  test("an object used as capability in run A is plain input in run B — fuel is history-independent", async () => {
    const shared = { ping: () => 1 };
    const capRoot = await nf("cap.ping();");
    const inputRoot = await nf("data.ping();");

    // Order 1: taint it as a capability first, then measure it as a plain input.
    new Interpreter().run(capRoot, { budget: 10_000, capabilities: { cap: shared } });
    const afterTaint = new Interpreter().run(inputRoot, {
      budget: 10_000,
      inputs: { data: shared },
    });

    // Order 2: a never-tainted fresh object as the same input.
    const fresh = new Interpreter().run(inputRoot, {
      budget: 10_000,
      inputs: { data: { ping: () => 1 } },
    });

    expect(afterTaint.fuelUsed).toBe(fresh.fuelUsed); // ping charged 5 both times, not 25
  });

  test("same interpreter instance reused: run B fuel independent of whether run A tainted", async () => {
    const shared = { go: () => 1 };
    const interp = new Interpreter();
    const inputRoot = await nf("d.go();");
    const baseline = interp.run(inputRoot, { budget: 10_000, inputs: { d: shared } }).fuelUsed;
    interp.run(await nf("c.go();"), { budget: 10_000, capabilities: { c: shared } });
    const after = interp.run(inputRoot, { budget: 10_000, inputs: { d: shared } }).fuelUsed;
    expect(after).toBe(baseline);
  });
});

// ── Finding 7 — deep tree-walk recursion is bounded, not a host overflow ─────
describe("F7: deeply nested expressions quarantine deterministically", () => {
  // 1200 nested Binary nodes: above the interpreter's MAX_EVAL_DEPTH (1000) so
  // the walk quarantines, but a depth the normalizer parses comfortably —
  // finding #7 is about the interpreter's own tree-walk, not the parser.
  const deep = "1" + "+ 1".repeat(1200);

  test("yields a stable KST_EVALUATION_DEPTH_EXCEEDED, not a host RangeError", async () => {
    await expectCode(deep, "KST_EVALUATION_DEPTH_EXCEEDED", { budget: 10_000_000 });
  });
  test("same coded outcome + node on repeat (host-stack-independent)", async () => {
    const a = (await expectCode(deep, "KST_EVALUATION_DEPTH_EXCEEDED", { budget: 10_000_000 })) as {
      nodeKind?: string;
    };
    const b = (await expectCode(deep, "KST_EVALUATION_DEPTH_EXCEEDED", { budget: 10_000_000 })) as {
      nodeKind?: string;
    };
    expect(a.nodeKind).toBe(b.nodeKind);
  });
  test("deeply nested statements are bounded too", () => {
    // Build NF directly so the source normalizer's depth/host-stack guard
    // cannot refuse before this test reaches the interpreter's own bound.
    const nestedIf = (depth: number) => {
      let statement = rawNode("ExprStmt", [], [rawNode("NumLit", ["1"])]);
      for (let i = 0; i < depth; i++) {
        statement = rawNode(
          "If",
          [],
          [rawNode("BoolLit", ["true"]), rawNode("Block", [], [statement]), rawNode("Missing")],
        );
      }
      return rawNode("Module", [], [statement]);
    };
    const options = { budget: 10_000_000 };
    expect(runRoot(nestedIf(10), options).value).toBe(1);
    // Each If + Block adds two evaluation frames: 600 exceeds the 1000 bound.
    expect(() => runRoot(nestedIf(600), options)).toThrowError(
      expect.objectContaining({
        code: "KST_EVALUATION_DEPTH_EXCEEDED",
        repair: "bound-recursion-depth",
      }),
    );
  });
});

// ── Finding 8 — deepFreeze is iterative: deep input never overflows ──────────
describe("F8: freezing a deeply nested input does not overflow the host stack", () => {
  test("a 40k-deep nested input freezes without a RangeError", async () => {
    let obj: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 40_000; i++) obj = { nested: obj };
    // Pre-fix (recursive freeze) this throws RangeError: Maximum call stack size.
    const result = await run("x.nested.nested;", { inputs: { x: obj }, budget: 10_000 });
    expect(typeof result.value).toBe("object");
    // Freeze actually ran (top is frozen — a write throws the frozen-input code).
    await expectCode("x.nested = 0;", "KST_FROZEN_VALUE_MUTATED", { inputs: { x: obj } });
  });
});

// ── Finding 9 — traced meter reports only this run's window ──────────────────
describe("F9: RunResult.trace is scoped to its own run, not the meter history", () => {
  test("a reused traced meter does not prefix run B's trace with run A's entries", async () => {
    const interp = new Interpreter();
    const meter = interp.createMeter(10_000, true);
    const rootA = await nf("1 + 2 + 3 + 4;");
    const rootB = await nf("5;");

    const rA = interp.run(rootA, { meter });
    const rB = interp.run(rootB, { meter });

    const freshB = new Interpreter().run(rootB, { budget: 10_000, traceFuel: true });
    expect(rB.trace).toEqual(freshB.trace); // B's window only — not A ++ B
    expect(rB.trace!.length).toBeLessThan(rA.trace!.length);
    // Meter kept accumulating across both runs, but each RunResult.fuelUsed is its own delta.
    expect(meter.used).toBe(rA.fuelUsed + rB.fuelUsed);
  });
});

// ── Finding 10 — local passed to a helper stays mutable (node boundary) ──────
describe("F10: internal helper calls do not freeze the caller's own locals", () => {
  test("a local shared with a pure helper remains mutable afterward", async () => {
    // The canonical breakage: acc frozen in place by size(acc), second push throws — pre-fix.
    expect(
      await val(`
        const acc: number[] = [];
        const size = (xs: number[]) => xs.length;
        acc.push(1);
        const n = size(acc);
        acc.push(2);
        acc.length + n;
      `),
    ).toBe(3);
  });
  test("a helper CAN mutate a local its caller passed in (benign local mutation)", async () => {
    expect(
      await val(`
        const acc: number[] = [];
        const fill = (xs: number[]) => { xs.push(9); };
        fill(acc);
        acc.length;
      `),
    ).toBe(1);
  });
  test("but a frozen INPUT passed to a helper still cannot be mutated (boundary intact)", async () => {
    // The external object was frozen at node entry; passing it inward doesn't thaw it.
    await expectCode(
      "const mutate = (o: { n: number }) => { o.n = 9; return o.n; }; mutate(task);",
      "KST_FROZEN_VALUE_MUTATED",
      { inputs: { task: { n: 1 } } },
    );
  });
  test("a capability result passed to a helper stays frozen (boundary intact)", async () => {
    await expectCode(
      "const row = cap.read(); const poke = (r: { n: number }) => { r.n = 5; }; poke(row);",
      "KST_FROZEN_VALUE_MUTATED",
      { capabilities: { cap: { read: () => ({ n: 1 }) } } },
    );
  });
});
