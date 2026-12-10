// Object-literal methods: relaxed interpretation runs them as method closures with native results,
// conversion methods included (`relaxed-coercion.test.ts` covers coercion); strict evaluation
// refuses them before any sibling property executes, and refuses a conversion that would call a
// record's own `toString` or `valueOf` KST_INTERPRETED_FORM_UNSUPPORTED.

import type { NormNode } from "@karst/nf-core";
import { normalizeSource } from "../../../nf-transform/src/index";
import { describe, expect, it } from "vitest";
import { rawNode, runRoot, val } from "./helpers";
import { frameFixture, relaxedHarness } from "./relaxed-harness";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

function returned(node: NormNode): NormNode | undefined {
  if (node.kind === "Return") return node.children[0];
  for (const child of node.children) {
    const found = returned(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** What native strict-mode JS returns for `body`. */
async function native(body: string): Promise<unknown> {
  // oxlint-disable-next-line no-new-func -- the reference side of a differential test
  return (await (new Function(`"use strict";\n${body}`)() as unknown)) as unknown;
}

async function interpreted(body: string): Promise<unknown> {
  const harness = await relaxedHarness(`export function read() { ${body} }`, {});
  try {
    return await harness.invoke("read");
  } finally {
    harness.instance.dispose();
  }
}

describe("strict evaluation refuses object methods", () => {
  const expressions = [
    "({ first: touch(), method() { return 1; } })",
    "({ [touch()]() { return 1; } })",
  ];

  it.each(expressions)("refuses %s before any property executes", async (expression) => {
    const module = await normalizeSource(`function inspect(touch) { return ${expression}; }`, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const value = returned(module)!;
    let calls = 0;
    expect(() =>
      runRoot(rawNode("Module", [], [rawNode("ExprStmt", [], [value])]), {
        capabilities: {
          touch: () => {
            calls++;
            return "key";
          },
        },
      }),
    ).toThrowError(expect.objectContaining({ code: "KST_INTERPRETER_EVALUATION_INVALID" }));
    expect(calls).toBe(0);
  });
});

describe("relaxed object methods match native", () => {
  it.each([
    `const o = { x: 2, m() { return this.x; } }; return o.m();`,
    `const o = { n: 1, add(step = 1) { this.n += step; return this.n; } }; return [o.add(), o.add(2), o.n];`,
    `const o = { m() {} }; return [o.m.name, typeof o.m, "prototype" in o.m];`,
    `const o = { m(a, b = 1, ...c) {} }; return o.m.length;`,
    `const k = "z"; const o = { [k + 1]() { return 1; } }; return [o.z1.name, o.z1()];`,
    `const o = { 1() {} }; return o[1].name;`,
    `const o = { "a b"() {} }; return o["a b"].name;`,
    `const o = { async [("a" + "b")]() { return 1; } }; return o.ab.name;`,
    `const o = { m() { return this; } }; const f = o.m; return f();`,
    `const o = { m() { return typeof this; } }; return [o.m.call(5), o.m.bind("s")()];`,
    `const o = { m() { return () => this.x; }, x: 4 }; return o.m()();`,
    `const o = { k: 2, m(x) { return x * this.k; } }; return [1, 2].map((x) => o.m(x));`,
    `const o = { m(x) { return x + 1; } }; return [1, 2].map(o.m);`,
    `const a = { m() { return this === a; } }; const b = { ...a }; return [a.m(), b.m()];`,
    `const o = { m() { return 1; }, m: 2 }; return o.m;`,
    `const o = { m: 2, m() { return 1; } }; return o.m();`,
    `const log = []; const o = { [(log.push("a"), "x")]() {}, [(log.push("b"), "y")]: 1 }; return log;`,
    `const o = { a: 1, m() {} }; return [Object.keys(o), Object.getOwnPropertyDescriptor(o, "m").enumerable];`,
    `return JSON.stringify({ x: 5, toJSON() { return this.x; } });`,
    `return [String({ toString() { return "x"; } }), [{ toString() { return "y"; } }].toString()];`,
    `const o = { toString() { return "own"; } }; return o.toString();`,
    `const o = { k: 3, async m() { await null; return this.k; } }; return o.m();`,
  ])("%s", async (body) => {
    expect(await interpreted(body)).toEqual(await native(body));
  });

  it("evaluates a suspended sibling before building the method", async () => {
    let calls = 0;
    const harness = await relaxedHarness(
      `import { touch } from "host";
      export async function inspect() {
        const o = { first: await touch(), method() { return this.first; } };
        return o.method();
      }`,
      {
        touch: () => {
          calls++;
          return Promise.resolve("key");
        },
      },
    );
    try {
      await expect(harness.invoke("inspect")).resolves.toBe("key");
      expect(calls).toBe(1);
    } finally {
      harness.instance.dispose();
    }
  });

  it("charges a method as a function-valued property", async () => {
    const fuel = async (literal: string) => {
      const frame = frameFixture();
      const harness = await relaxedHarness(
        `export function read() { return ${literal}; }`,
        {},
        { frame: () => frame },
      );
      try {
        harness.invoke("read");
        return frame.meter.used;
      } finally {
        harness.instance.dispose();
      }
    };
    expect(await fuel("{ m() { return 1; } }")).toBe(
      await fuel("{ m: function () { return 1; } }"),
    );
    expect(await fuel(`{ ["m"]() { return 1; } }`)).toBe(
      await fuel(`{ ["m"]: function () { return 1; } }`),
    );
  });
});

describe("relaxed object methods refuse what has no model", () => {
  it("refuses `new` on a method KST_INTERPRETED_FORM_UNSUPPORTED, past a try, where native throws TypeError", async () => {
    const body = `const o = { m() {} }; try { return new o.m(); } catch { return "caught"; }`;
    await expect(native(body)).resolves.toBe("caught");
    await expect(interpreted(body)).rejects.toMatchObject({
      code: "KST_INTERPRETED_FORM_UNSUPPORTED",
    });
  });

  it.each([
    ["super in a method", `const o = { m() { return super.x; } };`],
    ["a getter", `const o = { get x() { return 1; } };`],
    ["a setter", `const o = { set x(v) {} };`],
  ])("normalization refuses %s KST_UNSUPPORTED_SOURCE_FORM", async (_name, body) => {
    await expect(
      normalizeSource(`export function read() { ${body} return o; }`, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      }),
    ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
  });
});

describe("conversion calls an authored toString or valueOf", () => {
  const records = [
    `{ toString: () => "x" }`,
    `{ toString() { return "x"; } }`,
    `{ valueOf() { return 1; } }`,
  ];
  it.each([
    ...records.flatMap((record) => [
      `const o = ${record}; return ["" + o, o + 1, \`\${o}\`, "" + [o]];`,
      `return [${record}, ${record}].sort().map(String);`,
    ]),
    ...["toString", "join", "valueOf"].map(
      (member) => "const a = [1]; a." + member + ' = () => "x"; return ["" + a, `${a}`];',
    ),
  ])("relaxed: %s", async (body) => {
    expect(await interpreted(body)).toEqual(await native(body));
  });

  it("refuses under strict evaluation", async () => {
    await expect(val(`const o = { toString: () => "x" }; "" + o;`)).rejects.toMatchObject({
      code: "KST_INTERPRETED_FORM_UNSUPPORTED",
    });
  });

  it("projects an uncaught strict throw of such a record without refusing", async () => {
    await expect(val(`throw { toString: () => "x" };`)).rejects.toMatchObject({
      code: "KST_UNCAUGHT_THROW",
      thrown: "[object Object]",
    });
    await expect(val(`const a = [1, 2]; a.join = () => "x"; throw a;`)).rejects.toMatchObject({
      code: "KST_UNCAUGHT_THROW",
      thrown: "1,2",
    });
  });
});
