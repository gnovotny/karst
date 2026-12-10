/**
 * Fuel-determinism house suite (`FUEL_COST` is the cost contract). Identical source + inputs ⇒ identical fuel trace;
 * exhaustion aborts and quarantines with a stable-coded diagnostic naming the
 * offending expression.
 */
import { ALLOC_COST, FUEL_BUDGET, FUEL_SURCHARGE } from "@karst/nf-core";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, test, vi } from "vitest";

import * as freezeMod from "../../src/evaluator/freeze";
import { FuelMeter, Interpreter } from "../../src/evaluator/index";
import type { AllocHook, AllocLabel } from "../../src/evaluator/meter";
import { expectCode, fuelOf, nf, rawNode, run, runRoot } from "./helpers";
import {
  EAGER_FOR,
  eagerJsx,
  EQUAL_OCCURRENCES,
  frameFixture,
  relaxedHarness,
} from "./relaxed-harness";

describe("exact costs (hand-computed against the fuel step table)", () => {
  test("empty module costs exactly 1", async () => {
    expect(await fuelOf("")).toBe(1);
  });
  test("1 + 2 → Module + ExprStmt + Binary + 2×NumLit = 5", async () => {
    expect(await fuelOf("1 + 2")).toBe(5);
  });
  test("object literal allocation surcharge: 2 + #props", async () => {
    // Module 1 + ExprStmt 1 + ObjectLit (2+2) + 2×(Prop 1 + NumLit 1) = 10
    expect(await fuelOf("({ a: 1, b: 2 })")).toBe(10);
  });
  test("array literal allocation surcharge: 2 + #elements", async () => {
    // Module 1 + ExprStmt 1 + ArrayLit (2+3) + 3×NumLit = 10
    expect(await fuelOf("[1, 2, 3]")).toBe(10);
  });
  test("owned array-walk methods charge one FuelMeter step per visited index", async () => {
    // Re-derived after #877: the O(1) bills (17/18/19/24/10) plus the
    // visited-index walk. `at`/`push`/`pop` are not walks and stay put.
    // includes(2) on [1,2,3] visits 2; indexOf(3) visits 3;
    // lastIndexOf(1) visits 3 from the end; join visits 3; shift moves 2;
    // unshift/fill visit 3; reverse does 1 pair; slice(1) visits 2 and
    // join visits 2; input join visits 2; splice(0) copies 3; flat() visits 3.
    expect(await fuelOf("[1, 2, 3].includes(2)")).toBe(19);
    expect(await fuelOf("[1, 2, 3].indexOf(3)")).toBe(20);
    expect(await fuelOf("[1, 2, 3].lastIndexOf(1)")).toBe(20);
    expect(await fuelOf("[1, 2, 3].at(1)")).toBe(17);
    expect(await fuelOf('[1, 2, 3].join("-")')).toBe(20);
    expect(await fuelOf("const xs = [1, 2, 3]; xs.push(4)")).toBe(19);
    expect(await fuelOf("const xs = [1, 2, 3]; xs.pop()")).toBe(18);
    expect(await fuelOf("const xs = [1, 2, 3]; xs.shift()")).toBe(20);
    expect(await fuelOf("const xs = [1, 2, 3]; xs.unshift(0)")).toBe(22);
    expect(await fuelOf("const xs = [1, 2, 3]; xs.fill(0)")).toBe(22);
    expect(await fuelOf("const xs = [1, 2, 3]; xs.reverse()")).toBe(19);
    expect(await fuelOf("[3, 1, 2].slice(1).join('-')")).toBe(28);
    expect(await fuelOf('log.join(",")', { inputs: { log: ["a", "b"] } })).toBe(12);
    expect(await fuelOf("const xs = [1, 2, 3]; xs.splice(0)")).toBe(22);
    expect(await fuelOf("[1, 2, 3].flat()")).toBe(19);
  });
  test("ArrayPattern fuel delta grows with the number of bound slots", async () => {
    const names = (n: number): string => Array.from({ length: n }, (_, i) => `n${i}`).join(", ");
    const src = (n: number): string =>
      `const xs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]; const [${names(n)}] = xs;`;
    const one = await fuelOf(src(1));
    const ten = await fuelOf(src(10));
    expect(ten - one).toBe(9 * FUEL_SURCHARGE.perElement);
    expect(ten).toBeGreaterThan(one);
  });
  test("template literal: 1 + #spans", async () => {
    // Module 1 + VarDecl 1 + NumLit 1 = 3; ExprStmt 1 + TemplateLit (1+2) + 2×Ident = 6 → 9
    expect(await fuelOf("const x = 1; `${x}${x}`")).toBe(9);
  });
  test("while loop: per-test charge + back-edges", async () => {
    // Module 1 + (VarDecl 1 + NumLit 1) = 3
    // 4 tests × (While 1 + Binary 1 + Ident 1 + NumLit 1) = 16
    // 3 iterations × (Block 1 + ExprStmt 1 + Assign 1 + Binary 1 + Ident 1 + NumLit 1 + backEdge 1) = 21
    // ExprStmt 1 + Ident 1 = 2
    expect(await fuelOf("let i = 0; while (i < 3) { i = i + 1; } i")).toBe(42);
  });
  test("for: init once, per-test charge + back-edges", async () => {
    // Module 1
    // init: VarDecl 1 + NumLit 1 = 2
    // 3 tests × (For 1 + Binary 1 + Ident 1 + NumLit 1) = 12
    // 2 iterations × (Block 1 + update: Update 1 + backEdge 1) = 6 (the
    // assignment target is not a charged read, as for Assign)
    expect(await fuelOf("for (let i = 0; i < 2; i++) { }")).toBe(21);
  });
  test("for without a test still charges per iteration and exhausts", async () => {
    await expectCode("for (;;) { }", "KST_FUEL_EXHAUSTED", { budget: 1_000 });
  });
  test("for…of: setup + iterator steps + back-edges", async () => {
    // Module 1 + ForOf 1 + ArrayLit (2+2) + 2×NumLit = 8 setup
    // 2 iterations × (iterStep 1 + Block 1 + ExprStmt 1 + Assign 1 + Binary(+=… as Assign op) —
    //   body: s += x → ExprStmt 1 + Assign 1 + Ident 1 = 3; iterStep 1 + Block 1 + backEdge 1
    // per iteration total = 6; ×2 = 12
    // VarDecl s: 1 + NumLit 1 = 2 ; trailing ExprStmt 1 + Ident 1 = 2
    expect(await fuelOf("let s = 0; for (const x of [7, 8]) { s += x; } s")).toBe(24);
  });
  test("switch and optional-chain segments pay their fixed costs", () => {
    const num = (value: number) => rawNode("NumLit", [String(value)]);
    const switchRoot = rawNode(
      "Module",
      [],
      [
        rawNode(
          "SwitchStmt",
          [],
          [
            num(1),
            rawNode("Case", [], [num(1), rawNode("ExprStmt", [], [num(2)]), rawNode("Break")]),
          ],
        ),
      ],
    );
    // Module 1 + SwitchStmt 1 + discriminant 1 + Case 1 + case test 1
    // + ExprStmt 1 + body literal 1 + Break 1.
    expect(runRoot(switchRoot).fuelUsed).toBe(8);

    const matchAfterDefault = rawNode(
      "Module",
      [],
      [
        rawNode(
          "SwitchStmt",
          [],
          [
            num(1),
            rawNode("Default", [], [rawNode("ExprStmt", [], [num(0)])]),
            rawNode("Case", [], [num(1), rawNode("ExprStmt", [], [num(2)]), rawNode("Break")]),
          ],
        ),
      ],
    );
    // Searching past default does not enter it, so it pays no clause cost.
    expect(runRoot(matchAfterDefault).fuelUsed).toBe(8);

    const chainRoot = rawNode(
      "Module",
      [],
      [
        rawNode(
          "ExprStmt",
          [],
          [
            rawNode(
              "OptionalChain",
              [],
              [
                rawNode("NullLit"),
                rawNode(
                  "ChainIndex",
                  ["optional"],
                  [rawNode("Call", [], [rawNode("Ident", ["suppressed"]), rawNode("Missing")])],
                ),
                rawNode("ChainMember", ["continuous", "tail"]),
              ],
            ),
          ],
        ),
      ],
    );
    // Module 1 + ExprStmt 1 + OptionalChain 1 + base 1 + entered ChainIndex 1.
    // The key Call and later continuous segment are suppressed.
    expect(runRoot(chainRoot).fuelUsed).toBe(5);
  });
  test("call overhead 5; capability call 25 replaces it", async () => {
    // Arrow const: Module 1 + VarDecl 1 + Arrow 2 = 4; ExprStmt 1 + Call 5 + Ident 1 +
    // NumLit 1 + bare-Ident body 1 = 9 → 13.
    expect(await fuelOf("const id = (x: number) => x; id(4)")).toBe(13);
    // The function spelling is a different construct: Module 1 + FuncDecl 2 = 3;
    // ExprStmt 1 + Call 5 + Ident 1 + NumLit 1 + body Block 1 + Return 1 + Ident 1 = 11 → 14.
    expect(await fuelOf("function id(x: number) { return x; } id(4)")).toBe(14);
    // Capability: Module 1 + ExprStmt 1 + CapCall 25 + Member 1 + Ident 1 = 29
    const capFuel = await fuelOf("cap.ping()", {
      capabilities: { cap: { ping: () => "pong" } },
    });
    expect(capFuel).toBe(29);
  });
});

