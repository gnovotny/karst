#!/usr/bin/env node
/**
 * dead-test-subjects.mjs — list tests whose source subjects have no production caller.
 *
 * `pnpm knip` (production mode) reports source files and exports that no shipped entry reaches.
 * This script joins that report with the test import graph: for every test file it follows static
 * imports through test-tree helpers into `packages/<pkg>/src`, then classifies each imported symbol
 * as live or dead by the knip report.
 *
 *   dead     every imported source symbol is dead — the file tests only code nothing ships
 *   partial  some imported source symbols are dead — the named cases are pruning candidates
 *
 * knip runs with `--include-entry-exports`, so a name that a package barrel or `exports` subpath
 * re-exports but no other workspace imports is reported too; without it, every package entry
 * counts as a caller. The release surface (production entries and `karst/*` project export
 * sources, from the release input census) is exempt: user projects import it.
 *
 * knip also reports exports that only their own file uses (exported for a test), and exports that
 * only tooling uses (scripts, codegen inputs). Neither is dead behavior, so a reported export counts
 * as dead only when its own file never names it again and no other non-test file names it, except
 * a file where knip reports the same name unused (a barrel's unused re-export). A module whose
 * every export is dead counts as a dead file even though a barrel still imports it.
 *
 * A namespace or side-effect import counts as live unless its whole file is dead, so the report
 * errs toward keeping tests. Tests that reach source only by spawning processes or reading
 * files by path are invisible here. Durations come from existing `.vitest-reports` lane reports
 * when present and are as stale as those reports.
 *
 * Output groups the dead symbols by subject: declaration size, how many tests import each and their
 * summed duration. Large dead declarations come first; a short one (≤30 lines) is usually a test's
 * entry into live code and is listed separately.
 * A symbol named like a test hook (`…ForTest`, `…TestApi`, `…Count`, `reset…`, `clear…`, `__…`) is
 * support code kept in a source file, not dead behavior, and is listed separately, as is anything
 * under a package's `src/testing/` tree. `--tests` adds the per-test partial listing.
 *
 * Usage: node scripts/dead-test-subjects.mjs [--json] [--tests] [--knip <knip-report.json>]
 * (`--knip` takes a saved `knip --production --include-entry-exports --reporter json` report).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ts = createRequire(import.meta.url)("@typescript/typescript6");
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".mjs", ".js"];
const TEST_FILE = /\.test\.(?:ts|tsx|mts|mjs)$/u;
const LANE_REPORTS = ["test-all.json", "test-slow.json", "test-browser.json"];

const rel = (path) => relative(REPO, path).replaceAll("\\", "/");
const isSource = (path) => /^packages\/[^/]+\/src\//u.test(path);
const isTestTree = (path) => /^packages\/[^/]+\/(?:test|tests)\//u.test(path);

/**
 * Dead files and dead export names per file, from knip's production JSON report. An unused export
 * that its own file names more than once (declaration plus a use), or that another non-test file
 * names, is left out. `mentions(name)` lists the non-test files that contain the name as a word.
 */
export function deadIndex(
  report,
  read = (path) => readFileSync(join(REPO, path), "utf8"),
  mentions = nonTestMentions(),
  exempt = releaseSurface(),
) {
  const files = new Set();
  const names = new Map();
  const spans = new Map();
  const issues = report.issues.filter((issue) => !exempt(issue.file));
  const reportedIn = new Map();
  const reportedOf = (issue) =>
    [...(issue.exports ?? []), ...(issue.types ?? [])].map((row) => row.name);
  for (const issue of issues) {
    for (const name of reportedOf(issue)) {
      const in_ = reportedIn.get(name) ?? new Set();
      in_.add(issue.file);
      reportedIn.set(name, in_);
    }
  }
  for (const issue of issues) {
    if (issue.files === true || (Array.isArray(issue.files) && issue.files.length > 0))
      files.add(issue.file);
    const reported = reportedOf(issue);
    if (reported.length === 0) continue;
    const text = read(issue.file);
    const dead = reported.filter(
      (name) =>
        usesOutsideDeclaration(text, name, issue.file) === 0 &&
        (mentions(name) ?? []).every((file) => reportedIn.get(name).has(file)),
    );
    if (dead.length === 0) continue;
    names.set(issue.file, new Set(dead));
    const declared = declarationSpans(text, issue.file);
    for (const name of dead) spans.set(`${issue.file}#${name}`, declared.get(name) ?? 0);
    const exported = exportedNames(text, issue.file);
    if (
      isSource(issue.file) &&
      exported !== undefined &&
      exported.length > 0 &&
      exported.every((name) => names.get(issue.file).has(name))
    ) {
      files.add(issue.file);
    }
  }
  return { files, names, spans };
}

