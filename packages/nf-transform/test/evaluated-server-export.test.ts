import { compiledServerCallableParts, serverModuleExportCallable } from "@karst/nf-core";
import { expect, test } from "vitest";

import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { reifyServerFunctionTransport } from "../src/server-operation-admission";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

test("a decorated module export owns its evaluated binding transport", async () => {
  const module = await normalizeSource(
    `"use server";
function decorate(inner: (value: string) => Promise<string>) {
  return async (value: number): Promise<boolean> => (await inner(String(value))) === "ok";
}
export const execute: (value: number) => Promise<boolean> = decorate(
  async (value: string): Promise<string> => value,
);
`,
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const declaration = module.children.find((node) => node.atoms[0] === "const")!;

  expect(serverModuleExportCallable(declaration)).toBeUndefined();
  expect(compiledServerCallableParts(declaration)).toMatchObject({
    form: "evaluated-module-export",
    name: "execute",
  });
  expect(reifyServerFunctionTransport(declaration)).toEqual({
    args: { elements: [{ kind: "number" }] },
    result: { kind: "boolean" },
  });
  expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
    "export const execute: (value: number) => Promise<boolean> = decorate(",
  );
});

test("a decorated module export without an evaluated binding contract is not transport-reifiable", async () => {
  const module = await normalizeSource(
    `"use server";
function decorate(inner: (value: string) => Promise<string>) { return inner; }
export const execute = decorate(async (value: string): Promise<string> => value);
`,
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const declaration = module.children.find((node) => node.atoms[0] === "const")!;

  expect(compiledServerCallableParts(declaration)).toBeNull();
  expect(reifyServerFunctionTransport(declaration)).toBeNull();
});

test("an optional evaluated-binding parameter is outside managed transport", async () => {
  const module = await normalizeSource(
    `"use server";
function decorate(inner: (value: number) => Promise<boolean>) { return inner; }
export const execute: (value?: number) => Promise<boolean> = decorate(
  async (value: number): Promise<boolean> => value > 0,
);
`,
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const declaration = module.children.find((node) => node.atoms[0] === "const")!;

  expect(compiledServerCallableParts(declaration)).toMatchObject({
    form: "evaluated-module-export",
  });
  expect(reifyServerFunctionTransport(declaration)).toBeNull();
});
