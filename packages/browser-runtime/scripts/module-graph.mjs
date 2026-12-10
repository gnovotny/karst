// The release's static module graph, resolved by Node's own ESM
// resolver. Run with `--experimental-import-meta-resolve` (Node otherwise ignores the parent
// argument). Reads `{ root, entries }` as JSON on stdin, writes the graph as JSON on stdout.
// Paths in the output are relative to `root`, with `/` separators.
//
// A module's format follows Node's rules: `.mjs`/`.cjs` by extension; `.js` by the nearest
// package.json `type`, and for a package without one by syntax (ESM if it has import or export
// statements). A module that is ESM only by that syntax check carries `bySyntax: true`. Nothing is
// executed.
import { readFileSync, realpathSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const { init, parse } = await import(require.resolve("es-module-lexer"));
await init;

const { root, entries } = JSON.parse(readFileSync(0, "utf8"));
const realRoot = realpathSync(root);
const builtins = new Set(builtinModules);
const imagePath = (file) => relative(realRoot, file).split(sep).join("/");
const packageType = new Map();

function nearestType(file) {
  for (
    let directory = dirname(file);
    directory.startsWith(realRoot);
    directory = dirname(directory)
  ) {
    if (packageType.has(directory)) return packageType.get(directory);
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    } catch {
      continue;
    }
    const type = manifest.type === "module" || manifest.type === "commonjs" ? manifest.type : null;
    packageType.set(directory, type);
    return type;
  }
  return null;
}

/** `{ format, bySyntax }`: `bySyntax` when only the source's syntax made an untyped `.js` ESM. */
function format(file, source) {
  if (file.endsWith(".mjs")) return { format: "module" };
  if (file.endsWith(".cjs")) return { format: "commonjs" };
  if (file.endsWith(".json")) return { format: "json" };
  if (!file.endsWith(".js")) return { format: "other" };
  const type = nearestType(file);
  if (type === "module") return { format: "module" };
  if (type === "commonjs") return { format: "commonjs" };
  try {
    const [imports, exports] = parse(source);
    return imports.some((entry) => entry.d === -1) || exports.length > 0
      ? { format: "module", bySyntax: true }
      : { format: "commonjs" };
  } catch {
    return { format: "commonjs" };
  }
}

/**
 * `text` with a leading `#!` line (after an optional BOM) blanked to spaces, as the lowering lexes
 * it (`blankHashbang`, node-worker's `module/lower.ts`): es-module-lexer reads the line as code.
 */
function blankHashbang(text) {
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  if (!text.startsWith("#!", start)) return text;
  const end = /[\r\n\u2028\u2029]/u.exec(text.slice(start));
  const stop = end === null ? text.length : start + end.index;
  return text.slice(0, start) + " ".repeat(stop - start) + text.slice(stop);
}

const modules = {};
const queue = entries.map((entry) => realpathSync(join(realRoot, entry)));
while (queue.length > 0) {
  const file = queue.pop();
  const path = imagePath(file);
  if (path in modules) continue;
  const source = blankHashbang(readFileSync(file, "utf8"));
  const { format: kind, bySyntax } = format(file, source);
  const record = { format: kind, ...(bySyntax ? { bySyntax } : {}), imports: [] };
  modules[path] = record;
  if (kind !== "module") continue;
  const [imports] = parse(source);
  const parent = pathToFileURL(file).href;
  for (const entry of imports) {
    if (entry.n === undefined || entry.d === -2) continue;
    const specifier = entry.n;
    if (specifier.startsWith("node:") || builtins.has(specifier)) {
      record.imports.push({ specifier, builtin: specifier.replace(/^node:/u, "") });
      continue;
    }
    if (/^(?:data|https?):/u.test(specifier)) {
      record.imports.push({ specifier, external: true });
      continue;
    }
    let resolved;
    try {
      resolved = import.meta.resolve(specifier, parent);
    } catch (error) {
      record.imports.push({ specifier, unresolved: error?.code ?? "ERR_RESOLVE" });
      continue;
    }
    if (!resolved.startsWith("file:")) {
      record.imports.push({ specifier, unresolved: "ERR_NOT_FILE" });
      continue;
    }
    const target = realpathSync(fileURLToPath(resolved));
    record.imports.push({
      specifier,
      path: imagePath(target),
      ...(entry.d > -1 ? { dynamic: true } : {}),
    });
    queue.push(target);
  }
}
process.stdout.write(JSON.stringify({ modules }));