/** The release surface: files user projects or the release itself load, so their exports have callers. */
function releaseSurface() {
  const census = JSON.parse(
    readFileSync(join(REPO, "packages/karst/release-input-census.json"), "utf8"),
  );
  const release = new Set([
    ...census.productionEntries.map((entry) => entry.source),
    ...census.projectExports.flatMap((row) => [
      ...row.sources.map((source) => source.path),
      ...(row.server === undefined ? [] : [row.server.path]),
    ]),
  ]);
  return (file) => release.has(file) || file.startsWith("packages/karst/");
}

/** Names a module declares and exports itself; undefined for a module that re-exports another. */
export function exportedNames(text, path) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
  const out = [];
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (
        statement.moduleSpecifier !== undefined ||
        statement.exportClause === undefined ||
        !ts.isNamedExports(statement.exportClause)
      )
        return undefined;
      for (const element of statement.exportClause.elements) out.push(element.name.text);
      continue;
    }
    if (ts.isExportAssignment(statement)) {
      out.push("default");
      continue;
    }
    const modifiers = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : [];
    if (!modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword))
      out.push("default");
    else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) out.push(declaration.name.text);
      }
    } else if (statement.name !== undefined && ts.isIdentifier(statement.name))
      out.push(statement.name.text);
  }
  return out;
}

/** Line span of each top-level declaration, by declared name. */
export function declarationSpans(text, path) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
  const spans = new Map();
  const lines = (node) =>
    source.getLineAndCharacterOfPosition(node.getEnd()).line -
    source.getLineAndCharacterOfPosition(node.getStart(source)).line +
    1;
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) spans.set(declaration.name.text, lines(statement));
      }
    } else if (statement.name !== undefined && ts.isIdentifier(statement.name)) {
      // Overloads repeat the name; keep the widest declaration.
      spans.set(
        statement.name.text,
        Math.max(spans.get(statement.name.text) ?? 0, lines(statement)),
      );
    }
  }
  return spans;
}

/** Word index over shipped and tooling source: `packages/<pkg>/src` and `scripts`. */
function nonTestMentions() {
  const index = new Map();
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (/\.(?:ts|tsx|mts|mjs|js)$/u.test(entry.name) && !TEST_FILE.test(entry.name)) {
        const file = rel(path);
        for (const word of codeWords(readFileSync(path, "utf8"), path).keys()) {
          const files = index.get(word);
          if (files === undefined) index.set(word, [file]);
          else files.push(file);
        }
      }
    }
  };
  for (const pkg of readdirSync(join(REPO, "packages"))) {
    const src = join(REPO, "packages", pkg, "src");
    if (existsSync(src)) visit(src);
  }
  visit(join(REPO, "scripts"));
  return (name) => index.get(name);
}

/**
 * References to `name` in its own module outside the top-level declaration that declares it and
 * outside export specifiers. A self-reference inside the declaration (recursion, a class
 * constructing itself) is not a caller.
 */
export function usesOutsideDeclaration(text, name, path) {
  if ((codeWords(text, path).get(name) ?? 0) <= 1) return 0;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind(path));
  const declaring = source.statements.filter((statement) =>
    declaredNames(statement).includes(name),
  );
  let uses = 0;
  const visit = (node) => {
    if (declaring.includes(node) || ts.isExportSpecifier(node)) return;
    if (ts.isIdentifier(node) && node.text === name) uses += 1;
    else if (
      (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) &&
      node.text === name
    )
      uses += 1;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return uses;
}

function declaredNames(statement) {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap((declaration) =>
      ts.isIdentifier(declaration.name) ? [declaration.name.text] : [],
    );
  }
  return statement.name !== undefined && ts.isIdentifier(statement.name)
    ? [statement.name.text]
    : [];
}

function scriptKind(path) {
  return path.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : /\.(?:mjs|js|cjs)$/u.test(path)
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.TS;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/u;
const wordCache = new Map();
/**
 * Word counts over identifiers and strings that are exactly one identifier (a key lookup or a name
 * list). Comments and prose inside longer strings do not count, so text naming a symbol is not a
 * caller.
 */
export function codeWords(text, path = "m.ts") {
  const cached = wordCache.get(text);
  if (cached !== undefined) return cached;
  const counts = new Map();
  const add = (word) => counts.set(word, (counts.get(word) ?? 0) + 1);
  const visit = (node) => {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) add(node.text);
    else if (
      (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) &&
      IDENTIFIER.test(node.text)
    ) {
      add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, scriptKind(path)));
  wordCache.set(text, counts);
  return counts;
}

/** Import edges of one module: specifier plus imported names, or `*` for namespace/side-effect. */
export function importsOf(text, path) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
  const edges = [];
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      edges.push({ specifier: node.moduleSpecifier.text, names: importedNames(node) });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      edges.push({ specifier: node.arguments[0].text, names: ["*"] });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return edges;
}

