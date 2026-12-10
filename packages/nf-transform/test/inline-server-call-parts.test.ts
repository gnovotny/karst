import {
  collectInlineServerFunctionSites,
  deepEqualNode,
  isImportStatement,
  type NormNode,
} from "@karst/nf-core";
import { expect, test } from "vitest";
import { callParts } from "./support/node-parts";

import { authenticatedInlineServerFunctionSitesOf } from "../src/project";
import { printModule } from "../src/print";
import { printProject } from "../src/print-project";
import { normalizeProjectModules } from "../src/project";
import { typeText } from "./support/type-text";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

/** The first statement after the module's import statements (imports are NF nodes). */
const firstDeclaration = (module: { readonly children: readonly NormNode[] }): NormNode =>
  module.children.find((node) => !isImportStatement(node))!;

function findKind(node: NormNode, kind: string): NormNode | undefined {
  if (node.kind === kind) return node;
  for (const child of node.children) {
    const hit = findKind(child, kind);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

function normalizeNative(source: string) {
  return normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
  });
}

const inlineAction = (
  typeArgs: string,
): string => `import { action as routerAction } from "@solidjs/router";
export const save = routerAction${typeArgs}(async (title: string): Promise<string> => {
  "use server";
  return title;
});
`;

const inlineQuery = (
  typeArgs: string,
): string => `import { query as routerQuery } from "@solidjs/router";
export const todos = routerQuery${typeArgs}(async (title: string): Promise<string> => {
  "use server";
  return title;
}, "todos");
`;

