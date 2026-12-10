/**
 * Node-boundary capability seam: callClosure re-presents injected authority
 * (freeze + taint) at each entry. Without it a captured handle silently drops
 * to stdlib pricing and loses input freezing.
 */
import { describe, expect, test } from "vitest";

import { Closure, Interpreter } from "../../src/evaluator/index";
import { nf } from "./helpers";

async function makeClosure(
  interp: Interpreter,
  source: string,
  capabilities: Record<string, unknown>,
): Promise<Closure> {
  const module = await nf(source);
  const r = interp.run(module, { budgetKind: "handler", capabilities });
  expect(r.value).toBeInstanceOf(Closure);
  return r.value as Closure;
}

function capabilityRecord(name: string, value: unknown): Record<string, unknown> {
  const capabilities = Object.create(null) as Record<string, unknown>;
  Object.defineProperty(capabilities, name, {
    configurable: true,
    enumerable: true,
    value,
    writable: true,
  });
  return capabilities;
}

describe("callClosure re-presents capabilities", () => {
  test("a legal __proto__ capability remains exact and capability-priced", async () => {
    const exact = (): string => "exact";
    const capabilities = capabilityRecord("__proto__", exact);
    const interp = new Interpreter();
    const closure = await makeClosure(interp, `() => __proto__()`, {});

    const result = interp.callClosure(closure, [], {
      budgetKind: "effect",
      capabilities,
      traceFuel: true,
    });

    expect(result.value).toBe("exact");
    expect(result.trace).toContainEqual(["cap-call", 25]);
  });

  test("an inherited setter cannot substitute an ordinary capability or drop its price", async () => {
    const exact = (): string => "exact";
    const substituted = (): string => "substituted";
    const capabilities = { cap: exact };
    const interp = new Interpreter();
    const closure = await makeClosure(interp, `() => cap()`, {});
    const prior = Object.getOwnPropertyDescriptor(Object.prototype, "cap");
    let setterCalls = 0;

    Object.defineProperty(Object.prototype, "cap", {
      configurable: true,
      set(this: object) {
        setterCalls += 1;
        Object.defineProperty(this, "cap", {
          configurable: true,
          enumerable: true,
          value: substituted,
          writable: true,
        });
      },
    });
    try {
      const result = interp.callClosure(closure, [], {
        budgetKind: "effect",
        capabilities,
        traceFuel: true,
      });

      expect(result.value).toBe("exact");
      expect(result.trace).toContainEqual(["cap-call", 25]);
      expect(setterCalls).toBe(0);
    } finally {
      if (prior === undefined) delete (Object.prototype as Record<string, unknown>).cap;
      else Object.defineProperty(Object.prototype, "cap", prior);
    }
  });

  test("capability pricing survives across runs (cap-call 25, not Call 5)", async () => {
    const cap = (): number => 7;
    const interp = new Interpreter();
    const closure = await makeClosure(interp, `() => cap()`, { cap });

    const priced = interp.callClosure(closure, [], {
      budgetKind: "effect",
      capabilities: { cap },
      traceFuel: true,
    });
    expect(priced.trace!.some(([label, cost]) => label === "cap-call" && cost === 25)).toBe(true);

    // Without re-presentation the same call drops to stdlib pricing — the
    // gap this seam exists to close; the invoker owns the authority list.
    const unpriced = interp.callClosure(closure, [], { budgetKind: "effect", traceFuel: true });
    expect(unpriced.trace!.some(([label]) => label === "cap-call")).toBe(false);
    expect(priced.fuelUsed).toBeGreaterThan(unpriced.fuelUsed);
  });

  test("outbound arguments to a capability cross out frozen", async () => {
    let receivedFrozen: boolean | undefined;
    const cap = (box: unknown): void => {
      receivedFrozen = Object.isFrozen(box);
    };
    const interp = new Interpreter();
    const closure = await makeClosure(
      interp,
      `() => { const box = { n: 1 }; cap(box); return box; }`,
      { cap },
    );

    interp.callClosure(closure, [], { budgetKind: "effect", capabilities: { cap } });
    expect(receivedFrozen).toBe(true);

    interp.callClosure(closure, [], { budgetKind: "effect" });
    expect(receivedFrozen).toBe(false); // documents the un-presented gap
  });

  test("capability results cross in frozen: mutation is KST_FROZEN_VALUE_MUTATED", async () => {
    const cap = (): { tag: string } => ({ tag: "fresh" });
    const interp = new Interpreter();
    const closure = await makeClosure(
      interp,
      `() => { const r = cap(); r.tag = "mutated"; return r; }`,
      { cap },
    );

    expect(() =>
      interp.callClosure(closure, [], { budgetKind: "effect", capabilities: { cap } }),
    ).toThrowError(/KST_FROZEN_VALUE_MUTATED/);

    // An un-presented host function is still a data-path factory.
    // The result is rebuilt+frozen. Pricing stays Call (not cap-call); the
    // freeze seam is no longer the capability-presentation delta.
    expect(() => interp.callClosure(closure, [], { budgetKind: "effect" })).toThrowError(
      /KST_FROZEN_VALUE_MUTATED/,
    );
  });

  test("fuel is deterministic across identical re-presented invocations", async () => {
    const cap = (x: unknown): unknown => x;
    const interp = new Interpreter();
    const closure = await makeClosure(
      interp,
      `() => { let total = 0; for (const n of [1, 2, 3]) { total = total + cap(n); } return total; }`,
      { cap },
    );
    const opts = { budgetKind: "effect" as const, capabilities: { cap } };
    const a = interp.callClosure(closure, [], opts);
    const b = interp.callClosure(closure, [], opts);
    expect(a.value).toBe(6);
    expect(a.fuelUsed).toBe(b.fuelUsed);
  });

  test("host args still freeze at the node boundary regardless of capabilities", async () => {
    const interp = new Interpreter();
    const closure = await makeClosure(interp, `(xs) => { xs.push(1); return xs; }`, {});
    expect(() => interp.callClosure(closure, [[1, 2]], { budgetKind: "effect" })).toThrowError(
      /KST_FROZEN_VALUE_MUTATED/,
    );
  });
});