function importedNames(node) {
  if (ts.isExportDeclaration(node)) {
    const clause = node.exportClause;
    if (clause === undefined || !ts.isNamedExports(clause)) return ["*"];
    return clause.elements.map((element) => (element.propertyName ?? element.name).text);
  }
  const clause = node.importClause;
  if (clause === undefined) return ["*"];
  const names = [];
  if (clause.name !== undefined) names.push("default");
  const bindings = clause.namedBindings;
  if (bindings !== undefined) {
    if (ts.isNamespaceImport(bindings)) names.push("*");
    else
      for (const element of bindings.elements)
        names.push((element.propertyName ?? element.name).text);
  }
  return names.length === 0 ? ["*"] : names;
}

function resolveFile(base) {
  const stripped = base.replace(/\.(?:js|mjs|ts|tsx|mts)$/u, "");
  for (const candidate of [
    base,
    ...SOURCE_EXTENSIONS.map((ext) => stripped + ext),
    ...SOURCE_EXTENSIONS.map((ext) => join(base, `index${ext}`)),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

const packageExports = new Map();
function resolvePackage(specifier) {
  const match = /^@karst\/([^/]+)(\/.*)?$/u.exec(specifier);
  if (match === null) return undefined;
  const root = join(REPO, "packages", match[1]);
  if (!packageExports.has(root)) {
    const manifest = join(root, "package.json");
    packageExports.set(
      root,
      existsSync(manifest) ? (JSON.parse(readFileSync(manifest, "utf8")).exports ?? {}) : {},
    );
  }
  const exportsMap = packageExports.get(root);
  let target = typeof exportsMap === "string" ? exportsMap : exportsMap[`.${match[2] ?? ""}`];
  if (target !== undefined && typeof target === "object")
    target = target.types ?? target.import ?? target.default;
  return typeof target === "string" ? resolveFile(join(root, target)) : undefined;
}

function resolveSpecifier(specifier, from) {
  if (specifier.startsWith(".")) return resolveFile(resolve(dirname(from), specifier));
  return resolvePackage(specifier);
}

/** Source symbols one test file reaches, following imports through its package test trees. */
export function testSubjects(testPath, read = (path) => readFileSync(path, "utf8")) {
  const subjects = new Map();
  const seen = new Set();
  const pending = [testPath];
  while (pending.length > 0) {
    const current = pending.pop();
    if (seen.has(current)) continue;
    seen.add(current);
    for (const edge of importsOf(read(current), current)) {
      const target = resolveSpecifier(edge.specifier, current);
      if (target === undefined) continue;
      const path = rel(target);
      if (isSource(path)) {
        const names = subjects.get(path) ?? new Set();
        for (const name of edge.names) names.add(name);
        subjects.set(path, names);
      } else if (isTestTree(path)) {
        pending.push(target);
      }
    }
  }
  return subjects;
}

/** dead / partial / live for one test, given its subjects and the dead index. */
export function classify(subjects, index) {
  const dead = [];
  let live = 0;
  for (const [file, names] of subjects) {
    for (const name of names) {
      const isDead =
        index.files.has(file) || (name !== "*" && index.names.get(file)?.has(name) === true);
      if (isDead) dead.push(`${file}#${name}`);
      else live += 1;
    }
  }
  const verdict = dead.length === 0 ? "live" : live === 0 ? "dead" : "partial";
  return { verdict, dead, live };
}

function walkTests(directory, out) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "fixtures")
      continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walkTests(path, out);
    else if (TEST_FILE.test(entry.name)) out.push(path);
  }
  return out;
}

function testFiles() {
  const out = [];
  for (const pkg of readdirSync(join(REPO, "packages"))) {
    for (const tree of ["test", "tests"]) {
      const directory = join(REPO, "packages", pkg, tree);
      if (existsSync(directory)) walkTests(directory, out);
    }
  }
  return out.sort();
}

function laneDurations() {
  const durations = new Map();
  for (const name of LANE_REPORTS) {
    const path = join(REPO, ".vitest-reports", name);
    if (!existsSync(path)) continue;
    for (const result of JSON.parse(readFileSync(path, "utf8")).testResults ?? []) {
      const file = rel(result.name);
      const ms = (result.endTime ?? 0) - (result.startTime ?? 0);
      if (ms > 0) durations.set(file, Math.max(durations.get(file) ?? 0, ms));
    }
  }
  return durations;
}

/** A dead declaration this short is usually a test entry into live code, not dead behavior. */
const THIN_LINES = 30;

/** Names of support code kept in source for tests: resets, counters and `…ForTest` probes. */
const TEST_HOOK = /(?:ForTests?|Test|TestApi|Count)$|^(?:__|reset[A-Z]|clear[A-Z])/u;
/** Shared test kits kept in a package's `src/testing/` tree and exported for other packages' tests. */
const TEST_SUPPORT = /^packages\/[^/]+\/src\/testing\//u;

