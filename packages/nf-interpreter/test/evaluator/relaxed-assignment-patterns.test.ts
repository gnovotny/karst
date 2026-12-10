// Destructuring assignment on the relaxed interpreter, against native strict-mode JavaScript. A
// leaf evaluates its reference (a member leaf's object and key), then the element read, the
// default when the read is `undefined`, then the store, as effects analysis reads it
// (`nf-effects/test/assignment-pattern-order.test.ts`). An array pattern over a live iterable
// pulls one item per element and closes the iterator on an early end or a throw.

import { describe, expect, test } from "vitest";

import { isInterpError } from "../../src/evaluator/index";
import { expectCode } from "./helpers";
import { caught, relaxedHarness } from "./relaxed-harness";

/** A host value both runs share: a log, and a logging iterable with `return`. */
function makeHost() {
  const events: string[] = [];
  return {
    log: (event: string): void => {
      events.push(event);
    },
    events: (): string[] => [...events],
    /** `nextThrowsAt` makes that step's `next` throw; `returnThrows` makes `return` throw. */
    iterable: (
      items: readonly unknown[],
      fail: { readonly nextThrowsAt?: number; readonly returnThrows?: boolean } = {},
    ) => ({
      [Symbol.iterator]() {
        let i = 0;
        return {
          next: () => {
            events.push(`next ${i}`);
            if (i === fail.nextThrowsAt) throw new Error(`next ${i} failed`);
            return i < items.length
              ? { done: false, value: items[i++] }
              : { done: true, value: undefined };
          },
          return: () => {
            events.push("return");
            if (fail.returnThrows === true) throw new Error("return failed");
            return { done: true, value: undefined };
          },
        };
      },
    }),
  };
}

/** Logging helpers and setter and getter classes, at module top level as classes must be. */
const PRELUDE = `
  const note = (event, value) => { host.log(event); return value; };
  class Sink {
    set a(v) { host.log("set a " + String(v)); }
    set b(v) { host.log("set b " + String(v)); }
    set c(v) { throw new Error("store " + String(v)); }
  }
  class Source {
    get x() { host.log("get x"); return undefined; }
    get y() { host.log("get y"); return 2; }
  }
  const sink = new Sink();
`;

function native(body: string): unknown {
  const host = makeHost();
  // oxlint-disable-next-line no-new-func -- the reference side of a differential test
  const result = new Function("host", `"use strict"; ${PRELUDE} ${body}`)(host) as unknown;
  return { result, events: host.events() };
}

async function interpreted(body: string): Promise<unknown> {
  const host = makeHost();
  const harness = await relaxedHarness(
    `import { host } from "host";\n${PRELUDE}\nexport function run() { ${body} }`,
    { host },
  );
  const result = harness.invoke("run");
  return { result, events: host.events() };
}

const ORDER: (readonly [string, string])[] = [
  [
    "array leaves: reference, element, default, store",
    `[note("obj a", sink).a, note("obj b", sink)[note("key b", "b")] = note("default", 9)] = note("source", [1]);`,
  ],
  [
    "object leaves: reference, getter, default, store",
    `({ x: note("obj a", sink).a = note("default", 5), y: note("obj b", sink).b } = new Source());`,
  ],
  [
    "a nested pattern's default before its leaf's reference",
    `[[note("inner", sink).a] = note("nested default", [3])] = [];`,
  ],
  [
    "array rest after its reference",
    `[note("obj a", sink).a, ...note("rest obj", sink).b] = [1, 2, 3];`,
  ],
  [
    "object rest after its reference",
    `const box = {}; ({ y: note("obj b", sink).b, ...note("rest obj", box).r } = { y: 1, z: 2 }); return box.r;`,
  ],
  [
    "a live iterable steps once per element and closes early",
    `[note("obj a", sink).a, , note("obj b", sink).b] = host.iterable([1, 2, 3, 4]);`,
  ],
  [
    "a live iterable is not closed once exhausted",
    `[note("obj a", sink).a, note("obj b", sink).b = 7] = host.iterable([1]);`,
  ],
  [
    "a live iterable's rest drains it",
    `const box = {}; [note("obj a", sink).a, ...box.r] = host.iterable([1, 2, 3]); return box.r;`,
  ],
  [
    "a throw in a leaf closes the live iterable",
    `const t = () => { throw new Error("leaf"); };
     try { [sink.a, t().x] = host.iterable([1, 2, 3]); } catch (e) { host.log("caught " + e.message); }`,
  ],
  [
    "identifier leaves, a swap and the expression's value",
    `let a = 1, b = 2; const v = ([a, b] = [b, a]); return [a, b, v];`,
  ],
  [
    "a default function takes its identifier's name",
    `let f, g; [f = () => 1] = []; ({ g = function () {} } = {}); return [f.name, g.name];`,
  ],
  [
    "member and index leaves through nested patterns",
    `const o = { n: [0, 0], m: {} }; let i = 1; ({ k: [o.n[i], o.m.x] } = { k: [3, 4] }); return o;`,
  ],
];

const TRY = (write: string): string =>
  `try { ${write} } catch (e) { host.log("caught " + e.message); }`;