test("typed inline action and query preserve exact source sidecar/path and do not shift source identity", async () => {
  const untypedActionSource = inlineAction("");
  const typedActionSource = inlineAction("<string>");
  const untypedQuerySource = inlineQuery("");
  const typedQuerySource = inlineQuery("<string>");

  const untypedActionFile = (await normalizeNative(untypedActionSource)).files[0]!;
  const untypedAction = untypedActionFile.nf;
  const typedActionProject = await normalizeNative(typedActionSource);
  const typedAction = typedActionProject.files[0]!.nf;
  const untypedQueryFile = (await normalizeNative(untypedQuerySource)).files[0]!;
  const untypedQuery = untypedQueryFile.nf;
  const typedQueryProject = await normalizeNative(typedQuerySource);
  const typedQuery = typedQueryProject.files[0]!.nf;

  const actionCall = firstDeclaration(typedAction).children[0]!;
  const queryCall = firstDeclaration(typedQuery).children[0]!;
  const actionParts = callParts(actionCall)!;
  const queryParts = callParts(queryCall)!;
  expect(actionCall.children.map((child) => child.kind)).toEqual([
    "Ident",
    "TypeArgs",
    "InlineServerFunction",
  ]);
  expect(queryCall.children.map((child) => child.kind)).toEqual([
    "Ident",
    "TypeArgs",
    "InlineServerFunction",
    "StrLit",
  ]);
  expect(actionParts.runtimeArguments.map((child) => child.kind)).toEqual(["InlineServerFunction"]);
  expect(queryParts.runtimeArguments.map((child) => child.kind)).toEqual([
    "InlineServerFunction",
    "StrLit",
  ]);
  expect(actionParts.typeArguments.map(typeText)).toEqual(["string"]);
  expect(queryParts.typeArguments.map(typeText)).toEqual(["string"]);
  expect(actionParts.runtimeArguments[0]).toBe(actionCall.children[2]);
  expect(queryParts.runtimeArguments[0]).toBe(queryCall.children[2]);
  expect(actionParts.runtimeArguments.includes(actionParts.typeArguments[0]!)).toBe(false);
  expect(queryParts.runtimeArguments.includes(queryParts.typeArguments[0]!)).toBe(false);

  expect(findKind(typedAction, "InlineServerFunction")!.id).toBe(
    findKind(untypedAction, "InlineServerFunction")!.id,
  );
  expect(findKind(typedQuery, "InlineServerFunction")!.id).toBe(
    findKind(untypedQuery, "InlineServerFunction")!.id,
  );
  expect(typedAction.id).not.toBe(untypedAction.id);
  expect(typedQuery.id).not.toBe(untypedQuery.id);
  expect(actionCall.id).not.toBe(firstDeclaration(untypedAction).children[0]!.id);
  expect(queryCall.id).not.toBe(firstDeclaration(untypedQuery).children[0]!.id);

  const typedActionSites = authenticatedInlineServerFunctionSitesOf(typedActionProject.files[0]!)!;
  const untypedActionSites = authenticatedInlineServerFunctionSitesOf(untypedActionFile)!;
  const typedQuerySites = authenticatedInlineServerFunctionSitesOf(typedQueryProject.files[0]!)!;
  const untypedQuerySites = authenticatedInlineServerFunctionSitesOf(untypedQueryFile)!;
  // The import statement is statement 0.
  expect(typedActionSites).toHaveLength(1);
  expect(typedQuerySites).toHaveLength(1);
  expect(typedActionSites[0]!.nodePath).toEqual([1, 0, 2]);
  expect(typedQuerySites[0]!.nodePath).toEqual([1, 0, 2]);
  expect(typedActionSites[0]!.nodePath).toEqual(untypedActionSites[0]!.nodePath);
  expect(typedQuerySites[0]!.nodePath).toEqual(untypedQuerySites[0]!.nodePath);
  expect(typedActionSites[0]!.subject).toEqual(untypedActionSites[0]!.subject);
  expect(typedQuerySites[0]!.subject).toEqual(untypedQuerySites[0]!.subject);
  expect(typedActionSites[0]!.declarationId).toBe(untypedActionSites[0]!.declarationId);
  expect(typedQuerySites[0]!.declarationId).toBe(untypedQuerySites[0]!.declarationId);
  expect(
    typedActionSource.slice(typedActionSites[0]!.startOffset, typedActionSites[0]!.endOffset),
  ).toBe(
    untypedActionSource.slice(untypedActionSites[0]!.startOffset, untypedActionSites[0]!.endOffset),
  );
  expect(
    typedQuerySource.slice(typedQuerySites[0]!.startOffset, typedQuerySites[0]!.endOffset),
  ).toBe(
    untypedQuerySource.slice(untypedQuerySites[0]!.startOffset, untypedQuerySites[0]!.endOffset),
  );
  expect(
    typedActionSource
      .slice(typedActionSites[0]!.startOffset, typedActionSites[0]!.endOffset)
      .startsWith("async"),
  ).toBe(true);
  expect(
    typedActionSource.slice(typedActionSites[0]!.startOffset, typedActionSites[0]!.endOffset),
  ).toContain("use server");
  expect(collectInlineServerFunctionSites(typedAction, "app/main.tsx")[0]!.nodePath).toEqual([
    1, 0, 2,
  ]);
  expect(collectInlineServerFunctionSites(typedQuery, "app/main.tsx")[0]!.nodePath).toEqual([
    1, 0, 2,
  ]);

  const reprintedAction = printProject(typedActionProject)[0]!.text;
  const reparsedAction = (await normalizeNative(reprintedAction)).files[0]!.nf;
  expect(deepEqualNode(reparsedAction, typedAction)).toBe(true);
  expect(reparsedAction.id).toBe(typedAction.id);
  expect(printModule(reparsedAction, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
    printModule(typedAction, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
  );
  const reprintedQuery = printProject(typedQueryProject)[0]!.text;
  const reparsedQuery = (await normalizeNative(reprintedQuery)).files[0]!.nf;
  expect(deepEqualNode(reparsedQuery, typedQuery)).toBe(true);
  expect(reparsedQuery.id).toBe(typedQuery.id);
});

test("type-only native action/query Calls refuse empty runtime arguments instead of treating TypeAnn as source", async () => {
  const actionSource =
    'import { action } from "@solidjs/router";\nexport const native = action<string>();\n';
  const querySource =
    'import { query } from "@solidjs/router";\nexport const native = query<string>();\n';
  await expect(normalizeNative(actionSource)).rejects.toMatchObject({
    code: "KST_UNSUPPORTED_SOURCE_FORM",
    detail: expect.stringContaining(
      "Router action requires source and optional name-or-options only",
    ),
  });
  await expect(normalizeNative(querySource)).rejects.toMatchObject({
    code: "KST_UNSUPPORTED_SOURCE_FORM",
    detail: expect.stringContaining("Router query requires exactly source and key arguments"),
  });
});

// Transport types are type nodes: a literal type prints its value in canonical spelling.
test.each([
  ['"x; }"', '"x; }"'],
  ["'x;   }'", '"x;   }"'],
  ["`x; }`", '"x; }"'],
  ['"quote\\\"; }"', '"quote\\\"; }"'],
  ['"slash\\\\; }"', '"slash\\\\; }"'],
])(
  "inline transport types keep literal type %s as its value while compacting object syntax",
  async (literal, canonical) => {
    const source = `import { action as routerAction } from "@solidjs/router";
export const save = routerAction(async (value: { a: ${literal}; }): Promise<{ a: ${literal}; }> => {
  "use server";
  return value;
});`;
    const project = await normalizeNative(source);
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain(`(value: { a: ${canonical} }): Promise<{ a: ${canonical} }>`);
    const again = await normalizeNative(printed);
    expect(again.files[0]!.nf).toEqual(project.files[0]!.nf);
  },
);
