import { runInNewContext } from "node:vm";
import ts from "@typescript/typescript6";
import { decode, encode } from "@karst/nf-core";
import { expect, test } from "vitest";
import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

test.each([
  "function inspect(value?: string) { return value ?? 'omitted'; }",
  "async function inspect(value?: string) { return value ?? 'omitted'; }",
  "const inspect = (value?: string) => value ?? 'omitted';",
  "const holder = { inspect: (value?: string) => value ?? 'omitted' };",
  "const holder = { inspect: function(value?: string) { return value ?? 'omitted'; } };",
  "function inspect(value?: string, fallback = 'default', ...rest: string[]) { return [value, fallback, rest]; }",
])("ordinary optional parameter preserves source and wire: %s", async (source) => {
  const root = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const wire = decode(encode(root));
  expect(wire).toEqual(root);
  expect(
    await normalizeSource(printModule(wire, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }),
  ).toEqual(root);
});

test("a platform template admits an optional parameter through source and wire", async () => {
  const source = `import { For } from "solid-js";
export function App(props: { items: string[] }) {
  return <For each={props.items}>{(item?) => <span>{item}</span>}</For>;
}`;
  const root = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  expect(decode(encode(root))).toEqual(root);
  expect(printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain("(item?) =>");
});

test("native omitted, explicit undefined, default and rest preserve arguments and function length", async () => {
  const source = `export function inspect(value?: string, fallback = "default", ...rest: string[]) {
    return [arguments.length, value ?? null, fallback, rest, inspect.length];
  }`;
  const printed = printModule(
    await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    {
      specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS,
    },
  );
  const load = (text: string) => {
    const exports: { inspect?: (...args: unknown[]) => unknown } = {};
    runInNewContext(
      ts.transpileModule(text, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      }).outputText,
      { exports },
    );
    return exports.inspect!;
  };
  for (const args of [
    [],
    [undefined],
    ["value", undefined, "tail"],
    ["value", "fallback", "a", "b"],
  ]) {
    expect(load(printed)(...args)).toEqual(load(source)(...args));
  }
});
