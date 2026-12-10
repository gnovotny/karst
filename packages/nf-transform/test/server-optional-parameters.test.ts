import { expect, test } from "vitest";
import { runInNewContext } from "node:vm";
import ts from "@typescript/typescript6";
import { deepEqualNode, decode, encode } from "@karst/nf-core";
import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { reifyServerFunctionTransport } from "../src/server-operation-admission";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

test("an optional named server parameter preserves its authored signature and contract", async () => {
  const module = await normalizeSource(
    `export async function saveProject(name: string, id?: string) {
    "use server";
    return id ? name + id : name;
  }`,
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const declaration = module.children.find((node) => node.kind === "FuncDecl")!;
  expect(declaration.children[0]!.children[1]!.atoms).toEqual(["id", "optional"]);
  expect(reifyServerFunctionTransport(declaration)?.args).toMatchObject({ optionalFrom: 1 });
  expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
    "id?: string",
  );
  expect(
    deepEqualNode(
      await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
      module,
    ),
  ).toBe(true);
  expect(deepEqualNode(decode(encode(module)), module)).toBe(true);
});

test("a rest server parameter is a variadic contract that round-trips and keeps argument length", async () => {
  const module = await normalizeSource(
    `export function inspectSlot(name: string, ...rest: (string | undefined)[]) {
    "use server";
    return { count: 1 + rest.length, value: rest[0] ?? null, name };
  }`,
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const declaration = module.children.find((node) => node.kind === "FuncDecl")!;
  expect(reifyServerFunctionTransport(declaration)?.args).toEqual({
    elements: [{ kind: "canonical" }],
    rest: { kind: "server-function-argument" },
  });
  const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  expect(printed).toContain("...rest: (string | undefined)[]");
  expect(
    deepEqualNode(
      await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      module,
    ),
  ).toBe(true);
  expect(deepEqualNode(decode(encode(module)), module)).toBe(true);
  const executable = ts.transpileModule(printed, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports: { inspectSlot?: (name: string, ...rest: (string | undefined)[]) => unknown } = {};
  runInNewContext(executable, { exports });
  expect(exports.inspectSlot!("new")).toEqual({ count: 1, value: null, name: "new" });
  expect(exports.inspectSlot!("new", undefined)).toEqual({ count: 2, value: null, name: "new" });
  expect(exports.inspectSlot!("rename", "p1")).toEqual({ count: 2, value: "p1", name: "rename" });
});

test("optional named parameters before a rest parameter keep their suffix", async () => {
  const module = await normalizeSource(
    `export function save(name?: string, ...tags: string[]) {
    "use server"; return [name, tags];
  }`,
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  expect(reifyServerFunctionTransport(module.children[0]!)?.args).toEqual({
    elements: [{ kind: "canonical" }],
    optionalFrom: 0,
    rest: { kind: "server-function-argument" },
  });
  expect(deepEqualNode(decode(encode(module)), module)).toBe(true);
});

test.each([
  `export function save(name = "new") { "use server"; return name; }`,
  `export function save(...[name]: string[]) { "use server"; return name; }`,
  `export function save({name}: {name: string}) { "use server"; return name; }`,
  `export const save = (...names: string[]) => { "use server"; return names; };`,
])("unsupported server parameter forms retain their refusal: %s", async (source) => {
  await expect(
    normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
  ).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
});

test("wire optional markers cannot claim defaults or a required suffix", async () => {
  const module = await normalizeSource(
    `export function save(name: string, id?: string) {
    "use server"; return name;
  }`,
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const fn = module.children[0]!;
  const params = fn.children[0]!;
  const optional = params.children[1]!;
  const defaultValue = fn.children[2]!.children[0]!.children[0]!;
  const withParams = (children: typeof params.children) => ({
    ...module,
    children: [{ ...fn, children: [{ ...params, children }, ...fn.children.slice(1)] }],
  });
  expect(() =>
    decode(encode(withParams([{ ...optional, children: [...optional.children, defaultValue] }]))),
  ).toThrow(/KST_MALFORMED_WIRE_INPUT/);
  expect(() => decode(encode(withParams([optional, params.children[0]!])))).toThrow(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  const ordinary = { ...module, children: [{ ...fn, atoms: ["save"] }] };
  expect(decode(encode(ordinary))).toEqual(ordinary);
});

test.each([
  "function helper(first?: string, fallback = 'default') {}",
  "function helper(first?: string, { second } = { second: '' }) {}",
])("ordinary optional suffix cannot become a server transport signature: %s", async (source) => {
  const module = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const fn = module.children[0]!;
  const server = await normalizeSource('function route(first?: string) { "use server"; }', {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
  const forged = { ...server, children: [{ ...server.children[0]!, children: fn.children }] };
  expect(() => decode(encode(forged))).toThrow(/KST_MALFORMED_WIRE_INPUT/);
});
