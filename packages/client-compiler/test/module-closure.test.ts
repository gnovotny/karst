import { parseSync } from "@babel/core";
import { describe, expect, it } from "vitest";

import { ClientCompileError } from "../src/compile/contracts";
import {
  assertNoDroppedNamesReferenced,
  assertNoFreeForeignNames,
  foreignDefinedNamesV1,
} from "../src/compile/module-closure";

describe.each([false, true])("dropped-name checks (existing AST: %s)", (reuseAst) => {
  function check(code: string) {
    const parsed = reuseAst ? parseSync(code, { babelrc: false, configFile: false }) : undefined;
    assertNoDroppedNamesReferenced(
      code,
      [
        { name: "removed", from: "src/z.ts" },
        { name: "other", from: "src/other.ts" },
        { name: "removed", from: "src/a.ts" },
      ],
      "src/App.tsx#App",
      parsed ?? undefined,
    );
  }

  it.each([
    "const retained = 1; export { retained };",
    'const text = "removed"; // other\n',
    "function local(removed) { return removed; }",
    "const obj = { removed: 1 }; void obj.removed;",
    "const obj = { removed() { return 1; } };",
    'import { removed } from "pkg"; void removed;',
  ])("accepts code without a free dropped reference: %s", (code) => {
    expect(() => check(code)).not.toThrow();
  });

  it.each([
    "void removed;",
    String.raw`void rem\u006fved;`,
    "const obj = { removed };",
    "const obj = { [removed]: 1 };",
    "function local(removed) { return removed; } void removed;",
  ])("refuses a free dropped reference: %s", (code) => {
    expect(() => check(code)).toThrowError(
      expect.objectContaining({
        code: "KST_CLIENT_COMPILE_FAILED",
        phase: "closure",
        slot: "src/App.tsx#App",
        message: expect.stringContaining('dropped name "removed" from "src/a.ts" and "src/z.ts"'),
      }),
    );
  });

  it("reports the first reference in source order and includes the others", () => {
    expect(() => check("void other; void removed; void other;")).toThrow(
      /dropped name "other".*\(also removed\)/u,
    );
  });
});

it("still refuses malformed syntax when dropped names are absent", () => {
  expect(() =>
    assertNoDroppedNamesReferenced("const = ;", [{ name: "absent", from: "src/a.ts" }], "s"),
  ).toThrowError(ClientCompileError);
});

describe("names another chunk binds, in a module that shares no scope with it", () => {
  const LATER = "later$2d979edb18e8e4f96c1c5e5192e924ad";
  const lazy = {
    slot: "src/lazy.tsx#later" as const,
    code: `function ${LATER}() {}\n_$define("src/lazy.tsx#later", ${LATER});\n`,
  };
  const reader = (code: string) => ({ slot: "src/App.tsx#App" as const, code });
  const check = (code: string) =>
    assertNoFreeForeignNames(
      code,
      foreignDefinedNamesV1([reader(code)], [lazy, reader(code)]),
      "src/App.tsx#App",
      parseSync(code, { babelrc: false, configFile: false })!,
    );

  it("refuses a name another chunk registers as its slot body, read free", () => {
    expect(() => check(`function App$79892e93() { return ${LATER}(); }`)).toThrow(
      /KST_CLIENT_COMPILE_FAILED: "later\$2d979edb18e8e4f96c1c5e5192e924ad", bound by another declaration's chunk, is free/u,
    );
  });

  it("accepts the name bound here, read as a member, or an unrelated free name of the same shape", () => {
    expect(foreignDefinedNamesV1([reader("void x;")], [lazy])).toEqual([]);
    expect(() =>
      check(
        `const ${LATER} = 1;\nfunction App$79892e93() { return [${LATER}, o.${LATER}, other$2d979edb18e8e4f96c1c5e5192e924ad]; }`,
      ),
    ).not.toThrow();
  });

  it("matches a slot literal Babel printed with escapes", () => {
    const unicode = {
      slot: "src/lazy.tsx#lädt" as const,
      code: 'function lädt$1() {}\n_$define("src/lazy.tsx#l\\xE4dt", lädt$1);\n',
    };
    expect(foreignDefinedNamesV1([reader("lädt$1();")], [unicode])).toEqual(["lädt$1"]);
  });

  it("finds the name a tracked chunk registers through its tracking table, and still refuses it read free", () => {
    const tracked = {
      slot: "src/lazy.tsx#later" as const,
      code: `function ${LATER}() {}\n_$define("src/lazy.tsx#later", _$trackTable.d(${LATER}));\n`,
    };
    const code = `function App$79892e93() { return ${LATER}(); }`;
    expect(foreignDefinedNamesV1([reader(code)], [tracked])).toEqual([LATER]);
    expect(() =>
      assertNoFreeForeignNames(
        code,
        foreignDefinedNamesV1([reader(code)], [tracked, reader(code)]),
        "src/App.tsx#App",
        parseSync(code, { babelrc: false, configFile: false })!,
      ),
    ).toThrow(/KST_CLIENT_COMPILE_FAILED: "later\$2d979edb18e8e4f96c1c5e5192e924ad"/u);
  });
});