describe("relaxed receivers", () => {
  test("this costs 1; call and apply charge one call; bind charges Call and one closure", async () => {
    const harness = await relaxedHarness(
      `function self() { return this; }
      export function readThis() { return self(); }
      export function viaCall() { return self.call(1); }
      export function viaApply() { return self.apply(1, [1, 2]); }
      export function viaBind() { return self.bind(1); }`,
      {},
    );
    try {
      const run = (entry: string): [number, unknown[]] => {
        const allocs: unknown[] = [];
        const frame = {
          ...frameFixture(),
          alloc: (label: string, units: number) => allocs.push([label, units]),
        };
        harness.instance.invoke(entry, [], frame);
        return [frame.meter.used, allocs];
      };
      // Entry Block 1 + Return 1 + Call 5 + Ident 1; callee Block 1 + Return 1 + This 1.
      expect(run("readThis")).toEqual([11, []]);
      // Entry Block 1 + Return 1 + Member 1 + Ident 1 + NumLit 1 + one Call 5; callee as above.
      expect(run("viaCall")).toEqual([13, []]);
      // As viaCall, plus ArrayLit 2 + 2 + 2×NumLit (one array), and an iter-step per argument.
      expect(run("viaApply")).toEqual([21, [["array", 2]]]);
      // Entry Block 1 + Return 1 + Member 1 + Ident 1 + NumLit 1 + Call 5; one closure.
      expect(run("viaBind")).toEqual([10, [["closure", 1]]]);
    } finally {
      harness.instance.dispose();
    }
  });
});

describe("relaxed generators", () => {
  const GENERATORS = `
    function* evens(n: number) {
      for (let i = 0; i < n; i++) if (i % 2 === 0) yield i;
    }
    function* both(n: number) {
      yield* evens(n);
      yield* [n, n + 1];
    }
    export function sum(n: number) {
      let total = 0;
      for (const v of both(n)) total += v;
      return total;
    }
  `;
  /** One meter for the entry and every resumption entry it nests, as a client task budget. */
  const measure = async (n: number) => {
    const meter = new FuelMeter(1_000_000, true);
    const harness = await relaxedHarness(
      GENERATORS,
      {},
      {
        frame: () => ({ ...frameFixture(), meter }),
      },
    );
    try {
      const value = harness.instance.invoke("sum", [n], { ...frameFixture(), meter }).value;
      return { value, used: meter.used, trace: meter.trace };
    } finally {
      harness.instance.dispose();
    }
  };

  test("a generator loop charges the same fuel on repeated runs; a yield costs 1 and a delegated item one iter-step", async () => {
    const first = await measure(6);
    expect(first.value).toBe(0 + 2 + 4 + 6 + 7);
    for (let i = 0; i < 3; i++) {
      const again = await measure(6);
      expect(again.used).toBe(first.used);
      expect(again.trace).toEqual(first.trace);
    }
    // Three `yield` statements run in `evens`, and two `yield*` in `both`.
    const yields = first.trace!.filter(([label]) => label === "Yield");
    expect(yields).toEqual(Array.from({ length: 5 }, () => ["Yield", 1]));
    // Each delegated item, and the step that finds each inner iterator done: 3 + 1 and 2 + 1.
    const steps = first.trace!.filter(([label]) => label === "iter-step").length;
    // The outer for…of also steps 5 items plus its final done step.
    expect(steps).toBe(4 + 3 + 6);
  });
});