/**
 * The shared Interpreter is re-entered synchronously mid-run whenever a
 * capability callback itself invokes the interpreter — exactly what a store
 * read-handle does when an interpreted node reads a *stale* interpreted
 * computed (evaluator.ts holds one Interpreter). The nested run's
 * resetPerRun() must not bleed into the outer run: taint, fuel meter, and
 * recursion depth are per-run and must be restored on nested exit, or the
 * outer node's freezing and authority pricing silently drop for the rest of
 * its run.
 */
describe("callClosure is re-entrant-safe on the shared interpreter (finding ①)", () => {
  test("a capability re-entering the interpreter mid-run does not launder the outer run's taint or meter", async () => {
    const interp = new Interpreter();
    // The inner interpreted body a store would pull mid-run (a stale memo).
    const inner = await makeClosure(interp, `() => 1`, {});
    // A capability whose invocation re-enters the SAME interpreter — the store
    // read-handle shape: reading a stale interpreted computed nests callClosure.
    const reenter = (): void => {
      interp.callClosure(inner, [], { budgetKind: "memo" });
    };
    let sinkSawFrozen: boolean | undefined;
    const sink = (box: unknown): void => {
      sinkSawFrozen = Object.isFrozen(box);
    };
    const outer = await makeClosure(
      interp,
      `() => { reenter(); const box = { n: 1 }; sink(box); return box; }`,
      { reenter, sink },
    );

    const r = interp.callClosure(outer, [], {
      budgetKind: "effect",
      capabilities: { reenter, sink },
      traceFuel: true,
    });

    // Freezing: the outer run's own capability call, AFTER the re-entry, still
    // freezes its outbound argument. The nested run must not have wiped taint.
    expect(sinkSawFrozen).toBe(true);
    // Pricing and metering: both the re-entering call and the post-re-entry sink call are
    // priced at the capability rate on the OUTER meter (the nested run must not
    // steal `this.meter`, or the sink charge lands on the inner meter and is
    // missing from the outer trace).
    const capCalls = r.trace!.filter(([label, cost]) => label === "cap-call" && cost === 25);
    expect(capCalls.length).toBe(2);
  });
});
