/**
 * The client build's catalog import rewrite. `karst/catalog` is a barrel of lines
 * `export { Button } from "./chunks/chunk-X.js"`, and esbuild parses every chunk a barrel names
 * (3.5 MB) before it shakes the unused ones away. So
 *
 *     import { Button, Card as C } from "karst/catalog";
 *
 * becomes one import per defining chunk, on the statement's line:
 *
 *     import { Button } from "/.../karst/dist/catalog/chunks/chunk-X.js"; import { Card as C } from "...";
 *
 * and esbuild parses only those chunks and what they import. The barrel is the map. The chunk path
 * is the barrel's directory joined with the barrel's relative path, the path the chunks' own
 * relative imports reach, so each chunk stays one module. Only a static named import of names the
 * barrel maps is rewritten; every other form stays on the barrel, which costs build time, never
 * correctness. The rewrite needs the barrel's package to declare the barrel free of side effects
 * (the release's `karst` does): only then does the barrel build leave out the chunks no used name
 * reaches, as the rewrite does; otherwise every import stays on the barrel. es-module-lexer finds the statements, so an import written inside a string, a
 * template or a comment is never rewritten.
 */
import { parse } from "es-module-lexer/js";

import { joinPath, readText, type FileStore } from "@karst/dependencies/files";
import { resolveImport, type ManifestMemo } from "@karst/dependencies/resolver";

import { CONDITIONS, sideEffectsOf } from "./bundle.js";

const CATALOG = "karst/catalog";

/** A barrel export: the chunk that defines it, relative to the barrel, and the chunk's name for it. */
export interface CatalogExport {
  readonly file: string;
  readonly name: string;
}

/** es-module-lexer's `ImportType.Static`. */
const STATIC = 1;
const IDENTIFIER = String.raw`[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*`;
const SPECIFIER = new RegExp(`^(${IDENTIFIER})(?:\\s+as\\s+(${IDENTIFIER}))?$`, "u");
const IMPORT_CLAUSE = /^import\s*\{([^}]*)\}\s*from\s*$/u;
const EXPORT_CLAUSE = /^export\s*\{([^}]*)\}\s*from\s*$/u;

/** The `[name, as]` pairs of a `{ A, B as C }` clause body, or undefined for any other shape. */
function namedPairs(body: string): [string, string][] | undefined {
  const parts = body.split(",").map((part) => part.trim());
  if (parts.length > 1 && parts.at(-1) === "") parts.pop();
  const pairs: [string, string][] = [];
  for (const part of parts) {
    const match = SPECIFIER.exec(part);
    if (match === null) return undefined;
    pairs.push([match[1]!, match[2] ?? match[1]!]);
  }
  return pairs;
}

/** Each static statement of `code` from `specifier` matching `clause`, with its pairs. */
function* statements(code: string, clause: RegExp, specifier?: string) {
  let imports;
  try {
    [imports] = parse(code);
  } catch {
    return;
  }
  for (const row of imports) {
    if (row.t !== STATIC || row.a !== -1 || row.n === undefined) continue;
    if (specifier !== undefined && row.n !== specifier) continue;
    // `s - 1` is the specifier's opening quote.
    const body = clause.exec(code.slice(row.ss, row.s - 1))?.[1];
    const pairs = body === undefined ? undefined : namedPairs(body);
    if (pairs !== undefined) yield { start: row.ss, end: row.se, from: row.n, pairs };
  }
}

/** The barrel's `export { A } from "./..."` and `export { A as B } from "./..."` exports, by exported name. */
export function catalogMap(barrel: string): Map<string, CatalogExport> {
  const map = new Map<string, CatalogExport>();
  for (const { from, pairs } of statements(barrel, EXPORT_CLAUSE))
    if (from.startsWith("./") || from.startsWith("../"))
      for (const [name, exported] of pairs) map.set(exported, { file: from, name });
  return map;
}

/**
 * `code` (JavaScript) with each named `karst/catalog` import whose every name `map` holds imported
 * from the chunks instead, `barrel` being the barrel's absolute path. Line numbers are kept.
 */
export function rewriteCatalogImports(
  code: string,
  barrel: string,
  map: ReadonlyMap<string, CatalogExport>,
): string {
  const directory = barrel.slice(0, barrel.lastIndexOf("/"));
  let out = "";
  let at = 0;
  for (const { start, end, pairs } of statements(code, IMPORT_CLAUSE, CATALOG)) {
    if (!pairs.every(([name]) => map.has(name))) continue;
    const chunks = new Map<string, string[]>();
    for (const [name, local] of pairs) {
      const { file, name: own } = map.get(name)!;
      const names = chunks.get(file) ?? [];
      names.push(own === local ? own : `${own} as ${local}`);
      chunks.set(file, names);
    }
    const lines = code.slice(start, end).split("\n").length - 1;
    out += code.slice(at, start);
    out += [...chunks]
      .map(
        ([file, names]) =>
          `import { ${names.join(", ")} } from ${JSON.stringify(joinPath(directory, file))}`,
      )
      .join("; ");
    out += "\n".repeat(lines);
    at = end;
  }
  return at === 0 ? code : out + code.slice(at);
}

/**
 * The rewrite over the build's file store: `code` of the module at `path`, against the barrel
 * `karst/catalog` resolves to from its directory under the client conditions (the instance the
 * build loads). Each directory's resolution and each barrel are read once.
 */
export function catalogImports(files: FileStore): (code: string, path: string) => Promise<string> {
  const manifests: ManifestMemo = new Map();
  const barrels = new Map<string, Promise<string | undefined>>();
  const maps = new Map<string, Promise<Map<string, CatalogExport> | undefined>>();
  const barrelFrom = (directory: string) => {
    let pending = barrels.get(directory);
    if (pending === undefined)
      barrels.set(
        directory,
        (pending = resolveImport(
          files,
          CATALOG,
          directory,
          "import",
          manifests,
          CONDITIONS.client.import,
          true,
        ).then((resolved) => (resolved.kind === "file" ? resolved.path : undefined))),
      );
    return pending;
  };
  const sideEffectFree = sideEffectsOf(files, manifests);
  const mapOf = (barrel: string) => {
    let pending = maps.get(barrel);
    if (pending === undefined)
      maps.set(
        barrel,
        (pending = sideEffectFree(barrel).then((free) =>
          free ? readText(files, barrel).then(catalogMap, () => undefined) : undefined,
        )),
      );
    return pending;
  };
  return async (code, path) => {
    if (!code.includes(CATALOG)) return code;
    const barrel = await barrelFrom(path.slice(0, path.lastIndexOf("/")));
    const map = barrel === undefined ? undefined : await mapOf(barrel);
    return map === undefined ? code : rewriteCatalogImports(code, barrel!, map);
  };
}