describe("array-walk fuel scales with visited length (#877)", () => {
  const ROSTER = [
    { method: "includes", stmt: "xs.includes(-1)" },
    { method: "indexOf", stmt: "xs.indexOf(-1)" },
    { method: "lastIndexOf", stmt: "xs.lastIndexOf(-1)" },
    { method: "shift", stmt: "xs.shift()" },
    // reverse bills floor(n/2) pair iterations, not n.
    { method: "reverse", stmt: "xs.reverse()" },
    { method: "join", stmt: 'xs.join(",")' },
    { method: "slice", stmt: "xs.slice()" },
    { method: "unshift", stmt: "xs.unshift(0)" },
    { method: "fill", stmt: "xs.fill(0)" },
    { method: "concat", stmt: "xs.concat([])" },
    { method: "splice", stmt: "xs.splice(0)" },
    { method: "flat", stmt: "xs.flat()" },
  ] as const;

  const lit = (n: number): string => `[${Array.from({ length: n }, (_, i) => i).join(",")}]`;
  const source = (n: number, stmt: string): string => `const xs = ${lit(n)}; ${stmt}`;
  const base = (n: number): string => `const xs = ${lit(n)}; xs`;

  test.each(ROSTER)(
    "$method costs strictly more at N=300 than at N=3; same source bills the same twice",
    async ({ stmt }) => {
      // Subtract the shared literal so construction cannot smuggle a pass
      // through: without the walk charge both deltas are the call overhead.
      const walk = async (n: number): Promise<number> =>
        (await fuelOf(source(n, stmt))) - (await fuelOf(base(n)));
      expect(await walk(300)).toBeGreaterThan(await walk(3));
      const large = source(300, stmt);
      expect(await fuelOf(large)).toBe(await fuelOf(large));
    },
  );

  test("splice and flat exhaust KST_FUEL_EXHAUSTED when the walk cannot be paid", async () => {
    // Pay N=300 construction plus the N=3 walk, not the N=300 walk.
    // An O(1) splice/flat would succeed; a per-visit walk must not.
    for (const stmt of ["xs.splice(0)", "xs.flat()"] as const) {
      const walk3 = (await fuelOf(source(3, stmt))) - (await fuelOf(base(3)));
      const budget = (await fuelOf(base(300))) + walk3 + 10;
      const err = (await expectCode(source(300, stmt), "KST_FUEL_EXHAUSTED", { budget })) as {
        quarantine?: boolean;
      };
      expect(err.quarantine).toBe(true);
    }
  });

  test("a large-N owned walk under a small budget stops after the paid visits", async () => {
    // Budget-bounded visit count: fuel bounds the work. The Nth index
    // [[Get]] must not run until the charge for visit N-1 has been spent.
    // A post-loop lump and a post-loop unit spend both visit every element
    // first; an in-loop charge cannot. Trace shape alone cannot tell those
    // apart — Mutation B records N unit charges after walking N. Wall-time
    // is not an assertion: it passed against the unfixed form on this host.
    const N = 200;
    const paid = 10;
    const rootIncludes = await nf("xs.includes(-1)");
    const rootFlat = await nf("xs.flat()");
    const origRebuild = freezeMod.rebuildIn;

    const counting = (xs: number[], onGet: () => void): number[] =>
      new Proxy(xs, {
        get(target, prop, receiver) {
          if (typeof prop === "string" && /^[0-9]+$/.test(prop)) onGet();
          return Reflect.get(target, prop, receiver);
        },
      }) as number[];

    const prefixOf = (root: Awaited<ReturnType<typeof nf>>, xs: number[]): number => {
      const interp = new Interpreter();
      const meter = interp.createMeter(100_000, true);
      interp.run(root, { meter, inputs: { xs } });
      const walkCost = (meter.trace ?? [])
        .filter((entry) => entry[0] === "array-walk")
        .reduce((sum, entry) => sum + entry[1], 0);
      return meter.used - walkCost;
    };

    const probe = (root: Awaited<ReturnType<typeof nf>>): void => {
      const xs = Array.from({ length: N }, (_, i) => i);
      const budget = prefixOf(root, xs) + paid;
      let visits = 0;
      // Inputs cross through rebuildIn, not deepFreeze. The
      // counting Proxy must wrap the interpreter's copy (a spy on
      // deepFreeze sees visits === 0). Bound is unchanged — Mutation B pin.
      const spy = vi
        .spyOn(freezeMod, "rebuildIn")
        .mockImplementation((value: unknown, intern?: WeakMap<object, object>) => {
          const copy = origRebuild(value, intern);
          return Object.is(value, xs)
            ? counting(copy as number[], () => {
                visits += 1;
              })
            : copy;
        });
      try {
        const interp = new Interpreter();
        const meter = interp.createMeter(budget, true);
        let threw: { code?: string } | undefined;
        try {
          interp.run(root, { meter, inputs: { xs } });
        } catch (e) {
          threw = e as { code?: string };
        }
        expect(threw?.code).toBe("KST_FUEL_EXHAUSTED");
        const walkCosts = (meter.trace ?? [])
          .filter((entry) => entry[0] === "array-walk")
          .map((entry) => entry[1]);
        // The exhausting charge is recorded, so the trace is paid+1 unit
        // steps. Mutation B produces the same multiset — visits pin order.
        expect(walkCosts.length).toBeGreaterThan(0);
        expect(walkCosts.every((c) => c === FUEL_SURCHARGE.iterStep)).toBe(true);
        // Dead probe (visits === 0) must not pass: that is the hole Mutation B
        // walks through if we only assert the charge multiset.
        expect(visits).toBeGreaterThan(0);
        expect(visits).toBeLessThanOrEqual(paid + 1);
        expect(visits).toBeLessThan(N);
      } finally {
        spy.mockRestore();
      }
    };

    probe(rootIncludes);
    probe(rootFlat);
  });
});

