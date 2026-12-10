#!/usr/bin/env node
/**
 * scripts/lint-package-cycles.mjs — the workspace prod dependency graph is acyclic.
 *
 * WHY THIS EXISTS. A cycle between two packages means neither has an interface the other
 * respects. Build order becomes undefined, the two co-change permanently, and neither half can
 * be tested alone — the package boundary costs its tsconfig, barrel and vitest config while
 * buying no substitutability at all. A former catalog/renderer cycle was exactly that: 32 import
 * sites one way, 9 the other, declared in BOTH manifests, and 72,800 source lines that behaved as
 * one module with a boundary drawn through its middle. Final ownership puts client services in
 * `@karst/client-runtime` and shared policy in their neutral owners. This gate stops that cycle
 * from re-forming.
 *
 * WHAT IT GATES. Two things, both about the PRODUCTION graph:
 *
 *   1 · The prod dependency graph over workspace packages is acyclic. The graph is the UNION of
 *       what the manifests declare in `dependencies` and what `src/` actually value-imports,
 *       because either alone is escapable: a manifest edge with no import is stale metadata,
 *       and an import with no manifest edge is an undeclared dependency that would re-form a
 *       cycle while every `package.json` still read clean.
 *
 *   2 · No package declares the same workspace dep in both `dependencies` and
 *       `devDependencies`. That duplication is not cosmetic — it is how a prod edge HIDES. A
 *       reader (or a tool) checking only devDependencies concludes the edge is test-only and
 *       therefore a legitimate cycle; a reader checking only dependencies never sees the
 *       duplication. The former renderer package carried exactly this for `@karst/catalog`.
 *
 * WHAT IT DELIBERATELY DOES NOT GATE.
 *
 *   · devDependency cycles. A test suite legitimately reaches for a heavier sibling — the
 *     catalog/authoring/client-runtime/app-host SCC exists only through devDeps and is fine. Prod
 *     code is what must be layerable; test code is not shipped and has no build order to break.
 *
 *   · TYPE-ONLY imports. `import type { QueryFacet } from
 *     "@karst/server-operation/query/testing/queries"` creates no runtime edge or build-order constraint,
 *     so it cannot make a cycle that matters. Gating it would have made this checker red on a
 *     `client-runtime -> server-operation` type-only edge, which is not a runtime dependency — and a
 *     gate that is red for an unrelated reason is a gate that gets waived, at which point it
 *     protects nothing.
 *
 *   · Authoring-only source. The subtrees `lint-production-import-closure.mjs` names in
 *     AUTHORING_ONLY_SOURCE_SUBTREES (catalog library templates and stubs) are TSX written against
 *     the public `karst/*` specifiers a filled program keeps; no runtime loads or bundles them,
 *     and the release `karst` package bundles catalog. Counting their `karst/*` imports would
 *     report catalog <-> karst, a cycle no build order or module graph contains. The closure
 *     lint still fails any production import of such a file.
 *
 *   · Self-references. `@karst/catalog` importing `"@karst/catalog"` resolves through its
 *     own `exports` map. Three packages do this today. It is not a cycle between modules.
 *
 * RELATIVE IMPORTS COUNT. A relative specifier resolves from the importing file; the workspace
 * package whose directory holds the target owns it. `chat/src/x.ts` importing
 * `../../karst/src/y` is a chat -> karst edge exactly as `"karst/y"` would be, so a reach
 * into a sibling's `src/` cannot hide a cycle behind a path.
 *
 * WHY NO ALLOWLIST. The test-gate-registry membership gate carries a self-pruning allowlist,
 * because it was retrofitted onto a population that already
 * violated it. This one lands with the population at ZERO — removed the only prod cycle
 * in the same session that added the check. An allowlist would only be a place to put the next
 * one, so there isn't one: a new cycle is a hard failure with no seam to file it through.
 *
 * Usage:
 *   node scripts/lint-package-cycles.mjs            # check, exit 1 on any cycle
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "@typescript/typescript6";

import { AUTHORING_ONLY_SOURCE_SUBTREES } from "./lint-production-import-closure.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, "..");

/** Workspace globs, mirroring `pnpm-workspace.yaml`'s `packages/*`. Kept literal: stable. */
const WORKSPACE_DIRS = ["packages"];

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts"]);

/**
 * Every workspace package, by name.
 *
 * @param {string} [repoRoot]
 * @returns {Map<string, {name: string, dir: string, prodDeps: Set<string>, devDeps: Set<string>}>}
 */
