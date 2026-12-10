// Relaxed object coercion follows native rules: operators, templates, `join` and the default `sort`
// order run ToPrimitive, calling authored `Symbol.toPrimitive`, `valueOf` and `toString` as
// interpreted calls under fuel and depth limits. Each case runs under the interpreter on both
// hosts' tables and natively and must agree. Strict interpretation keeps refusing KST_INTERPRETED_FORM_UNSUPPORTED.

import { describe, expect, test } from "vitest";

import { val } from "./helpers";
import {
  CLIENT_TABLE,
  frameFixture,
  relaxedHarness,
  SERVER_TABLE,
  stubAmbientValues,
} from "./relaxed-harness";

const CLIENT = { ambient: { table: CLIENT_TABLE, values: stubAmbientValues() } };
const SERVER = { ambient: { table: SERVER_TABLE, values: stubAmbientValues({}, SERVER_TABLE) } };

/** A throw as its name and message, so both sides compare as values. */
const settled = (body: string): string =>
  `try { ${body} } catch (e) { return ["threw", e.name, e.message]; }`;

function native(body: string): unknown {
  // oxlint-disable-next-line no-new-func -- the reference side of a differential test
  return new Function(settled(body))() as unknown;
}

async function interpreted(body: string, options: object = CLIENT): Promise<unknown> {
  const harness = await relaxedHarness(`export function read() { ${settled(body)} }`, {}, options);
  try {
    return await harness.invoke("read");
  } finally {
    harness.instance.dispose();
  }
}

const VALUE_OF = `{ valueOf() { return 2; } }`;
const BOTH = `{ valueOf() { return 1; }, toString() { return "s"; } }`;