describe("split kinds keep their fuel", () => {
  // Every kind split from a marker form that the interpreter evaluates: `Case`/`Default`
  // (from `SwitchClause`), `PatternParam` (destructured and rest parameters, from `Param`),
  // `PatternDefault` (from `PatternProp`) and, relaxed only, `NonNull` (from `AsExpr`); plus the
  // kinds that gained `Missing` fields (`Call` type arguments, `Return`, `For`, function type
  // parameters). The expected totals were measured on the pre-split tree (`fbc5c0cab`).
  const STRICT = `
    function pick(n: number): string {
      switch (n) {
        case 0: return "zero";
        case 1:
        case 2: { const t = n * 10; return "small" + t; }
        default: return "many";
        case 9: return "nine";
      }
    }
    function quiet(n: number): number {
      let hits = 0;
      switch (n) { case 1: hits += 1; }
      switch (n) { default: hits += 10; }
      return hits;
    }
    function sum({ a, b = 2 }: { a: number; b?: number }, [c, d = 4]: number[], ...rest: number[]): number {
      let total = a + b + c + d;
      for (const r of rest) total += r;
      return total;
    }
    const holes = ({ x: [p = 1, , q] = [] }: { x?: (number | undefined)[] }) => p + (q ?? 0);
    function identity<T>(value: T): T { return value; }
    function tail(): void { return; }
    const out: string[] = [];
    for (let i = 0, j = 3; i < j; i++, j--) out.push(pick(i));
    for (let k = 0; ; k++) { if (k > 1) break; }
    let w = 0;
    for (; w < 2;) w++;
    [out, pick(5), pick(9), quiet(1), quiet(2), sum({ a: 1 }, [3]), sum({ a: 1, b: 1 }, [1, 1], 5, 6),
      holes({ x: [undefined, 0, 7] }), holes({}), identity<number>(4), tail(), w];
  `;

  const RELAXED = `
    const box: { v?: number; w?: { n: number } } = { v: 3, w: { n: 2 } };
    function pick(n: number): string {
      switch (n) {
        case 1: return "one";
        default: return "other";
        case 3: return "three";
      }
    }
    function sum({ a, b = 2 }: { a: number; b?: number }, [c]: number[], ...rest: number[]): number {
      return a + b + c + rest.length;
    }
    const initial = [box.v!, box.w!.n, pick(1), pick(2), pick(3), sum({ a: 1 }, [4], 7, 8)];
    export function work(): unknown[] {
      const local = box!;
      return [initial, local.v! + 1, (box.w as { n: number }).n, pick(3), sum({ a: 2, b: 3 }, [1])];
    }
  `;

  /** Fuel by trace label, with each split kind folded into the kind it was split from. */
  const byLabel = (trace: readonly (readonly [string, number])[]): Record<string, number> => {
    const folded: Record<string, string> = {
      Case: "SwitchClause",
      Default: "SwitchClause",
      PatternDefault: "PatternProp",
    };
    const totals: Record<string, number> = {};
    for (const [label, cost] of trace) {
      const key = folded[label] ?? label;
      totals[key] = (totals[key] ?? 0) + cost;
    }
    return totals;
  };

  test("strict evaluation charges the pre-split totals", async () => {
    const result = await run(STRICT, { traceFuel: true });
    expect(result.value).toEqual([
      ["zero", "small10"],
      "many",
      "nine",
      11,
      10,
      10,
      15,
      8,
      1,
      4,
      undefined,
      2,
    ]);
    // `holes` is an arrow const: VarDecl 1 + Arrow 2, and its expression body runs no Block/Return.
    expect(result.fuelUsed).toBe(414);
    expect(byLabel(result.trace!)).toEqual({
      Module: 1,
      FuncDecl: 10,
      VarDecl: 11,
      Arrow: 2,
      ArrayLit: 30,
      NumLit: 49,
      For: 9,
      Binary: 21,
      Ident: 62,
      Block: 21,
      ExprStmt: 10,
      Member: 2,
      Call: 70,
      SwitchStmt: 8,
      SwitchClause: 17,
      Return: 10,
      StrLit: 4,
      Update: 8,
      "loop-edge": 8,
      If: 3,
      Break: 1,
      Assign: 5,
      ObjectLit: 12,
      Prop: 4,
      ObjectPattern: 4,
      PatternProp: 10,
      ArrayPattern: 12,
      RestElement: 2,
      ForOf: 2,
      "rest-own-key": 2,
      "iter-step": 2,
      Logical: 2,
    });
    const labels = new Set(result.trace!.map(([label]) => label));
    for (const split of ["Case", "Default", "PatternDefault"]) expect(labels).toContain(split);
  });

  test("relaxed evaluation, with non-null assertions, charges the pre-split totals", async () => {
    const activationMeter = new FuelMeter(1_000_000);
    const harness = await relaxedHarness(RELAXED, {}, { activationMeter });
    try {
      const frame = frameFixture();
      expect(harness.instance.invoke("work", [], frame).value).toEqual([
        [3, 2, "one", "other", "three", 9],
        4,
        2,
        "three",
        6,
      ]);
      expect(activationMeter.used).toBe(117);
      expect(frame.meter.used).toBe(69);
    } finally {
      harness.instance.dispose();
    }
  });

  test.each([
    [
      "a non-null assertion",
      "const v: { a?: number } = { a: 1 }; v.a!",
      "unexpected expression kind NonNull",
      "NonNull",
    ],
    [
      "an object method",
      "({ m() { return 1; } })",
      "object methods require a compiled module vehicle",
      "MethodProp",
    ],
    [
      "a computed object method",
      "({ ['k']() { return 1; } })",
      "object methods require a compiled module vehicle",
      "ComputedMethodProp",
    ],
  ])("strict evaluation still refuses %s", async (_label, source, message, nodeKind) => {
    const error = (await expectCode(source, "KST_INTERPRETER_EVALUATION_INVALID")) as {
      message: string;
      nodeKind?: string;
    };
    expect(error.message).toBe(`KST_INTERPRETER_EVALUATION_INVALID: ${message}`);
    expect(error.nodeKind).toBe(nodeKind);
  });
});

