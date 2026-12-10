/**
 * `karst/catalog/logic` is pure: a template's server body calls it, so it holds no JSX, imports only
 * other helpers and reads only the ES standard library, never a capability or a host global. Its
 * export list is the closed roster normalization admits.
 *
 * A first-party guard against the realistic mistake (reading `process`, `fetch` or `console`,
 * importing a capability), not a sandbox: it refuses `declare` and ambient declarations, which
 * could bring a host global into scope, and the names that reach one by value (`globalThis`,
 * `Function`, `eval`). Reflection tricks through `Reflect` or `Proxy` are out of scope.
 */
import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "@typescript/typescript6";
import { expect, test } from "vitest";
import { AUTHOR_IMPORTABLE_NAMED_EXPORTS } from "../../nf-transform/src/reserved-capabilities";
import * as logic from "../src/logic/index";

/** Standard names that hand out a host global or run code from a string. */
const HOST_REACHING_NAMES = new Set(["globalThis", "Function", "eval"]);

const LOGIC = resolve(dirname(fileURLToPath(import.meta.url)), "../src/logic");
const files = readdirSync(LOGIC, { recursive: true, encoding: "utf8" })
  .filter((name) => /\.[cm]?[jt]sx?$/u.test(name))
  .map((name) => join(LOGIC, name));

test("every helper file is TypeScript without JSX", () => {
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) expect(file).toMatch(/\.ts$/u);
});

test("helpers import only helpers and read only the ES standard library", () => {
  // No DOM and no Node types: a host global is then an unresolved name.
  const program = ts.createProgram(files, {
    lib: ["lib.es2022.d.ts"],
    types: [],
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
  });
  expect(
    ts
      .getPreEmitDiagnostics(program)
      .map((row) => ts.flattenDiagnosticMessageText(row.messageText, "\n")),
  ).toEqual([]);
  const checker = program.getTypeChecker();
  const inLogic = (path: string) => resolve(path).startsWith(`${LOGIC}/`);
  for (const file of files) {
    const source = program.getSourceFile(file)!;
    expect(source.isDeclarationFile, `${file} is a declaration file`).toBe(false);
    const visit = (node: ts.Node): void => {
      if (
        ts.canHaveModifiers(node) &&
        ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword)
      )
        throw new Error(`${file} holds an ambient declaration`);
      if (ts.isModuleDeclaration(node)) throw new Error(`${file} declares a module or namespace`);
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier !== undefined
      ) {
        const specifier = (node.moduleSpecifier as ts.StringLiteral).text;
        expect(specifier, file).toMatch(/^\.\.?\//u);
        expect(inLogic(resolve(dirname(file), specifier)), `${file} imports ${specifier}`).toBe(
          true,
        );
      }
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
        throw new Error(`${file} holds a dynamic import`);
      if (ts.isIdentifier(node)) {
        expect(HOST_REACHING_NAMES.has(node.text), `${file} names ${node.text}`).toBe(false);
        for (const declaration of checker.getSymbolAtLocation(node)?.declarations ?? []) {
          const owner = declaration.getSourceFile();
          expect(
            inLogic(owner.fileName) || program.isSourceFileDefaultLibrary(owner),
            `${file} reads ${node.text} from ${owner.fileName}`,
          ).toBe(true);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
});

// Normalization admits exactly the roster's names; the bridge of an interpreted server re-exports it.
test("the karst/catalog/logic roster equals the module's export list", () => {
  expect([...AUTHOR_IMPORTABLE_NAMED_EXPORTS.get("karst/catalog/logic")!].sort()).toEqual(
    Object.keys(logic).sort(),
  );
});