const CASES: readonly string[] = [
  // unary and arithmetic: ToNumeric with the `number` hint
  `return [+[], +[5], +["7"], +[1, 2], -{}, -[2], +${VALUE_OF}, -${BOTH}];`,
  `return [[1] - [1], [4] * "2", ${VALUE_OF} % 4, 10 / ${VALUE_OF}, {} - 1];`,
  `const o = { n: 4, valueOf() { return this.n; } }; return o * 2;`,
  `return 1 - { valueOf() { return {}; }, toString() { return "3"; } };`,
  // `+`: ToPrimitive with no hint, so `valueOf` first
  `return ["" + {}, ({}) + "", [1, 2] + [3], [] + {}, 1 + [2], 1 + ${VALUE_OF}, "x" + ${BOTH}];`,
  `return [[] + [], [null, undefined] + "", [[1, [2]], 3] + ""];`,
  `return 1 + { valueOf() { return {}; }, toString() { return "t"; } };`,
  `return 1 + { valueOf() { return {}; }, toString() { return {}; } };`,
  `return 1 + { valueOf: 5, toString: "x" };`,
  `return 1 + { async valueOf() { return 1; } };`,
  // relational: the `number` hint, then string or number comparison
  `return [[1] < [3], [10] < [9], ({}) < 1, ${VALUE_OF} < 3, 2 >= [2], [2] > 1, "b" > ["a"], [] <= 0];`,
  // loose equality converts an object only against a primitive other than null and undefined
  `return [[] == 0, [0] == false, [1] == "1", ({}) == "[object Object]", [] == [], [null] == ""];`,
  `const a = []; return [a == a, a != a, ({}) == null, null == [], undefined != {}, ${BOTH} == 1];`,
  // templates: ToString, so `toString` first
  "return [`${[]}`, `${[1, [2, 3]]}`, `${{}}`, `${" + BOTH + "}`];",
  "return `${{ toString() { return {}; }, valueOf() { return 1; } }}`;",
  "return `${{ toString() { return {}; }, valueOf() { return {}; } }}`;",
  // join: each element by ToString, the separator too
  `return [{ toString() { return "a"; } }, [1, [2]], null, undefined, 3].join("-");`,
  `return [1, 2].join({ toString() { return "+"; } });`,
  `const a = [1, 2]; return [a.join({ toString() { a.push(9); return "-"; } }), a.length];`,
  "const a = [1]; a.push(a); return [a.join(), '' + a, `${a}`, [a, a].join()];",
  // an array's own conversion members
  "const a = [1, 2]; a.join = function () { return 'j' + this.length; }; return ['' + a, `${a}`, a.toString(), [a].join()];",
  `const a = [1]; a.join = 5; return ["" + a, a.toString()];`,
  `const a = [1]; a.join = () => 7; return [a.toString(), a + 1];`,
  "const a = [1]; a.toString = () => 't'; return ['' + a, `${a}`, [a].join(), a + 1];",
  "const a = [1]; a.valueOf = () => 5; return [a + 1, `${a}`, a > 4];",
  // Symbol.toPrimitive a host route defined
  "const o = {}; Object.defineProperty(o, Symbol.toPrimitive, { value(hint) { return hint; } }); return [`${o}`, o + '', +o, o == 'default'];",
  `const o = {}; Object.defineProperty(o, Symbol.toPrimitive, { value() { return {}; } }); return "" + o;`,
  "const o = { n: 3 }; Object.defineProperty(o, Symbol.toPrimitive, { value(h) { return h === 'number' ? this.n : 'x'; } }); return [o * 2, `${o}`];",
  // a host route's accessor and Symbol.toStringTag run as natively
  `const o = {}; Object.defineProperty(o, "valueOf", { get() { return () => 6; } }); return o + 1;`,
  `const o = {}; Object.defineProperty(o, Symbol.toStringTag, { get() { return "T"; } }); return "" + o;`,
  `return "" + { [Symbol.toStringTag]: "Tag" };`,
  // order: left before right, once each
  `const log = []; const at = (n) => ({ valueOf() { log.push(n); return n; } }); return [at(1) + at(2), at(1) < at(2), at(2) > at(1), at(1) - at(2), at(1) == 1, log];`,
  `const log = []; const at = (n) => ({ toString() { log.push(n); return String(n); } }); return [\`\${at(1)}\${at(2)}\`, [at(3), at(4)].join(), log];`,
  // a Symbol throws the native TypeError, before the right operand converts
  `const log = []; return Symbol() - { valueOf() { log.push(1); return 1; } };`,
  `return -Symbol();`,
  "return `${Symbol()}`;",
  `return [Symbol()].join();`,
  `return "" + { valueOf() { return Symbol(); } };`,
  `return { valueOf() { return Symbol(); } } < 1;`,
  // a throwing conversion method is catchable
  `return +{ valueOf() { throw new Error("v"); } };`,
  "return `${{ toString() { throw new TypeError('t'); } }}`;",
  `return [{ toString() { throw new RangeError("r"); } }].join();`,
  // update and compound assignment
  `let o = ${VALUE_OF}; o++; return o;`,
  `let a = [7]; a--; let b = {}; b++; return [a, b];`,
  `let s = "x"; s += ${BOTH}; let n = 1; n -= [1]; return [s, n];`,
  // nested coercion: a conversion method that converts
  `const inner = ${VALUE_OF}; const outer = { valueOf() { return inner * 3; } }; return outer + 1;`,
  `const o = { valueOf() { return "" + [this.k]; }, k: { toString() { return "5"; } } }; return o * 2;`,
  // live host values convert natively
  `const d = new Date(0); return [typeof (d + 1), d - 0, d < 1, \`\${d}\` === String(d), [d].join() === String(d), +d];`,
  `return [new Date(2000, 0, 1), new Date(1999, 0, 1)].sort().map((d) => d.getFullYear());`,
  `return "" + Object.create(null);`,
  `return [JSON.parse("[1,2]") + "", JSON.parse('{"a":1}') + ""];`,
  // the default sort order converts each element by ToString
  `return [{ toString() { return "b"; } }, { toString() { return "a"; } }].sort().map((o) => \`\${o}\`);`,
  `return [{ toString() { return "z"; } }, { toString() { return "y"; } }, undefined, 1].toSorted().map((o) => "" + o);`,
  `return [[2, 1], [1, 9], [10]].sort().map((a) => a.join("."));`,
  // a comparator result converts by ToNumber
  `return [3, 1, 2].sort((a, b) => ({ valueOf() { return a - b; } }));`,
  `return [3, 1, 2].toSorted((a, b) => [b - a]);`,
];