export function workspacePackages(repoRoot = DEFAULT_REPO_ROOT) {
  /** @type {Map<string, {name: string, dir: string, prodDeps: Set<string>, devDeps: Set<string>}>} */
  const found = new Map();
  const manifests = [];
  for (const entry of WORKSPACE_DIRS) {
    const abs = resolve(repoRoot, entry);
    if (!existsSync(abs)) continue;
    if (existsSync(join(abs, "package.json"))) {
      manifests.push(abs);
      continue;
    }
    for (const child of readdirSync(abs, { withFileTypes: true })) {
      if (!child.isDirectory()) continue;
      const dir = join(abs, child.name);
      if (existsSync(join(dir, "package.json"))) manifests.push(dir);
    }
  }
  for (const dir of manifests.sort()) {
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if (typeof manifest.name !== "string") continue;
    found.set(manifest.name, {
      name: manifest.name,
      dir,
      prodDeps: new Set(Object.keys(manifest.dependencies ?? {})),
      devDeps: new Set(Object.keys(manifest.devDependencies ?? {})),
    });
  }
  return found;
}

/**
 * The bare package name a specifier resolves to: `@karst/x/sub` -> `@karst/x`.
 *
 * @param {string} specifier
 * @returns {string | null}
 */
export function packageOfSpecifier(specifier) {
  if (specifier.startsWith(".") || specifier.startsWith("/")) return null;
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/**
 * The workspace package whose directory contains `path`, or `null` when none does.
 *
 * @param {string} path absolute
 * @param {Map<string, {name: string, dir: string}>} packages
 * @returns {string | null}
 */
export function packageOfPath(path, packages) {
  let owner = null;
  let ownerDirLength = -1;
  for (const pkg of packages.values()) {
    const rel = relative(pkg.dir, path);
    if (rel.startsWith("..") || isAbsolute(rel)) continue;
    if (pkg.dir.length > ownerDirLength) {
      owner = pkg.name;
      ownerDirLength = pkg.dir.length;
    }
  }
  return owner;
}

/**
 * The workspace packages a source file value-imports. Type-only edges are excluded: they carry
 * no runtime dependency and no build-order constraint, so they cannot form a cycle that matters.
 * With `packages`, a relative specifier resolves from `fileName` to the package owning its
 * target; without it, relative specifiers create no edge.
 *
 * @param {string} sourceText
 * @param {string} fileName
 * @param {Map<string, {name: string, dir: string}>} [packages]
 * @returns {Set<string>}
 */
export function valueImportedPackages(sourceText, fileName = "f.ts", packages) {
  const sourceFile = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ false,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  /** @type {Set<string>} */
  const out = new Set();
  const add = (specifier) => {
    const pkg =
      specifier.startsWith(".") && packages
        ? packageOfPath(resolve(dirname(fileName), specifier), packages)
        : packageOfSpecifier(specifier);
    if (pkg) out.add(pkg);
  };

  /** An import/export clause is a value edge unless every binding it introduces is type-only. */
  const isTypeOnlyClause = (clause) => {
    if (!clause) return false; // `import "x"` — a side-effect import is a value edge.
    if (clause.isTypeOnly) return true; // `import type { A } from "x"`
    const named = ts.isImportClause(clause) ? clause.namedBindings : clause;
    if (clause.name) return false; // a default binding is a value
    if (!named || !ts.isNamedImports(named)) return false;
    if (named.elements.length === 0) return false;
    return named.elements.every((element) => element.isTypeOnly);
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!isTypeOnlyClause(node.importClause)) add(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const typeOnly =
        node.isTypeOnly ||
        (node.exportClause &&
          ts.isNamedExports(node.exportClause) &&
          node.exportClause.elements.length > 0 &&
          node.exportClause.elements.every((element) => element.isTypeOnly));
      if (!typeOnly) add(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      add(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return out;
}

/**
 * Whether `file` lies in an authoring-only subtree (repo-relative `directory` plus `extension`).
 *
 * @param {string} file absolute
 * @param {string} repoRoot
 * @param {readonly {directory: string, extension: string}[]} subtrees
 */
function isAuthoringOnly(file, repoRoot, subtrees) {
  const path = relative(repoRoot, file).split(sep).join("/");
  return subtrees.some(
    ({ directory, extension }) => path.startsWith(`${directory}/`) && path.endsWith(extension),
  );
}

/** Every source file under a directory, recursively. */
function sourceFilesUnder(dir) {
  /** @type {string[]} */
  const out = [];
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return out;
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      const abs = join(current, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (SOURCE_EXTENSIONS.has(entry.name.slice(entry.name.lastIndexOf(".")))) out.push(abs);
    }
  };
  walk(dir);
  return out.sort();
}

/**
 * The production graph: declared `dependencies` UNION value-imports from `src/` (bare and
 * relative), restricted to workspace packages, with self-edges dropped. Files in
 * `authoringOnly` subtrees contribute no edge.
 *
 * @param {Map<string, {name: string, dir: string, prodDeps: Set<string>, devDeps: Set<string>}>} packages
 * @param {string} [repoRoot]
 * @param {readonly {directory: string, extension: string}[]} [authoringOnly]
 * @returns {{graph: Map<string, Set<string>>, sites: Map<string, string[]>}}
 */
export function buildProdGraph(
  packages,
  repoRoot = DEFAULT_REPO_ROOT,
  authoringOnly = AUTHORING_ONLY_SOURCE_SUBTREES,
) {
  /** @type {Map<string, Set<string>>} */
  const graph = new Map();
  /** @type {Map<string, string[]>} */
  const sites = new Map();
  for (const name of packages.keys()) graph.set(name, new Set());

  for (const pkg of packages.values()) {
    const edges = graph.get(pkg.name);
    for (const dep of pkg.prodDeps) {
      if (dep !== pkg.name && packages.has(dep)) edges.add(dep);
    }
    for (const file of sourceFilesUnder(join(pkg.dir, "src"))) {
      if (isAuthoringOnly(file, repoRoot, authoringOnly)) continue;
      const imported = valueImportedPackages(readFileSync(file, "utf8"), file, packages);
      for (const dep of imported) {
        if (dep === pkg.name || !packages.has(dep)) continue;
        edges.add(dep);
        const key = `${pkg.name} -> ${dep}`;
        if (!sites.has(key)) sites.set(key, []);
        sites.get(key).push(relative(repoRoot, file));
      }
    }
  }
  return { graph, sites };
}

/**
 * Strongly connected components of size > 1, plus any self-loop. Tarjan, iterative-safe depth
 * for a graph this small. Output is sorted so a failure message is stable across runs.
 *
 * @param {Map<string, Set<string>>} graph
 * @returns {string[][]}
 */
export function findCycles(graph) {
  let counter = 0;
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  /** @type {string[]} */
  const stack = [];
  /** @type {string[][]} */
  const components = [];

  const strongConnect = (v) => {
    index.set(v, counter);
    low.set(v, counter);
    counter += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!graph.has(w)) continue;
      if (!index.has(w)) {
        strongConnect(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), index.get(w)));
      }
    }
    if (low.get(v) === index.get(v)) {
      /** @type {string[]} */
      const component = [];
      for (;;) {
        const w = stack.pop();
        onStack.delete(w);
        component.push(w);
        if (w === v) break;
      }
      components.push(component);
    }
  };

  for (const v of [...graph.keys()].sort()) if (!index.has(v)) strongConnect(v);

  return components
    .filter((c) => c.length > 1 || (graph.get(c[0])?.has(c[0]) ?? false))
    .map((c) => c.sort())
    .sort((a, b) => a[0].localeCompare(b[0]));
}