describe("determinism", () => {
  const PROGRAM = `
    function work(n: number): number {
      let acc = 0;
      for (const x of [1, 2, 3, 4, 5]) {
        let i = 0;
        while (i < n) { i += 1; acc += x * i; }
      }
      return acc;
    }
    work(7);
  `;

  test("identical source + inputs ⇒ identical fuel, across fresh interpreters", async () => {
    const first = await run(PROGRAM);
    for (let i = 0; i < 5; i++) {
      const again = await run(PROGRAM);
      expect(again.fuelUsed).toBe(first.fuelUsed);
      expect(again.value).toBe(first.value);
    }
  });

  test("fuel trace (kind sequence) is identical run-to-run", async () => {
    const a = await run(PROGRAM, { traceFuel: true });
    const b = await run(PROGRAM, { traceFuel: true });
    expect(a.trace).toBeDefined();
    expect(a.trace).toEqual(b.trace);
  });

  test("formatting/comment variants share one NF id and one fuel count (one-normalization)", async () => {
    const ugly = "let  s=0 ;\n// comment\nfor(const x of [1,2,3]){ s+=x }\ns";
    const pretty = "let s = 0;\nfor (const x of [1, 2, 3]) {\n  s += x;\n}\ns;";
    const [uglyRoot, prettyRoot] = [await nf(ugly), await nf(pretty)];
    expect(uglyRoot.id).toBe(prettyRoot.id);
    expect(await fuelOf(ugly)).toBe(await fuelOf(pretty));
  });

  test("runtime tracking charges identical fuel and allocation and renders the same output", async () => {
    const trace = async (occurrences: boolean) => {
      const activation = new FuelMeter(1_000_000, true);
      const meter = new FuelMeter(1_000_000, true);
      const alloc: [string, number, string][] = [];
      const jsx = eagerJsx();
      const harness = await relaxedHarness(EQUAL_OCCURRENCES, EAGER_FOR, {
        jsx: jsx.host,
        wire: true,
        occurrences,
        activationMeter: activation,
        frame: () => ({
          ...frameFixture(),
          meter,
          alloc: (label, units, node) => {
            alloc.push([label, units, node.id]);
          },
        }),
      });
      const out = [
        harness.invoke("Siblings"),
        harness.invoke("Branch", { on: true }),
        harness.invoke("Branch", { on: false }),
        harness.invoke("Rows", { rows: [1, 2, 3] }),
        harness.invoke("Passed"),
      ];
      jsx.drain();
      return {
        activation: activation.trace,
        invocation: meter.trace,
        alloc,
        out: JSON.stringify(out),
        calls: jsx.calls.map(({ kind, tag }) => `${kind}:${tag}`),
      };
    };
    const on = await trace(true);
    const off = await trace(false);
    expect(on.invocation!.length).toBeGreaterThan(0);
    expect(on.alloc.length).toBeGreaterThan(0);
    expect(on).toEqual(off);
  });

  test("input values change fuel only through control flow, deterministically", async () => {
    const src = "let i = 0; while (i < n) { i += 1; } i";
    const f3a = await run(src, { inputs: { n: 3 } });
    const f3b = await run(src, { inputs: { n: 3 } });
    const f4 = await run(src, { inputs: { n: 4 } });
    expect(f3a.fuelUsed).toBe(f3b.fuelUsed);
    expect(f4.fuelUsed).toBeGreaterThan(f3a.fuelUsed);
  });
});

describe("budgets and exhaustion (abort + quarantine + stable code)", () => {
  test("published budgets are honored", () => {
    expect(FUEL_BUDGET.memo).toBe(50_000);
    expect(FUEL_BUDGET.handler).toBe(250_000);
  });

  test("infinite loop exhausts and quarantines with KST_FUEL_EXHAUSTED", async () => {
    const err = (await expectCode("while (true) { }", "KST_FUEL_EXHAUSTED", {
      budgetKind: "memo",
    })) as { quarantine?: boolean; fuelUsed?: number };
    expect(err.quarantine).toBe(true);
    expect(err.fuelUsed).toBe(FUEL_BUDGET.memo);
  });

  test("exhaustion reproduces at the identical fuel state and offending node", async () => {
    const src = "let i = 0; while (true) { i += 1; }";
    const errs: Array<{ fuelUsed?: number; nodeId?: string; nodeKind?: string }> = [];
    for (let i = 0; i < 3; i++) {
      errs.push(
        (await expectCode(src, "KST_FUEL_EXHAUSTED", { budget: 1_000 })) as (typeof errs)[number],
      );
    }
    expect(errs[1]).toEqual(errs[0]);
    expect(errs[2]).toEqual(errs[0]);
    expect(errs[0]!.nodeId).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    expect(errs[0]!.nodeKind).toBeDefined();
  });

  test("exactly-at-budget succeeds; one below fails", async () => {
    const cost = await fuelOf("1 + 2"); // 5
    const root = await nf("1 + 2");
    const interp = new Interpreter();
    expect(interp.run(root, { budget: cost }).fuelUsed).toBe(cost);
    expect(() => interp.run(root, { budget: cost - 1 })).toThrowError(/KST_FUEL_EXHAUSTED/);
  });

  test("a named budget kind must be supplied — no ambient default", async () => {
    const root = await nf("1");
    expect(() => new Interpreter().run(root, {})).toThrowError(
      /KST_INTERPRETER_EVALUATION_INVALID/,
    );
  });

  test("pure inherits the calling meter (shared meter across calls)", async () => {
    const root = await nf("const f = (x: number) => x + 1; f(f(1))");
    const interp = new Interpreter();
    const meter = interp.createMeter(1_000);
    const result = interp.run(root, { meter });
    const standalone = interp.run(root, { budget: 1_000 });
    expect(result.fuelUsed).toBe(standalone.fuelUsed);
    // The same meter object keeps accumulating: a second run on it starts where the first ended.
    const second = interp.run(root, { meter });
    expect(meter.used).toBe(result.fuelUsed + second.fuelUsed);
  });
});