describe("relaxed object coercion matches native", () => {
  test.each(CASES)("client: %s", async (body) => {
    expect(await interpreted(body)).toEqual(native(body));
  });

  test.each(CASES)("server: %s", async (body) => {
    expect(await interpreted(body, SERVER)).toEqual(native(body));
  });

  test("a class instance converts through its class's methods", async () => {
    const source = `class P { toString() { return "p"; } valueOf() { return 4; } }
      export function read() { const p = new P(); return [\`\${p}\`, "" + p, p * 2, [p].join(), [p, 1].sort()[1] === p]; }`;
    for (const options of [CLIENT, SERVER]) {
      const harness = await relaxedHarness(source, {}, options);
      try {
        expect(await harness.invoke("read")).toEqual(["p", "4", 8, "p", true]);
      } finally {
        harness.instance.dispose();
      }
    }
  });
});

describe("relaxed coercion runs authored code under the run's limits", () => {
  test("a looping valueOf exhausts fuel KST_FUEL_EXHAUSTED, past a try", async () => {
    await expect(
      interpreted(
        `const o = { valueOf() { let i = 0; while (true) i++; } }; try { return +o; } catch { return "caught"; }`,
      ),
    ).rejects.toMatchObject({ code: "KST_FUEL_EXHAUSTED" });
  });

  test("a self-converting valueOf hits the call depth limit KST_EVALUATION_DEPTH_EXCEEDED", async () => {
    await expect(
      interpreted(
        `const o = { valueOf() { return +this; } }; try { return +o; } catch { return "caught"; }`,
      ),
    ).rejects.toMatchObject({ code: "KST_EVALUATION_DEPTH_EXCEEDED" });
  });

  test("a deeply nested array refuses KST_EVALUATION_DEPTH_EXCEEDED where a shallow one converts", async () => {
    const nested = (depth: number) =>
      `let a = []; for (let i = 0; i < ${depth}; i++) a = [a, i]; return ("" + a).length;`;
    expect(await interpreted(nested(150))).toEqual(native(nested(150)));
    for (const depth of [300, 2000]) {
      await expect(interpreted(nested(depth))).rejects.toMatchObject({
        code: "KST_EVALUATION_DEPTH_EXCEEDED",
      });
    }
  });

  test("conversion methods charge the invocation's fuel", async () => {
    const fuel = async (body: string) => {
      const frame = frameFixture();
      const harness = await relaxedHarness(
        `export function read() { ${body} }`,
        {},
        { ...CLIENT, frame: () => frame },
      );
      try {
        harness.invoke("read");
        return frame.meter.used;
      } finally {
        harness.instance.dispose();
      }
    };
    const plain = await fuel(`const o = { valueOf() { return 1; } }; return o + 1;`);
    const looping = await fuel(
      `const o = { valueOf() { let s = 0; for (let i = 0; i < 50; i++) s += i; return s; } }; return o + 1;`,
    );
    expect(looping - plain).toBeGreaterThan(50);
    const short = await fuel(`const xs = [1]; return "" + xs;`);
    const long = await fuel(`const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]; return "" + xs;`);
    expect(long).toBeGreaterThan(short);
  });

  test("an interpreted function nested in a converted array refuses KST_INTERPRETED_FORM_UNSUPPORTED", async () => {
    for (const body of [
      `const f = () => 1; return "" + [f];`,
      `const f = () => 1; return [f].join();`,
      "const f = () => 1; return `${[1, [f]]}`;",
      `const f = () => 1; return [f, f].sort();`,
      `const f = () => 1; return [f].toString();`,
      `const f = () => 1; return +f;`,
    ]) {
      await expect(interpreted(body), body).rejects.toMatchObject({
        code: "KST_INTERPRETED_FORM_UNSUPPORTED",
      });
    }
  });

  test("module initialization converts on the activation frame", async () => {
    const harness = await relaxedHarness(
      "const s = `${{ toString() { return 'init'; } }}`; export function read() { return s; }",
      {},
      CLIENT,
    );
    try {
      expect(harness.invoke("read")).toBe("init");
    } finally {
      harness.instance.dispose();
    }
  });
});

describe("strict coercion of an object refuses", () => {
  test.each([`+[];`, `-{};`, `[] == 0;`, `[1] < [3];`, `({}) < 1;`, `[1] - 1;`])(
    "%s refuses KST_INTERPRETED_FORM_UNSUPPORTED",
    async (body) => {
      await expect(val(body)).rejects.toMatchObject({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" });
    },
  );

  test("a record without conversion members still converts by `+`", async () => {
    await expect(val(`"" + {};`)).resolves.toBe("[object Object]");
  });
});
