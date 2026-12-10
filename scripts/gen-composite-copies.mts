/**
 * Writes the copy text of the view composites: each composite's source with its relative imports
 * rewritten to `karst/catalog`, served as the catalog guidance section `component/<Name>/source`.
 * A project writes it to `src/catalog/<Name>.tsx` for a change its template's slots do not offer.
 *
 * Two checks refuse a copy, in both modes: each rewritten import must name a public
 * `karst/catalog` export bound to the declaration the relative import named, and the copy must
 * type-check as a project module under the catalog's compiler options, which the starters use.
 * `--check` also fails when the written text is stale.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "@typescript/typescript6";

import { writeFileIfChanged } from "./write-if-changed.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG_ROOT = join(REPO_ROOT, "packages/catalog");
const OUTPUT = "packages/catalog/src/solid-roster/composite-copies.gen.ts";
/** Export name to source module, by name. */
const COMPOSITES: Readonly<Record<string, string>> = {
  RecordDetailView: "src/solid/composite/record-detail-view.tsx",
  RecordListView: "src/solid/composite/record-list-view.tsx",
};

function relativeImports(file: ts.SourceFile): ts.ImportDeclaration[] {
  return file.statements.filter(
    (statement): statement is ts.ImportDeclaration =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text.startsWith("."),
  );
}

/** The source with each relative import's specifier replaced; every other byte is kept. */
export function rewrite(path: string, text: string): string {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let copy = text;
  for (const declaration of relativeImports(file).reverse()) {
    const specifier = declaration.moduleSpecifier;
    copy = `${copy.slice(0, specifier.getStart(file))}"karst/catalog"${copy.slice(specifier.end)}`;
  }
  return copy;
}

/** Each refusal of the two checks over one program holding the composites and their copies. */
export function refusals(
  copies: ReadonlyMap<string, { readonly path: string; readonly text: string }>,
): string[] {
  const configPath = join(CATALOG_ROOT, "tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile.bind(ts.sys));
  const { options } = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    CATALOG_ROOT,
    undefined,
    configPath,
  );
  // The copies are project modules outside the catalog's sources, as starters are; the gate
  // loads no ambient types into a project module.
  options.types = [];
  const virtual = new Map(
    [...copies].map(([name, { text }]) => [join(CATALOG_ROOT, "copies", `${name}.tsx`), text]),
  );
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile } = host;
  host.fileExists = (path) => virtual.has(path) || fileExists(path);
  host.readFile = (path) => virtual.get(path) ?? readFile(path);
  const program = ts.createProgram({
    rootNames: [...virtual.keys(), ...[...copies.values()].map(({ path }) => path)],
    options,
    host,
  });
  const checker = program.getTypeChecker();
  const found: string[] = [];
  for (const [name, { path }] of copies) {
    const copy = program.getSourceFile(join(CATALOG_ROOT, "copies", `${name}.tsx`))!;
    const original = program.getSourceFile(path)!;
    // The rewrite keeps every statement, so a relative import and its rewrite share an index.
    for (const declaration of relativeImports(original)) {
      const rewritten = copy.statements[original.statements.indexOf(declaration)];
      const bindings = (clause: ts.ImportClause | undefined) => [
        ...(clause?.name === undefined ? [] : [clause.name]),
        ...(clause?.namedBindings === undefined
          ? []
          : ts.isNamedImports(clause.namedBindings)
            ? clause.namedBindings.elements.map((element) => element.name)
            : [clause.namedBindings.name]),
      ];
      const imported = bindings(declaration.importClause);
      if (imported.length === 0) {
        found.push(
          `${name}: ${declaration.moduleSpecifier.getText(original)} imports no binding, so no karst/catalog export stands for it`,
        );
      }
      const copied = bindings((rewritten as ts.ImportDeclaration).importClause);
      const target = (node: ts.Identifier | undefined) => {
        const symbol = node === undefined ? undefined : checker.getSymbolAtLocation(node);
        return symbol === undefined ? undefined : checker.getAliasedSymbol(symbol);
      };
      imported.forEach((identifier, position) => {
        const declared = target(identifier);
        if (declared === undefined || declared !== target(copied[position])) {
          found.push(
            `${name}: ${identifier.text} from ${declaration.moduleSpecifier.getText(original)} ` +
              "is not a karst/catalog export bound to the same declaration",
          );
        }
      });
    }
    for (const diagnostic of [
      ...program.getSyntacticDiagnostics(copy),
      ...program.getSemanticDiagnostics(copy),
    ]) {
      const { line } = copy.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, " ");
      found.push(
        `${name}: the copy does not type-check as a project module: ${line + 1}: ${message}`,
      );
    }
  }
  return found;
}

function render(copies: ReadonlyMap<string, { readonly text: string }>): string {
  const rows = [...copies].map(([name, { text }]) => `  ${name}: ${JSON.stringify(text)},`);
  return [
    "// Generated by scripts/gen-composite-copies.mts from the composites' sources; do not edit.",
    "/** Each view composite's source with its relative imports rewritten to `karst/catalog`. */",
    "export const COMPOSITE_COPIES: Readonly<Record<string, string>> = Object.freeze({",
    ...rows,
    "});",
    "",
  ].join("\n");
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  if (argv.length > 1 || (argv.length === 1 && argv[0] !== "--check")) {
    process.stderr.write("usage: tsx scripts/gen-composite-copies.mts [--check]\n");
    return 2;
  }
  const copies = new Map(
    Object.entries(COMPOSITES).map(([name, source]) => {
      const path = join(CATALOG_ROOT, source);
      return [name, { path, text: rewrite(path, readFileSync(path, "utf8")) }];
    }),
  );
  const found = refusals(copies);
  for (const refusal of found) process.stderr.write(`gen-composite-copies: ${refusal}\n`);
  if (found.length > 0) return 1;
  const content = render(copies);
  const absolute = join(REPO_ROOT, OUTPUT);
  if (argv[0] !== "--check") {
    writeFileIfChanged(absolute, content);
    return 0;
  }
  let current = "";
  try {
    current = readFileSync(absolute, "utf8");
  } catch {
    // absent: stale
  }
  if (current === content) return 0;
  process.stderr.write(`${OUTPUT} is stale; run pnpm exec tsx scripts/gen-composite-copies.mts\n`);
  return 1;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