describe("size-amplifying string results abort KST_ALLOCATION_EXHAUSTED before the engine limit", () => {
  // The host's allocation hook (app-host `allocationHook`): a coded KST_ALLOCATION_EXHAUSTED abort past the budget.
  const meteredAlloc = (budget: number = 2_000_000) => {
    const state = { used: 0, events: [] as [AllocLabel, number][] };
    const hook: AllocHook = (label, units) => {
      state.events.push([label, units]);
      state.used += ALLOC_COST[label] * units;
      if (state.used > budget) {
        throw Object.assign(
          new Error(`KST_ALLOCATION_EXHAUSTED: allocation exhausted (${state.used})`),
          {
            code: "KST_ALLOCATION_EXHAUSTED",
            fault: "user",
            quarantine: true,
          },
        );
      }
    };
    return { state, hook };
  };
  const strictBody = (expr: string): string =>
    `let reached = false; function work(): string { try { return ${expr}; } catch { reached = true; return "caught"; } } [work(), reached];`;
  const relaxedBody = (expr: string): string =>
    `export function work(): string { try { return ${expr}; } catch { return "caught"; } }`;
  const strictRun = async (source: string, alloc: AllocHook): Promise<unknown> =>
    new Interpreter().run(await nf(source), { budgetKind: "handler", alloc }).value;
  const relaxedRun = async (source: string, alloc: AllocHook): Promise<unknown> => {
    const harness = await relaxedHarness(
      source,
      {},
      { frame: () => ({ ...frameFixture(), alloc }) },
    );
    try {
      return harness.invoke("work");
    } finally {
      harness.instance.dispose();
    }
  };
  const JOIN = `(() => { const big = "x".repeat(1000000); const xs: string[] = []; for (let i = 0; i < 600; i++) xs.push(big); return xs.join(""); })()`;
  const OVER: readonly [string, string][] = [
    ["repeat", `"x".repeat(6e8)`],
    ["padStart", `"x".padStart(6e8)`],
    ["join", JOIN],
    // A finite count whose length product overflows to Infinity: the charge is capped, not skipped.
    ["repeat overflow", `"ab".repeat(1e308)`],
  ];

  test.each(OVER)(
    "strict: %s aborts KST_ALLOCATION_EXHAUSTED and the catch never runs",
    async (_name, expr) => {
      const { hook } = meteredAlloc();
      await expect(strictRun(strictBody(expr), hook)).rejects.toMatchObject({
        code: "KST_ALLOCATION_EXHAUSTED",
      });
    },
  );

  test.each(OVER)(
    "relaxed: %s aborts KST_ALLOCATION_EXHAUSTED and the catch never runs",
    async (_name, expr) => {
      const { hook } = meteredAlloc();
      await expect(relaxedRun(relaxedBody(expr), hook)).rejects.toMatchObject({
        code: "KST_ALLOCATION_EXHAUSTED",
      });
    },
  );

  // A budget abort thrown by the allocation hook inside a caught error's own raise (the raise
  // charges the error object) must stay the hook's KST_ALLOCATION_EXHAUSTED; the `catch` never swallows it.
  const RAISE_LOOP = (bad: string): string =>
    `let n = 0; for (let i = 0; i < 20; i++) { try { ${bad} } catch { n++; } }`;

  test("strict: a budget abort during a caught raise stays KST_ALLOCATION_EXHAUSTED", async () => {
    const { hook } = meteredAlloc(5);
    await expect(
      strictRun(`${RAISE_LOOP("const v = 5; for (const x of v) {}")} n;`, hook),
    ).rejects.toMatchObject({ code: "KST_ALLOCATION_EXHAUSTED" });
  });

  test("relaxed: a budget abort during a caught raise is not swallowed", async () => {
    const { hook } = meteredAlloc(5);
    const source = `export function work(): number { ${RAISE_LOOP("for (const x of 5 as any) {}")} return n; }`;
    await expect(relaxedRun(source, hook)).rejects.toMatchObject({
      code: "KST_ALLOCATION_EXHAUSTED",
    });
  });

  const WITHIN = `["ab".repeat(1000), "ab".repeat(2.7), "ab".repeat("3"), "ab".repeat(NaN), "ab".repeat(0),
    "abc".padStart(10, "-"), "abc".padEnd(9.5), "abc".padStart(2, "-"), "abc".padEnd(10, ""),
    "abc".padStart(-4), "abc".padEnd("8", 7), ["a", "bc", null, 4].join("--"), [].join()]`;

  // Pinned from the pre-change code: each amplified result charged its length after the call,
  // and `join` charged its joined length once (10 for "a--bc----4", 0 for `[].join()`).
  const PRE_CHANGE_TOTAL = 2073;
  const PIECES: [AllocLabel, number][] = [
    ...([2000, 4, 6, 0, 0, 10, 9, 3, 3, 3, 8] as const).map((n): [AllocLabel, number] => [
      "string",
      n,
    ]),
    ["array", 4],
    // Per piece: "a", "--bc", "--" + "", "--4"; the empty join appends nothing.
    ["string", 1],
    ["string", 4],
    ["string", 2],
    ["string", 3],
    ["array", 0],
    ["array", 13],
  ];

  test("strict: within-budget repeat, pads and join charge the pre-change total", async () => {
    const { state, hook } = meteredAlloc();
    await strictRun(`${WITHIN};`, hook);
    expect(state.used).toBe(PRE_CHANGE_TOTAL);
    expect(state.events).toEqual(PIECES);
  });

  test("relaxed: within-budget repeat, pads and join charge the pre-change total", async () => {
    const { state, hook } = meteredAlloc();
    await relaxedRun(`export function work(): unknown { return ${WITHIN}; }`, hook);
    expect(state.used).toBe(PRE_CHANGE_TOTAL);
    expect(state.events).toEqual(PIECES);
  });
});

describe("catching runtime errors is deterministic", () => {
  const SOURCE = `
    let caughtCount = 0;
    const n: any = null;
    for (let i = 0; i < 100; i++) {
      try { n.x; } catch (e) { caughtCount += 1; }
    }
    caughtCount;
  `;

  async function once(): Promise<{ fuel: number; events: [AllocLabel, number][]; value: unknown }> {
    const events: [AllocLabel, number][] = [];
    const alloc: AllocHook = (label, units) => {
      events.push([label, units]);
    };
    const result = await run(SOURCE, { alloc });
    return { fuel: result.fuelUsed, events, value: result.value };
  }

  test("100 caught null reads use identical fuel and allocation on two runs", async () => {
    const first = await once();
    const second = await once();
    expect(first.value).toBe(100);
    expect(second.fuel).toBe(first.fuel);
    expect(second.events).toEqual(first.events);
    // Each caught error is one allocated error object.
    const objects = first.events.filter(([label]) => label === "object");
    expect(objects.reduce((sum, [, units]) => sum + units, 0)).toBeGreaterThanOrEqual(100);
  });
});