/** Dead symbols with the tests that import them, longest summed duration first. */
export function deadSubjects(rows, spans = new Map()) {
  const bySubject = new Map();
  for (const row of rows) {
    for (const subject of row.dead) {
      const entry = bySubject.get(subject) ?? { subject, tests: [], durationMs: 0 };
      entry.tests.push(row.file);
      entry.durationMs += row.durationMs ?? 0;
      bySubject.set(subject, entry);
    }
  }
  return [...bySubject.values()]
    .map((entry) => {
      const name = entry.subject.slice(entry.subject.indexOf("#") + 1);
      const lines = spans.get(entry.subject) ?? null;
      const testHook = TEST_HOOK.test(name) || TEST_SUPPORT.test(entry.subject);
      return { ...entry, lines, testHook, thin: lines !== null && lines <= THIN_LINES };
    })
    .sort(
      (a, b) =>
        (b.lines ?? 0) - (a.lines ?? 0) ||
        b.durationMs - a.durationMs ||
        a.subject.localeCompare(b.subject),
    );
}

function readKnip(path) {
  if (path !== undefined) return JSON.parse(readFileSync(path, "utf8"));
  const args = [
    "exec",
    "knip",
    "--production",
    "--include-entry-exports",
    "--no-progress",
    "--reporter",
    "json",
  ];
  const stdout = execFileSync("pnpm", args, {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  }).toString();
  return JSON.parse(stdout);
}

function main(argv) {
  const json = argv.includes("--json");
  const knipIndex = argv.indexOf("--knip");
  let report;
  try {
    report = readKnip(knipIndex === -1 ? undefined : argv[knipIndex + 1]);
  } catch (error) {
    // knip exits 1 whenever it reports issues; its JSON is still on stdout.
    if (typeof error?.stdout !== "string" || error.stdout.length === 0) throw error;
    report = JSON.parse(error.stdout);
  }
  const index = deadIndex(report);
  const durations = laneDurations();
  const rows = [];
  for (const path of testFiles()) {
    const result = classify(testSubjects(path), index);
    if (result.verdict === "live") continue;
    const file = rel(path);
    rows.push({ file, ...result, durationMs: durations.get(file) ?? null });
  }
  const rank = { dead: 0, partial: 1 };
  rows.sort(
    (a, b) =>
      rank[a.verdict] - rank[b.verdict] ||
      (b.durationMs ?? 0) - (a.durationMs ?? 0) ||
      a.file.localeCompare(b.file),
  );
  const subjects = deadSubjects(rows, index.spans);
  if (json) {
    process.stdout.write(`${JSON.stringify({ subjects, tests: rows }, null, 2)}\n`);
    return;
  }
  const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;
  /** @type {[string, (row: (typeof subjects)[number]) => boolean, boolean][]} */
  const groups = [
    ["dead declarations", (row) => !row.testHook && !row.thin, true],
    [
      `thin entries (≤${THIN_LINES} lines; usually tests reaching live code)`,
      (row) => !row.testHook && row.thin,
      false,
    ],
    ["test hooks and kits in source", (row) => row.testHook, false],
  ];
  for (const [title, select, listTests] of groups) {
    const group = subjects.filter(select);
    process.stdout.write(`\n${title} (${group.length})\n`);
    for (const row of group) {
      const size = row.lines === null ? "" : ` ${row.lines} lines,`;
      process.stdout.write(
        `  ${row.subject} ${size} ${row.tests.length} test(s) ${seconds(row.durationMs)}\n`,
      );
      if (listTests)
        for (const test of row.tests.slice(0, 4)) process.stdout.write(`      ${test}\n`);
      if (listTests && row.tests.length > 4)
        process.stdout.write(`      … ${row.tests.length - 4} more\n`);
    }
  }
  for (const verdict of argv.includes("--tests") ? ["dead", "partial"] : ["dead"]) {
    const group = rows.filter((row) => row.verdict === verdict);
    process.stdout.write(`\n${verdict} (${group.length})\n`);
    for (const row of group) {
      const time = row.durationMs === null ? "" : ` ${(row.durationMs / 1000).toFixed(1)}s`;
      const counts = verdict === "partial" ? ` ${row.dead.length} dead / ${row.live} live` : "";
      process.stdout.write(`  ${row.file}${time}${counts}\n`);
      for (const subject of row.dead.slice(0, verdict === "dead" ? 3 : 6))
        process.stdout.write(`      ${subject}\n`);
      const hidden = row.dead.length - (verdict === "dead" ? 3 : 6);
      if (hidden > 0) process.stdout.write(`      … ${hidden} more\n`);
    }
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
