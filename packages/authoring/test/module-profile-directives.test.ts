import { describe, expect, test } from "vitest";

import { normalizeSource } from "@karst/nf-transform/normalize-source";

import { executionDirectivesOfModuleV1 } from "../src/nf-partition";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

async function read(source: string, path = "app/main.tsx") {
  return executionDirectivesOfModuleV1(
    await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
    path,
  );
}

describe("module execution directives from NF", () => {
  test.each([
    ['"use strict-profile";', "strict"],
    ['"use relaxed";', "relaxed"],
  ] as const)("reads %s from the module prologue", async (directive, interpreterProfile) => {
    const result = await read(`${directive}\nexport const value = 1;`);
    expect(result.directives.interpreterProfile).toBe(interpreterProfile);
    expect(result.diagnostics).toEqual([]);
  });

  test.each([
    '"use strict";\nexport const value = 1;',
    'export function run() { "use strict"; return 1; }',
  ])(
    'JavaScript\'s own "use strict" selects no profile and refuses nothing: %s',
    async (source) => {
      const result = await read(source);
      expect(result.directives.interpreterProfile).toBeUndefined();
      expect(result.diagnostics).toEqual([]);
    },
  );

  test("reads the server atom and the leading string statements", async () => {
    const result = await read(
      '"use server";\n"use interpreter";\n"use client";\nexport const value = 1;',
    );
    expect(result.directives).toEqual({
      forceNf: true,
      forceEsm: false,
      serverDirective: true,
      clientDirective: true,
    });
    expect((await read('export const value = "use esm";')).directives).toEqual({
      forceNf: false,
      forceEsm: false,
      serverDirective: false,
      clientDirective: false,
    });
  });

  test("refuses conflicting execution directives", async () => {
    const result = await read('"use esm";\n"use interpreter";\nexport const value = 1;');
    expect(result.directives).toMatchObject({ forceNf: true, forceEsm: true });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "conflicting-execution-directives",
        modulePath: "app/main.tsx",
      }),
    ]);
  });

  test("refuses conflicting strict and relaxed module profile directives", async () => {
    const result = await read('"use strict-profile";\n"use relaxed";\nexport const value = 1;');
    expect(result.directives.interpreterProfile).toBeUndefined();
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "conflicting-profile-directives",
        modulePath: "app/main.tsx",
      }),
    );
  });

  test.each([
    ['export function run() { "use relaxed"; return 1; }', "run"],
    ['export const run = () => { "use esm"; return 1; };', "run"],
    ['export const run = function inner() { "use interpreter"; return 1; };', "inner"],
    ['export const box = { run() { "use strict-profile"; return 1; } };', "run"],
    ['export function App() { "use esm"; return <div />; }', "App"],
    ['"use server";\nexport function add(x) { "use interpreter"; return x + 1; }', "add"],
  ])("refuses execution directives in callable prologues: %s", async (source, localName) => {
    const result = await read(source);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-execution-directive-scope",
        modulePath: "app/main.tsx",
        localName,
        repair: expect.objectContaining({ id: "choose-supported-execution-profile" }),
      }),
    ]);
  });

  test("an arrow prologue and a nested function prologue each refuse", async () => {
    const result = await read(
      '"use server";\nexport const add = (x) => { "use esm"; function nested() { "use interpreter"; return 1; } return x + nested(); };',
    );
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics).toEqual(
      expect.arrayContaining(
        ["add", "nested"].map((localName) =>
          expect.objectContaining({
            code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
            reason: "unsupported-execution-directive-scope",
            localName,
          }),
        ),
      ),
    );
  });

  // NF erases parentheses and prints a no-substitution template as a string literal, so the
  // printout re-admits as a directive; the refusal matches what re-admission would see.
  test.each([
    'export function f() { ("use esm"); return 1; }',
    "export function f() { `use esm`; return 1; }",
  ])(
    "refuses a directive-shaped expression statement NF prints as a directive: %s",
    async (source) => {
      expect((await read(source)).diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-execution-directive-scope",
          localName: "f",
        }),
      ]);
    },
  );

  test("a string after the callable prologue is inert", async () => {
    expect(
      (await read('export function run() { void 0; "use esm"; return 1; }')).diagnostics,
    ).toEqual([]);
  });

  test("results are cached per module node and carry the caller's path", async () => {
    const module = await normalizeSource(
      '"use interpreter";\nexport function read() { "use esm"; return 1; }',
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const first = executionDirectivesOfModuleV1(module, "app/main.ts");
    expect(executionDirectivesOfModuleV1(module, "app/main.ts").directives).toBe(first.directives);
    const other = executionDirectivesOfModuleV1(module, "app/other.ts");
    expect(other.directives).toBe(first.directives);
    expect(other.diagnostics[0]).toMatchObject({ modulePath: "app/other.ts", localName: "read" });
  });
});