/**
 * Workspace deps declared in both `dependencies` and `devDependencies`.
 *
 * @param {Map<string, {name: string, prodDeps: Set<string>, devDeps: Set<string>}>} packages
 * @returns {{pkg: string, dep: string}[]}
 */
export function duplicateDeclarations(packages) {
  /** @type {{pkg: string, dep: string}[]} */
  const out = [];
  for (const pkg of packages.values()) {
    for (const dep of [...pkg.prodDeps].sort()) {
      if (pkg.devDeps.has(dep) && packages.has(dep)) out.push({ pkg: pkg.name, dep });
    }
  }
  return out.sort((a, b) => a.pkg.localeCompare(b.pkg) || a.dep.localeCompare(b.dep));
}

function main() {
  const repoRoot = DEFAULT_REPO_ROOT;
  const packages = workspacePackages(repoRoot);
  const { graph, sites } = buildProdGraph(packages, repoRoot);
  const cycles = findCycles(graph);
  const duplicates = duplicateDeclarations(packages);

  const failures = [];

  for (const cycle of cycles) {
    const lines = [`prod dependency cycle: ${cycle.join(" <-> ")}`];
    for (const from of cycle) {
      for (const to of [...(graph.get(from) ?? [])].sort()) {
        if (!cycle.includes(to)) continue;
        const where = sites.get(`${from} -> ${to}`) ?? [];
        const shown = where.slice(0, 4);
        lines.push(
          `    ${from} -> ${to}` +
            (where.length === 0
              ? "  (declared in dependencies, no value import in src/)"
              : `  (${where.length} value-importing file${where.length === 1 ? "" : "s"}: ${shown.join(", ")}${where.length > shown.length ? ", …" : ""})`),
        );
      }
    }
    failures.push(lines.join("\n"));
  }

  for (const { pkg, dep } of duplicates) {
    failures.push(
      `${pkg} declares ${dep} in BOTH dependencies and devDependencies — a prod edge that hides ` +
        `from a devDep-blind reading. Keep the prod declaration, drop the devDependencies entry.`,
    );
  }

  if (failures.length > 0) {
    console.error(`lint-package-cycles: ${failures.length} failure(s)\n`);
    for (const failure of failures) console.error(`  ${failure}\n`);
    console.error(
      "The production package graph must be acyclic. Extract the shared vocabulary\n" +
        "into a leaf both sides depend on; do not add a dependency to close the loop.\n",
    );
    process.exit(1);
  }

  console.log(
    `lint-package-cycles: ok — ${packages.size} workspace packages, prod graph acyclic, ` +
      `no duplicated dependency declarations`,
  );
}

if (resolve(process.argv[1] ?? "") === resolve(fileURLToPath(import.meta.url))) main();