describe("relaxed classes", () => {
  const HTTP_ERROR = `
    export class HttpError extends Error {
      static readonly kind = "http";
      status: number;
      constructor(message: string, status: number) {
        super(message);
        this.name = this.constructor.name;
        this.status = status;
      }
      get retryable(): boolean { return this.status >= 500; }
    }
  `;
  const COUNTER = `
    export class Counter {
      private value = 0;
      label?: string;
      increment() { this.value++; return this.value; }
    }
  `;
  const SOURCE = `
    ${HTTP_ERROR}
    ${COUNTER}
    export class Box {
      n = 2;
      get double() { return this.n * 2; }
    }
    class Base { constructor() { this.a = 1; } }
    class Mid extends Base { constructor() { super(); this.b = 2; } }
    class Leaf extends Mid { constructor() { super(); this.c = 3; } }
    class Plain extends Error {}
    export function makeError() { return new HttpError("x", 503); }
    export function bump() { const c = new Counter(); c.increment(); return c.increment(); }
    export function makeBox() { return new Box(); }
    export function readBox() { return new Box().double; }
    export function readRetryable() { return new HttpError("x", 503).retryable; }
    export function makeLeaf() { return new Leaf(); }
    export function makePlain() { return new Plain("x"); }
  `;

  type Allocs = [string, number][];
  interface Entry {
    readonly fuel: number;
    readonly allocs: Allocs;
  }

  /** Runs `act` against a fresh instance; every entry frame it opens, in order. */
  async function measure(
    source: string,
    act: (h: Awaited<ReturnType<typeof relaxedHarness>>) => void,
  ): Promise<{ init: Entry; entries: Entry[] }> {
    const frames: { frame: ReturnType<typeof frameFixture>; allocs: Allocs }[] = [];
    const activationMeter = new FuelMeter(1_000_000);
    const initAllocs: Allocs = [];
    const harness = await relaxedHarness(
      source,
      {},
      {
        activationMeter,
        activationAlloc: (label, units) => initAllocs.push([label, units]),
        frame: () => {
          const allocs: Allocs = [];
          const frame = {
            ...frameFixture(),
            alloc: (label: string, units: number) => allocs.push([label, units]),
          };
          frames.push({ frame, allocs });
          return frame;
        },
      },
    );
    try {
      const initEntries = frames.length;
      act(harness);
      return {
        init: { fuel: activationMeter.used, allocs: initAllocs },
        entries: frames
          .slice(initEntries)
          .map(({ frame, allocs }) => ({ fuel: frame.meter.used, allocs })),
      };
    } finally {
      harness.instance.dispose();
    }
  }

  const entryOf = async (entry: string): Promise<{ init: Entry; entries: Entry[] }> =>
    measure(SOURCE, (h) => {
      h.invoke(entry);
    });

  test("a class definition charges ClassDecl, each member and its closure", async () => {
    // Module 1 + ClassDecl 2 + Ident 1 + ClassConstructor 1 + getter ClassMethod 1
    // + static ClassField 1 + StrLit 1; closures: constructor, getter. Instance fields wait.
    const http = await measure(HTTP_ERROR, () => {});
    expect(http.init).toEqual({
      fuel: 8,
      allocs: [
        ["closure", 1],
        ["closure", 1],
      ],
    });
    // Module 1 + ClassDecl 2 + ClassMethod 1; closures: the implicit constructor's, increment.
    const counter = await measure(COUNTER, () => {});
    expect(counter.init).toEqual({
      fuel: 4,
      allocs: [
        ["closure", 1],
        ["closure", 1],
      ],
    });
  });

  test("constructing: New, the fields of each level, one object per instance", async () => {
    // Block 1 + Return 1 + New 5 + Ident 1 = 8; Box's field: ClassField 1 + NumLit 1.
    expect((await entryOf("makeBox")).entries).toEqual([{ fuel: 10, allocs: [["object", 1]] }]);
    // Entry 8 + Counter's fields (value: ClassField 1 + NumLit 1; label: ClassField 1) = 11.
    const counter = await measure(
      COUNTER + "export function make() { return new Counter(); }",
      (h) => {
        h.invoke("make");
      },
    );
    expect(counter.entries).toEqual([{ fuel: 11, allocs: [["object", 1]] }]);
  });

  test("calling a method is an interpreted Call plus the body", async () => {
    // Construct 11 (above); each increment: ExprStmt 1 + Call 5 + Member 1 + Ident 1 = 8
    // (the second is a Return: same 8) + body Block 1 + ExprStmt 1 + Update 1 + Member 1
    // + This 1 + Return 1 + Member 1 + This 1 = 8. Entry Block 1 + VarDecl 1 + New 5 + Ident 1 = 8.
    expect((await entryOf("bump")).entries).toEqual([{ fuel: 43, allocs: [["object", 1]] }]);
  });

  test("a getter read: interpreted on an ordinary instance, a host re-entry through Reflect.get", async () => {
    // Entry Block 1 + Return 1 + Member 1 + New 5 + Ident 1 + field 2 = 11; Call 5;
    // body Block 1 + Return 1 + Binary 1 + Member 1 + This 1 + NumLit 1 = 6.
    expect((await entryOf("readBox")).entries).toEqual([{ fuel: 22, allocs: [["object", 1]] }]);
    // The same body, entered by host code: its own frame, no Call, no allocation.
    const host = await measure(SOURCE, (h) => {
      Reflect.get(h.invoke("makeBox") as object, "double");
    });
    expect(host.entries).toEqual([
      { fuel: 10, allocs: [["object", 1]] },
      { fuel: 6, allocs: [] },
    ]);
  });

  test("an object a host super constructor returned reads its getter through the host [[Get]]", async () => {
    // Not an ordinary instance: the interpreted read charges Member only, and the getter body
    // runs on a host re-entry frame (execution.md, "Relaxed crossing"). Pinned, not unified.
    // Entry Block 1 + Return 1 + Member 1 + New 5 + Ident 1 + 2 args = 11.
    // Construct: Block 1 + ExprStmt 1 + Call 5 + Super 1 + StrLit 1 + super into a host parent 25
    // + `this.name = this.constructor.name` 7 + `this.status = status` 5 + field `status` 1 = 47.
    // The getter frame: Block 1 + Return 1 + Binary 1 + Member 1 + This 1 + NumLit 1.
    expect((await entryOf("readRetryable")).entries).toEqual([
      { fuel: 58, allocs: [["object", 1]] },
      { fuel: 6, allocs: [] },
    ]);
    // Entry 10 + construct 47.
    expect((await entryOf("makeError")).entries).toEqual([{ fuel: 57, allocs: [["object", 1]] }]);
    // The implicit derived constructor: no Block, no Call, no Super; the host parent still 25.
    // Entry Block 1 + Return 1 + New 5 + Ident 1 + StrLit 1 = 9.
    expect((await entryOf("makePlain")).entries).toEqual([{ fuel: 34, allocs: [["object", 1]] }]);
  });

  test("a two-level authored super() chain runs in the interpreter and allocates one object", async () => {
    // Entry 8; Leaf, Mid, Base each Block 1; Leaf and Mid each ExprStmt 1 + Call 5 + Super 1;
    // Base body ExprStmt 1 + Assign 1 + Member 1 + This 1 + NumLit 1 = 5, and Mid's and Leaf's
    // after super() likewise. 8 + 3 + 14 + 15 = 40.
    let constructed = 0;
    const leaf = await measure(SOURCE, (h) => {
      const spy = vi.spyOn(Reflect, "construct");
      try {
        h.invoke("makeLeaf");
        constructed = spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
    });
    expect(leaf.entries).toEqual([{ fuel: 40, allocs: [["object", 1]] }]);
    expect(constructed).toBe(0);
  });

  test("host construction of a minted class charges the body and fields only", async () => {
    const host = await measure(SOURCE, (h) => {
      const Box = (h.invoke("makeBox") as object).constructor as new () => object;
      new Box();
    });
    expect(host.entries).toEqual([
      { fuel: 10, allocs: [["object", 1]] },
      { fuel: 2, allocs: [["object", 1]] },
    ]);
  });

  test("private members charge as public ones; a computed key charges its key at definition", async () => {
    const tally = (p: string) => `
      export class Tally {
        ${p}n = 0;
        [Symbol.iterator] = 1;
        ${p}bump() { this.${p}n++; }
        get ${p}size() { return this.${p}n; }
        [Symbol.asyncIterator]() { return 1; }
        run() { this.${p}bump(); return this.${p}size; }
      }
      export function tally() { return new Tally().run(); }
    `;
    const act = (h: Awaited<ReturnType<typeof relaxedHarness>>) => {
      h.invoke("tally");
    };
    const privateRun = await measure(tally("#"), act);
    // Module 1 + FuncDecl 2 + ClassDecl 2 + each key `Symbol.x` (Member 1 + Ident 1)
    // + ClassMethod 1 ×3 + ClassComputedMethod 1.
    expect(privateRun.init.fuel).toBe(13);
    // Entry Block 1 + Return 1 + Call 5 + Member 1 + New 5 + Ident 1 = 14; fields: ClassField 1
    // + NumLit 1, ClassComputedField 1 + NumLit 1 = 4. run: Block 1 + ExprStmt 1 + Call 5
    // + PrivateMember 1 + This 1, bump's body 5, Return 1 + PrivateMember 1 + This 1, the getter's
    // Call 5 and body 4 = 26.
    expect(privateRun.entries).toEqual([{ fuel: 44, allocs: [["object", 1]] }]);
    expect(privateRun).toEqual(await measure(tally("_"), act));
    expect(privateRun).toEqual(await measure(tally("#"), act));
  });

  test("two runs charge identical fuel and allocation", async () => {
    for (const entry of ["makeError", "bump", "readBox", "readRetryable", "makeLeaf"]) {
      expect(await entryOf(entry)).toEqual(await entryOf(entry));
    }
  });
});

describe("relaxed destructuring assignment", () => {
  const SOURCE = `
    export function bare() { let a = 1; let b = 2; }
    export function swap() { let a = 1; let b = 2; [a, b] = [b, a]; }
    export function object() { let a = 1; let b = 2; ({ a, k: b = 3 } = { a: 2, k: 4 }); }
    export function loop() {
      let a = 0;
      let b = 1;
      let rest: number[] = [];
      const o: Record<string, unknown> = { k: 0 };
      for (let i = 0; i < 20; i++) {
        [a, b = 3, ...rest] = [b, i % 2 === 0 ? undefined : i, a, i];
        ({ k: o.k, ...o.r } = { k: a + b, z: i });
      }
      return [a, b, rest, o];
    }
  `;

  /** The fuel and allocations of each entry frame `entry` opens, against a fresh instance. */
  async function entryCost(entry: string): Promise<[number, [string, number][]][]> {
    const frames: { meter: FuelMeter; allocs: [string, number][] }[] = [];
    const harness = await relaxedHarness(
      SOURCE,
      {},
      {
        frame: () => {
          const allocs: [string, number][] = [];
          const frame = {
            ...frameFixture(),
            alloc: (label: string, units: number) => allocs.push([label, units]),
          };
          frames.push({ meter: frame.meter, allocs });
          return frame;
        },
      },
    );
    try {
      const initEntries = frames.length;
      harness.invoke(entry);
      return frames.slice(initEntries).map(({ meter, allocs }) => [meter.used, allocs]);
    } finally {
      harness.instance.dispose();
    }
  }
  const fuel = async (entry: string): Promise<number> => (await entryCost(entry))[0]![0];

  test("each pattern kind costs its binding counterpart", async () => {
    const bare = await fuel("bare");
    // ExprStmt 1 + Assign 1 + ArrayLit (2 + 2) + 2×Ident; AssignArrayPattern 1 + 2 slots.
    expect((await fuel("swap")) - bare).toBe(11);
    // ExprStmt 1 + Assign 1 + ObjectLit (2 + 2) + 2×(Prop 1 + NumLit 1); AssignObjectPattern 1
    // + 2×AssignPatternProp 1. The default is not evaluated.
    expect((await fuel("object")) - bare).toBe(13);
  });

  test("a destructuring loop charges identical fuel and allocation on repeated runs", async () => {
    const first = await entryCost("loop");
    expect(first[0]![0]).toBeGreaterThan(0);
    expect(await entryCost("loop")).toEqual(first);
  });
});