ORDER.push(
  [
    "a throw in a default closes the live iterable",
    TRY(
      `let b; [sink.a, b = (() => { throw new Error("default"); })()] = host.iterable([1, undefined, 3]);`,
    ),
  ],
  [
    "a throw from a setter store closes the live iterable",
    TRY(`[sink.c] = host.iterable([1, 2]);`),
  ],
  [
    "a throwing next is not followed by return",
    TRY(`[sink.a, sink.b] = host.iterable([1, 2], { nextThrowsAt: 1 });`),
  ],
  [
    "a throwing return after an abrupt end is suppressed",
    TRY(
      `const t = () => { throw new Error("leaf"); }; [sink.a, t().x] = host.iterable([1, 2, 3], { returnThrows: true });`,
    ),
  ],
  [
    "a throwing return after a normal early end propagates",
    TRY(`[sink.a] = host.iterable([1, 2], { returnThrows: true });`),
  ],
);

/**
 * An array source is read in place, as its native iterator reads it: each step sees the current
 * length, and a step that found the end stays done though a default grows the array.
 */
const IN_PLACE: readonly (readonly [string, string])[] = [
  [
    "a default grows an exhausted array",
    `const arr = []; let a, b; [a = arr.push(1, 2), b] = arr; return [a, b];`,
  ],
  [
    "a declaration's default grows an exhausted array",
    `const arr = []; const [a = arr.push(1, 2), b] = arr; return [a, b];`,
  ],
  [
    "a rest after a default grew an exhausted array",
    `const arr = [1]; let a, b, r; [a, b = arr.push(5), ...r] = arr; return [a, b, r];`,
  ],
  [
    "a declaration's rest after a default grew an exhausted array",
    `const arr = [1]; const [a, b = arr.push(5), ...r] = arr; return [a, b, r];`,
  ],
  [
    "a default grows an array before its end",
    `const arr = [undefined, undefined]; let a, b, c; [a = arr.push(9), b, c] = arr; return [a, b, c];`,
  ],
  [
    "a declaration's default grows an array before its end",
    `const arr = [undefined, undefined]; const [a = arr.push(9), b, c] = arr; return [a, b, c];`,
  ],
  [
    "a hole steps an exhausted array",
    `const arr = []; let a, b; [, a = arr.push(1, 2), b] = arr; return [a, b];`,
  ],
];

describe("an array source is read in place", () => {
  test.each(IN_PLACE)("%s", async (_label, body) => {
    expect(await interpreted(body)).toEqual(native(body));
  });
});

describe("evaluation order equals native", () => {
  test.each(ORDER)("%s", async (_label, body) => {
    expect(await interpreted(body)).toEqual(native(body));
  });
});

const ERRORS: readonly (readonly [string, string])[] = [
  ["a const leaf", `const c = 1; [c] = [2];`],
  ["a leaf in its temporal dead zone", `[late] = [1]; let late = 0;`],
  ["an object pattern over null", `let a; ({ a } = null);`],
  ["an object pattern over undefined", `let a; ({ a } = undefined);`],
  ["an array pattern over a number", `let a; [a] = 1;`],
  ["a store into a primitive", `const s = "x"; [s.length] = [1];`],
  ["a store into a frozen object", `const o = Object.freeze({ x: 1 }); ({ y: o.x } = { y: 2 });`],
];

describe("errors are native and catchable", () => {
  test.each(ERRORS)("%s", async (_label, write) => {
    const body = `try { ${write} return "none"; } catch (e) { return e.name; }`;
    const expected = (native(body) as { result: unknown }).result;
    expect(expected).not.toBe("none");
    expect(((await interpreted(body)) as { result: unknown }).result).toBe(expected);
  });
});

describe("refusals match a plain assignment", () => {
  test("a blocked key refuses the leaf as `o.__proto__ = v` does", async () => {
    const refusal = async (write: string) => {
      const harness = await relaxedHarness(`export function run() { const o = {}; ${write} }`, {});
      const error = caught(() => harness.invoke("run"));
      return isInterpError(error) ? error.code : error;
    };
    expect(await refusal("o.__proto__ = {};")).toBe("KST_PROTOTYPE_MEMBER_AT_RUNTIME");
    expect(await refusal("[o.__proto__] = [{}];")).toBe("KST_PROTOTYPE_MEMBER_AT_RUNTIME");
  });

  // The key converts before the element read; an object key, whose conversion would run authored
  // code, refuses there, so no completing program observes when it converts.
  test("an object key with an authored toString refuses KST_INTERPRETED_FORM_UNSUPPORTED as `o[k] = v` does", async () => {
    const harness = await relaxedHarness(
      `export function run(write) {
        const o = {};
        const k = { toString() { return "a"; } };
        try { if (write) { [o[k]] = [1]; } else { o[k] = 1; } return "ran"; } catch { return "caught"; }
      }`,
      {},
    );
    for (const write of [true, false]) {
      const error = caught(() => harness.invoke("run", write));
      expect(isInterpError(error) ? error.code : error).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    }
  });
});

describe("where a pattern runs", () => {
  test("an async function runs a statement without await synchronously", async () => {
    const harness = await relaxedHarness(
      `export async function run() { await null; let a = 1, b = 2; [a, b] = [b, a]; return [a, b]; }`,
      {},
    );
    expect(await harness.invoke("run")).toEqual([2, 1]);
  });

  test("strict evaluation refuses it, as strict qualification does", async () => {
    await expectCode("let a = 0; [a] = [1];", "KST_INTERPRETER_EVALUATION_INVALID");
  });
});
