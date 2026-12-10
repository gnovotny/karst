/**
 * capability-gated-serving case 10: import boundary.
 * At most one `src/` module may value-import or re-export `GUIDANCE` from
 * `guidance.gen` or the diagnostic rows from `registry/diagnostics`, and it must
 * be the same module. Tests are out of scope. The scanner uses the TS AST. This is
 * syntactic, not resolution: specifier percent-encoding and package
 * imports maps can still load the corpus while this suite is green.
 * Do not close that with `decodeURIComponent`. Over-count fails closed.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "@typescript/typescript6";
import { beforeAll, describe, expect, test } from "vitest";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The corpus modules this rule protects, by module-specifier stem. */
const CORPUS_MODULES = Object.freeze(["guidance.gen", "registry/diagnostics"] as const);

/** The bindings that ARE the raw corpus. `GUIDANCE_VERSION` is deliberately not
 *  one of them: it is the served bundle's own account of its version and is
 *  already a public export of `@karst/authoring-surface`. */
const RAW_CORPUS_BINDINGS = Object.freeze([
  "GUIDANCE",
  "INSTRUCTION_SET_GUIDANCE",
  "REGISTRY",
  "REGISTRY_CONTRACT",
  "DIAGNOSTICS",
] as const);

/**
 * The `src/` trees in scope.
 *
 * Population: every `packages/<name>/src` directory that exists, plus the Node
 * worker fork's nested source tree. The fork moved inside browser-runtime;
 * its shipped modules retain the same scanner coverage. Workspace roots are
 * derived from disk, so new packages are scanned automatically.
 */
function sourceTrees(): readonly string[] {
  const trees: string[] = [];
  for (const entry of readdirSync(join(REPO_ROOT, "packages"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const src = join(REPO_ROOT, "packages", entry.name, "src");
    if (existsDirectory(src)) trees.push(src);
  }
  trees.push(join(REPO_ROOT, "packages/browser-runtime/src/node"));
  return trees;
}

function existsDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Every module extension a `src/` tree can ship, not just the two it happens to
 * contain. `.ts`/`.tsx` only was the walker's rule until a later hardening round, and a `.js` file
 * dropped into `packages/authoring-surface/src` loaded the corpus with the whole suite green —
 * a gap in the POPULATION, which no amount of care in the classifier can reach.
 * Measured 2026-08-02: 810 `.ts` files and nothing else, so widening costs
 * nothing today and closes the plant.
 */
const MODULE_FILE = /\.(?:m|c)?[jt]sx?$/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (MODULE_FILE.test(entry.name)) out.push(path);
  }
  return out;
}

/** A corpus module never counts as reaching itself. */
function isCorpusModule(path: string): boolean {
  return CORPUS_MODULES.some((stem) => path.endsWith(`${stem}.ts`));
}

interface CorpusReach {
  /** Repo-relative path of the reaching module. */
  readonly file: string;
  /** The raw-corpus bindings it reaches. A star form reaches all of them. */
  readonly bindings: readonly string[];
  /** References the classifier could not account for — always a violation. */
  readonly unclassified: readonly string[];
}

/**
 * HOW THIS RULE GOT ITS SHAPE — four rounds, three distinct classes.
 *
 * It used to read text: a regex for import/export statements, a hand-rolled
 * parser for the named clause, a decoder for string escapes, and a fold for
 * `\`-continued lines. Each round is kept because the CLASSES are what a reader
 * needs, not the individual bugs:
 *
 *   · **text vs tokens** (rounds 1–3) — escapes, `LineTerminatorSequence`
 *     continuations, and a `//` comment ending in `\` that a line-fold heuristic
 *     took for a continuation. Closed by PARSING: the parser hands back cooked
 *     text, so no spelling and no comment arrangement can hide a reference.
 *   · **a narrow AST read vs a broad one** (round 4) — the parse was kept and the
 *     QUESTION was narrowed, to "is this specifier exactly `…gen(.js)?` and is
 *     this callee spelled `require`?". Five forms walked through. Closed by the
 *     mention arm below, which asks the broad question again.
 *   · **syntax vs resolution** (round 5) — a specifier the RESOLVER decodes or
 *     remaps. Does NOT close here; see the file header and HRD-295.
 *
 * The measured cost of parsing, since it is the thing a reader will question:
 * 810 files, 12 MB, **1.8 s** for the whole scan, **0** with parse diagnostics,
 * and no new dependency — TypeScript is already a devDependency of this package.
 */

/**
 * THE COMPLETENESS RULE, AND WHY IT IS CLOSED HERE WHERE IT WAS NOT BEFORE.
 *
 * The text era's sweep was open-ended for one reason: it ran over RAW TEXT, where
 * a spelling could hide a mention from it. The parse removes exactly that — the
 * parser hands back COOKED literal text, already past escapes, continuations and
 * comments. So the rule the old sweep was reaching for becomes decidable:
 *
 *   **population** — every literal the parser found. Finite, enumerable from the
 *   AST, and there is no sixth spelling of "a string literal".
 *   **predicate** — its cooked text names a corpus module stem. No spelling can
 *   evade it, because the parser did the decoding.
 *
 * WAVE 3 KEPT THE PARSE AND DROPPED THE COMPLETENESS, and that was a regression I
 * introduced: it asked the AST a narrow question (*"is this declaration's
 * specifier exactly `…guidance.gen(.js)?`, and is this call's callee spelled
 * `require`?"*) where the old sweep had asked a broad one. Five forms loaded the
 * corpus with case 10 green — `"./guidance.gen.ts"` (which the OLD sweep caught, as
 * a substring), `createRequire(import.meta.url)("./guidance.gen")`,
 * `mod.require("./guidance.gen")`, `eval('import("./guidance.gen")')`, and any of them
 * in a `.js` file the walker never visited.
 *
 * The rule below needs no per-form case for any of those. It never looks at a
 * callee, so `createRequire`, `module.require`, `eval`, `new Function` and
 * whatever comes next are all the same thing: a corpus-naming literal that is not
 * a static import specifier. It matches the stem rather than a full specifier, so
 * extensions are irrelevant.
 *
 * THE ARMS:
 *
 *   · an `import` / `export` / `import x = require(…)` declaration whose STATIC
 *     specifier names the corpus → its bindings, by the clause. `import type`, a
 *     type-only element, and a clause holding no corpus name reach nothing —
 *     which is what keeps `export { GUIDANCE_VERSION }` off the reader list.
 *   · `default`, a default import, `import * as`, `export *`, `export * as`, a
 *     side-effect `import "…"`, `import x = require(…)` → REACH, whole corpus.
 *   · ANY OTHER corpus-naming literal, anywhere in the module → UNCLASSIFIED,
 *     which fails. Dynamic `import()`, `require()`, `createRequire(…)(…)`,
 *     `eval`, `new Function`, and a bare `const s = "guidance.gen"` all land here.
 *   · a file that does not PARSE → UNCLASSIFIED.
 *
 * IT OVER-COUNTS, DELIBERATELY, and the doctrine is unchanged: an over-count
 * fails loudly on a module that is not really a reader and gets corrected; an
 * under-count silently certifies a chokepoint with a hole in it. A plain string
 * naming the corpus is loud again, as it was in the text era. Measured across
 * every `src/` tree: **0** corpus-naming literals that are not import specifiers,
 * so the rule costs nothing today.
 *
 * THE BOUNDS — plural since round 5, and stated in full because claiming one
 * narrower than the truth is twice now part of what went wrong.
 *
 *   1. **RESOLUTION** — a specifier whose cooked text is not what Node loads
 *      (`%2E`, a package `imports`/`exports` remap, a condition, an extension
 *      search, a symlink). The file header has the executed cases; HRD-295 has
 *      the row and the two skips.
 *   2. **COMPOSITION** — a module load whose specifier text appears as no single
 *      literal in the module. `import("./guidance" + ".gen")`, a template with
 * a substitution, a specifier held in a variable, a path from disk, bytes built
 * with `String.fromCharCode`. The pieces are literals; none of them names the
 * corpus, and joining them is a run-time fact. Note what this does NOT exclude:
 * `eval('import("./guidance.gen")')` is seen, because the corpus is named in a
 * literal there. Two things keep the bound honest rather than decorative — the
 * transitive case is covered by the RULE rather than the scanner (a laundering
 * re-exporter is itself a second reader, and "exactly one" refuses it), and the
 * population of module-load sites with non-static specifiers is pinned by a test
 * below, so each new site requires a review of what it can load.
 */

/** A corpus module stem, matched anywhere in a cooked literal. Extension-agnostic
 *  on purpose: `./guidance.gen`, `./guidance.gen.js` and `./guidance.gen.ts` are one
 *  module, and the earlier full-specifier match is what let the third one through. */
const NAMES_CORPUS = /guidance\.gen|registry\/diagnostics/;

/** Repository-relative removal-census data names source files, not module
 * specifiers. The exact full-path shape keeps the exception narrower than any
 * loadable relative or package specifier and lets the generated removal audit
 * remain reverse-complete. */
const REMOVAL_CENSUS_SOURCE_PATH =
  /^packages\/authoring-surface\/src\/(?:guidance\.gen|registry\/diagnostics)\.ts$/;

/** Both halves of the corpus — what a star, a default, or a whole-module binding
 *  reaches, because none of them can be narrowed by inspection. */
const WHOLE_CORPUS: readonly string[] = RAW_CORPUS_BINDINGS;

/** The literal node kinds that carry cooked text. `NoSubstitutionTemplateLiteral`
 *  is a string with different quotes and is treated as one; the head/middle/tail
 *  of a substituting template are literal chunks and count for the MENTION arm,
 *  though a substituting template is never a static specifier. */
function cookedText(node: ts.Node): string | undefined {
  switch (node.kind) {
    case ts.SyntaxKind.StringLiteral:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
    case ts.SyntaxKind.TemplateHead:
    case ts.SyntaxKind.TemplateMiddle:
    case ts.SyntaxKind.TemplateTail:
      return (node as ts.LiteralLikeNode).text;
    default:
      return undefined;
  }
}

/** A specifier this scanner can resolve without running the code. */
function staticSpecifier(node: ts.Node | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (
    node.kind !== ts.SyntaxKind.StringLiteral &&
    node.kind !== ts.SyntaxKind.NoSubstitutionTemplateLiteral
  ) {
    return undefined;
  }
  return (node as ts.LiteralLikeNode).text;
}

function isCorpusSpecifier(node: ts.Node | undefined): boolean {
  const text = staticSpecifier(node);
  return text !== undefined && NAMES_CORPUS.test(text);
}

/** The corpus names an `{ … }` clause binds. `default` reaches the whole corpus:
 *  a module's default export is not knowable without loading it. */
function clauseBindings(
  elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[],
): readonly string[] {
  const found: string[] = [];
  for (const element of elements) {
    if (element.isTypeOnly) continue;
    const name = (element.propertyName ?? element.name).text;
    if (name === "default") return WHOLE_CORPUS;
    if ((RAW_CORPUS_BINDINGS as readonly string[]).includes(name)) found.push(name);
  }
  return found;
}

function importReach(node: ts.ImportDeclaration): readonly string[] {
  const clause = node.importClause;
  if (clause === undefined) return WHOLE_CORPUS; // `import "./guidance.gen";`
  if (clause.isTypeOnly) return [];
  if (clause.name !== undefined) return WHOLE_CORPUS; // a default binding
  const bindings = clause.namedBindings;
  if (bindings === undefined) return [];
  if (ts.isNamespaceImport(bindings)) return WHOLE_CORPUS;
  return clauseBindings(bindings.elements);
}

function exportReach(node: ts.ExportDeclaration): readonly string[] {
  if (node.isTypeOnly) return [];
  const clause = node.exportClause;
  if (clause === undefined) return WHOLE_CORPUS; // `export * from "./guidance.gen";`
  if (ts.isNamespaceExport(clause)) return WHOLE_CORPUS;
  return clauseBindings(clause.elements);
}

/**
 * `parseDiagnostics` rides on every `SourceFile` at run time but is internal to
 * the compiler's published types, so it is narrowed here rather than reached for
 * with `any`. An internal that quietly disappears would turn the "does not parse"
 * arm off without a word — which is the failure mode this whole file exists to
 * refuse — so {@link syntaxErrorCount} is fixtured in the self-check below, in
 * both directions.
 */
interface ParsedSourceFile extends ts.SourceFile {
  readonly parseDiagnostics?: readonly unknown[];
}

function syntaxErrorCount(sourceFile: ts.SourceFile): number {
  const diagnostics = (sourceFile as ParsedSourceFile).parseDiagnostics;
  return Array.isArray(diagnostics) ? diagnostics.length : -1;
}

/**
 * Parse one source and report how it reaches the raw corpus.
 *
 * Exported for the fixture table below, which is a table of BEHAVIOUR — what this
 * classifier decides about each spelling — rather than, as it was in the text
 * era, the control surface for a regex.
 */
export function classifySource(source: string, label: string): CorpusReach | undefined {
  return classifyModule(parseModule(source, label), label);
}

/**
 * Parse one module. Split out from {@link classifySource} so the tree scan can
 * parse each file ONCE and feed both consumers of the result — see {@link scan}.
 *
 * `setParentNodes: false`, and it is not a micro-optimization: parent pointers
 * are allocated for every node in every file and cost **half the scan** —
 * measured over the 810 files, 4225 ms → 2192 ms quiet and 13640 ms → 8497 ms
 * under load. Nothing here needs them, because every position call passes the
 * `sourceFile` explicitly (`node.getStart(sourceFile)`, `node.getText(sourceFile)`)
 * and `forEachChild` walks downward. Verified identical output both ways rather
 * than assumed.
 */
function parseModule(source: string, label: string): ts.SourceFile {
  const jsx = /\.[jt]sx$/.test(label);
  return ts.createSourceFile(
    jsx ? "module.tsx" : "module.ts",
    source,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ false,
    jsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function classifyModule(sourceFile: ts.SourceFile, label: string): CorpusReach | undefined {
  const bindings = new Set<string>();
  const unclassified: string[] = [];
  /** Specifier nodes the declaration arm has already accounted for, so the
   *  mention arm does not report them a second time. Identity, not text: two
   *  imports of the same module are two nodes. */
  const accounted = new Set<ts.Node>();

  const where = (node: ts.Node): string => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    const first = (node.getText(sourceFile).split("\n")[0] ?? "").trim();
    return `${label}:${line + 1}  ${first}`;
  };

  // A file the parser could not read is not a file this scanner has cleared.
  // Conservative by the same doctrine as every other arm, and free: measured
  // 2026-08-02, all 810 files in every `src/` tree parse with zero diagnostics.
  const errors = syntaxErrorCount(sourceFile);
  if (errors !== 0) {
    unclassified.push(
      errors < 0
        ? `${label}:1  the compiler no longer reports parse diagnostics — this arm is off`
        : `${label}:1  does not parse (${errors} syntax error(s))`,
    );
  }

  // PASS 1 — the static declarations, which are the only forms whose bindings can
  // be read. Every specifier they consume is accounted for, whether or not it
  // yielded a binding, so the version-only re-export does not resurface below.
  const declarations = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && isCorpusSpecifier(node.moduleSpecifier)) {
      accounted.add(node.moduleSpecifier);
      for (const binding of importReach(node)) bindings.add(binding);
    } else if (ts.isExportDeclaration(node) && isCorpusSpecifier(node.moduleSpecifier)) {
      accounted.add(node.moduleSpecifier as ts.Node);
      for (const binding of exportReach(node)) bindings.add(binding);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      isCorpusSpecifier(node.moduleReference.expression)
    ) {
      // `import corpus = require("./guidance.gen")` binds the whole module.
      accounted.add(node.moduleReference.expression);
      for (const binding of WHOLE_CORPUS) bindings.add(binding);
    }
    ts.forEachChild(node, declarations);
  };
  declarations(sourceFile);

  // PASS 2 — the completeness arm. CALLEE-AGNOSTIC and position-agnostic: any
  // remaining literal whose cooked text names the corpus is a reference this
  // scanner cannot account for. That is what makes `createRequire(…)(…)`,
  // `module.require(…)`, `eval("…")` and `new Function("…")` need no cases of
  // their own — none of them is recognised, and none of them has to be.
  const mentions = (node: ts.Node): void => {
    const text = cookedText(node);
    if (
      text !== undefined &&
      NAMES_CORPUS.test(text) &&
      !REMOVAL_CENSUS_SOURCE_PATH.test(text) &&
      !accounted.has(node)
    ) {
      unclassified.push(where(node));
    }
    ts.forEachChild(node, mentions);
  };
  mentions(sourceFile);

  if (bindings.size === 0 && unclassified.length === 0) return undefined;
  return { file: label, bindings: [...bindings].sort(), unclassified };
}

/** Whether a module carries a module-load site whose specifier this scanner
 *  cannot resolve without running the code — the population THE BOUNDS pins. */
function hasNonStaticSpecifier(sourceFile: ts.SourceFile): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    const specifier =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? node.moduleSpecifier
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
          ? node.arguments[0]
          : undefined;
    // `staticSpecifier` and not `isStringLiteral`: a no-substitution template IS
    // a static string, and calling it "unresolvable" would be the right red for
    // the wrong reason.
    if (specifier !== undefined && staticSpecifier(specifier) === undefined) found = true;
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

interface Scan {
  /** Every `src/` module that reaches the raw corpus, sorted by path. */
  readonly reaches: readonly CorpusReach[];
  /** Repo-relative paths carrying a non-static module specifier, sorted. */
  readonly nonStatic: readonly string[];
}

/**
 * ONE SCAN FOR THE WHOLE FILE, IN A HOOK, WITH ITS OWN BUDGET.
 *
 * THE DEFECT. This file used to red under CPU load, and the red was `10a` —
 * *"the raw corpus has N readers"*. It is not a count assertion failing: vitest's
 * DEFAULT `testTimeout` is **5 s**, and the two scanning tests did ~2 s of real
 * filesystem-and-parse work on a quiet box. Under induced load (16 busy loops on
 * 8 cores) they took **18.6 s** and **22.2 s** and both died with
 * `Test timed out in 5000ms`, deterministically, on the first loaded run after 17
 * green unloaded ones.
 *
 * WHY THAT IS WORSE THAN A SLOW TEST. CI runs suites in parallel shards, which is
 * a loaded box by construction. And the red it produces reads exactly like a real
 * second reader of the corpus, so it sends someone hunting for a defect that does
 * not exist — the most expensive kind of false red. The root `vitest.config.ts`
 * already names this failure mode: `catalog`'s 20 s `testTimeout` *"names
 * full-parallel CPU contention outright"*, and every such raise *"converts a
 * scheduling defect into a permanently weaker assertion"*. So the budget below is
 * the smaller half of this fix; the structure is the larger one.
 *
 * THREE CHANGES, IN ORDER OF WHAT THEY BOUGHT.
 *
 *   1. **One scan instead of two.** The file paid for TWO independent full
 *      walk-and-parse passes — `10a` triggered the reach scan, and THE BOUNDS
 *      re-walked and re-parsed all 810 files for its own census. They are one
 *      pass now: each file is read once, parsed once, and both answers come off
 *      that parse. A third consumer added later costs nothing.
 *   2. **No parent pointers** (see {@link parseModule}) — half the remaining
 *      cost, and nothing here needs them.
 *   3. **The pass runs in a `beforeAll`**, so no TEST owns the cost and none
 *      needs its own budget. Every assertion is now a microsecond read of a
 *      precomputed value (measured: 0–9 ms each, where `10a` was 18.6 s).
 *
 * Measured after all three, on this box: **~4.6 s** for the hook at rest and
 * **~30 s** under the same induced load that reproduced the red — three
 * consecutive loaded runs, all green.
 *
 * THE NUMBER IS AGAINST CONTENTION, NOT AGAINST A QUIET BOX. 120 s is ~4× the
 * worst loaded run measured here and ~26× the at-rest hook, against house
 * precedents of 20 s (`catalog`) and 30 s (`effects`). It is deliberately not
 * tuned to make today's red go green — CI shard contention is not this box's
 * contention. A large budget cannot mask a hang here, only a slow machine: the
 * work is bounded (810 files, no I/O that can block) and it has no retry, no
 * network and no lock.
 *
 * AND THE FAILURE MODE IS NOW HONEST. `beforeAll`'s own default is 10 s, so the
 * explicit argument is load-bearing — verified by setting it to 1 ms, which reds
 * with `Hook timed out in 1ms` and reports all 16 tests as SKIPPED. That is the
 * property worth having: if the scan ever does outrun its budget, the file says
 * *the scan did not finish*, not *the boundary is violated*.
 */
const SCAN_TIMEOUT_MS = 120_000;

let scan: Scan | undefined;

beforeAll(() => {
  const found: CorpusReach[] = [];
  const nonStatic: string[] = [];
  for (const tree of sourceTrees()) {
    for (const path of walk(tree)) {
      const label = relative(REPO_ROOT, path);
      // The label carries the real extension: `parseModule` picks its `ScriptKind`
      // from it, so a `.tsx` module parses as TSX rather than failing on its markup.
      const sourceFile = parseModule(readFileSync(path, "utf8"), label);
      if (hasNonStaticSpecifier(sourceFile)) nonStatic.push(label);
      // A generated corpus module never counts as reaching itself — but it is
      // still parsed above, because THE BOUNDS censuses every module.
      if (isCorpusModule(path)) continue;
      const reach = classifyModule(sourceFile, label);
      if (reach) found.push(reach);
    }
  }
  scan = {
    reaches: found.sort((a, b) => a.file.localeCompare(b.file)),
    nonStatic: [...new Set(nonStatic)].sort(),
  };
}, SCAN_TIMEOUT_MS);

/** The completed scan. Throws rather than re-scanning: a silent second scan is
 *  how this file got a 5 s budget spent twice in the first place. */
function scanned(): Scan {
  if (scan === undefined) throw new Error("the import-boundary scan hook did not run");
  return scan;
}

function reaches(): readonly CorpusReach[] {
  return scanned().reaches;
}

/**
 * The scanner's own conformance table: every spelling that reaches the corpus and
 * every spelling that does not, including each of the SEVEN forms that evaded a
 * shipped version of this rule.
 *
 * IT MEANS SOMETHING DIFFERENT NOW. In the text era these rows were the control
 * surface FOR the classifier — the only thing standing between a regex and the
 * next spelling. Against a real parse they are a table of BEHAVIOUR: what this
 * file decides about each form, kept so that a redesign (this one, or the next)
 * has to preserve every verdict it does not deliberately change. Exactly one
 * verdict changed in the move to a parse, and it is commented where it sits.
 *
 * Population: 47 rows — 40 that reach (5 import forms incl. the namespace star,
 * 4 export forms incl. both stars and `default as`, 2 default-bearing imports,
 * 3 escape hatches, 5 ESCAPED specifiers, all 5 `LineTerminatorSequence`
 * continuations, 3 hidden behind a comment ending in a backslash, 2 sources that
 * do not parse, and the 11 later-round forms — three extensions, two templates,
 * `createRequire`, `module.require`, `eval`, `new Function`, a bare literal and a
 * template head) and 7 that do not (type-only, the version-only re-export, an
 * import attribute, a clause containing a comment, a comment mention, an
 * unrelated module, and the exact repository-relative removal-census path).
 */
const SCANNER_FIXTURES: readonly {
  readonly name: string;
  readonly source: string;
  readonly reaches: boolean;
  readonly bindings?: readonly string[];
}[] = Object.freeze([
  {
    name: "named import of the corpus",
    source: 'import { GUIDANCE } from "./guidance.gen";',
    reaches: true,
    bindings: ["GUIDANCE"],
  },
  {
    name: "named import, corpus + version",
    source: 'import { GUIDANCE, GUIDANCE_VERSION } from "./guidance.gen";',
    reaches: true,
    bindings: ["GUIDANCE"],
  },
  {
    name: "named import, aliased",
    source: 'import { REGISTRY as R } from "./registry/diagnostics";',
    reaches: true,
    bindings: ["REGISTRY"],
  },
  {
    name: "named import of the contract corpus",
    source: 'import { REGISTRY_CONTRACT } from "./registry/diagnostics";',
    reaches: true,
    bindings: ["REGISTRY_CONTRACT"],
  },
  {
    name: "named import, single quotes",
    source: "import { GUIDANCE } from './guidance.gen';",
    reaches: true,
    bindings: ["GUIDANCE"],
  },
  {
    name: "NAMESPACE import (evaded until fix round 1)",
    source: 'import * as guidance from "./guidance.gen";',
    reaches: true,
    bindings: [
      "DIAGNOSTICS",
      "GUIDANCE",
      "INSTRUCTION_SET_GUIDANCE",
      "REGISTRY",
      "REGISTRY_CONTRACT",
    ],
  },
  {
    name: "named re-export of the corpus",
    source: 'export { REGISTRY } from "./registry/diagnostics";',
    reaches: true,
    bindings: ["REGISTRY"],
  },
  {
    name: "EXPORT STAR (evaded until fix round 1)",
    source: 'export * from "./guidance.gen";',
    reaches: true,
    bindings: [
      "DIAGNOSTICS",
      "GUIDANCE",
      "INSTRUCTION_SET_GUIDANCE",
      "REGISTRY",
      "REGISTRY_CONTRACT",
    ],
  },
  {
    name: "EXPORT STAR AS (evaded until fix round 1)",
    source: 'export * as guidance from "./guidance.gen";',
    reaches: true,
    bindings: [
      "DIAGNOSTICS",
      "GUIDANCE",
      "INSTRUCTION_SET_GUIDANCE",
      "REGISTRY",
      "REGISTRY_CONTRACT",
    ],
  },
  {
    name: "default import",
    source: 'import corpus from "./guidance.gen";',
    reaches: true,
    bindings: [
      "DIAGNOSTICS",
      "GUIDANCE",
      "INSTRUCTION_SET_GUIDANCE",
      "REGISTRY",
      "REGISTRY_CONTRACT",
    ],
  },
  {
    name: "DEFAULT + NAMED (evaded until fix round 2)",
    source: 'import corpus, { GUIDANCE_VERSION } from "./guidance.gen";',
    reaches: true,
    bindings: [
      "DIAGNOSTICS",
      "GUIDANCE",
      "INSTRUCTION_SET_GUIDANCE",
      "REGISTRY",
      "REGISTRY_CONTRACT",
    ],
  },
  {
    name: "EXPORT DEFAULT AS (evaded until fix round 2)",
    source: 'export { default as guidance } from "./guidance.gen";',
    reaches: true,
    bindings: [
      "DIAGNOSTICS",
      "GUIDANCE",
      "INSTRUCTION_SET_GUIDANCE",
      "REGISTRY",
      "REGISTRY_CONTRACT",
    ],
  },
  // CHANGED BY THE PARSE REDESIGN, and it is the only row whose verdict moved.
  // The text scanner could not parse a clause containing a comment, so it
  // forfeited the exemption and called this a whole-corpus reach. A parser reads
  // the clause exactly: it binds `GUIDANCE_VERSION` and nothing else, so it is not
  // a reach — which is what the RULE always said and what the old row could not
  // express. The conservative default it stood for now lives where a parser
  // genuinely cannot decide: a source that does not parse at all, below.
  {
    name: "a comment inside a clause is just a comment",
    source: 'import { GUIDANCE_VERSION /* keep */ } from "./guidance.gen";',
    reaches: false,
  },
  {
    name: "a source that DOES NOT PARSE is not cleared",
    source: 'import { ...rest } from "./guidance.gen";',
    reaches: true,
  },
  {
    name: "…and an unparseable source naming nothing is still not cleared",
    source: "const x = ;",
    reaches: true,
  },
  {
    name: "an import attribute does not change what a clause binds",
    source: 'import { GUIDANCE_VERSION } from "./guidance.gen" with { type: "json" };',
    reaches: false,
  },
  { name: "dynamic import", source: 'const m = await import("./guidance.gen");', reaches: true },
  { name: "require", source: 'const m = require("./registry/diagnostics");', reaches: true },
  { name: "side-effect import", source: 'import "./guidance.gen";', reaches: true },
  {
    name: "type-only import",
    source: 'import type { GuidanceTopic } from "./guidance.gen";',
    reaches: false,
  },
  {
    name: "version-only re-export (the public export, allowed)",
    source: 'export { GUIDANCE_VERSION } from "./guidance.gen";',
    reaches: false,
  },
  {
    name: "prose mention in a comment",
    source: "// the corpus lives in ./guidance.gen and is private",
    reaches: false,
  },
  {
    name: "repository-relative removal-census source path",
    source: 'const path = "packages/authoring-surface/src/guidance.gen.ts";',
    reaches: false,
  },
  { name: "an unrelated module", source: 'import { x } from "./other";', reaches: false },
  // ESCAPED SPECIFIERS (evaded until fix round 1). Each of these is a
  // statement a JS engine resolves to the corpus; before escape normalization the
  // file read as having no reference at all and returned before any statement was
  // classified.
  {
    name: "ESCAPED dot (\\u002e)",
    source: 'import { GUIDANCE } from "./guidance\\u002egen";',
    reaches: true,
    bindings: ["GUIDANCE"],
  },
  {
    name: "ESCAPED letter (\\u0064)",
    source: 'import { REGISTRY } from "./registry/\\u0064iagnostics";',
    reaches: true,
    bindings: ["REGISTRY"],
  },
  {
    name: "ESCAPED hex dot (\\x2e)",
    source: 'import { GUIDANCE } from "./guidance\\x2egen";',
    reaches: true,
    bindings: ["GUIDANCE"],
  },
  {
    name: "IDENTITY escape (\\.)",
    source: 'import { GUIDANCE } from "./guidance\\.gen";',
    reaches: true,
    bindings: ["GUIDANCE"],
  },
  {
    name: "ESCAPED dynamic import",
    source: 'const m = await import("./guidance\\u002egen");',
    reaches: true,
  },
  // LINE CONTINUATIONS — all five `LineTerminatorSequence` productions (ECMA-262
  // §12.3). Three of them evaded until fix round 2: `\r\n` was consumed one unit
  // at a time and `<LS>`/`<PS>` were not in the set at all, so Node loaded the
  // corpus while this scanner reported the file invisible.
  {
    name: "CONTINUATION <LF>",
    source: 'import { GUIDANCE } from "./guidance\\\n.gen";',
    reaches: true,
    bindings: ["GUIDANCE"],
  },
  {
    name: "CONTINUATION <CR><LF> (evaded until fix round 2)",
    source: 'import { GUIDANCE } from "./guidance\\\r\n.gen";',
    reaches: true,
    bindings: ["GUIDANCE"],
  },
  {
    name: "CONTINUATION <CR>",
    source: 'import { GUIDANCE } from "./guidance\\\r.gen";',
    reaches: true,
    bindings: ["GUIDANCE"],
  },
  {
    name: "CONTINUATION <LS> U+2028 (evaded until fix round 2)",
    source: 'import { GUIDANCE } from "./guidance\\\u2028.gen";',
    reaches: true,
    bindings: ["GUIDANCE"],
  },
  {
    name: "CONTINUATION <PS> U+2029 (evaded until fix round 2)",
    source: 'import { GUIDANCE } from "./guidance\\\u2029.gen";',
    reaches: true,
    bindings: ["GUIDANCE"],
  },
  // BEHIND A COMMENT ENDING IN A BACKSLASH (evaded until the parse redesign). A
  // `//` comment ending in `\` is NOT a JS line continuation, but the text
  // scanner's line-fold thought it was: it joined the comment to the statement
  // below and then dropped the whole unit as a comment. Node loaded all three.
  {
    name: "COMMENT-BACKSLASH then dynamic import",
    source: '// a note \\\nconst m = await import("./guidance.gen");',
    reaches: true,
  },
  {
    name: "COMMENT-BACKSLASH then require",
    source: '// a note \\\nconst m = require("./registry/diagnostics");',
    reaches: true,
  },
  {
    name: "COMMENT-BACKSLASH then side-effect import",
    source: '// a note \\\nimport "./guidance.gen";',
    reaches: true,
    bindings: [
      "DIAGNOSTICS",
      "GUIDANCE",
      "INSTRUCTION_SET_GUIDANCE",
      "REGISTRY",
      "REGISTRY_CONTRACT",
    ],
  },
  // LATER ROUND — the forms the earlier narrow reading let through. None of them needed a
  // case of its own; they are all "a literal that names the corpus and is not a
  // static import specifier", which is one arm.
  {
    name: "EXTENSION .ts (an earlier regression; the TEXT sweep caught it)",
    source: 'import { GUIDANCE } from "./guidance.gen.ts";',
    reaches: true,
    bindings: ["GUIDANCE"],
  },
  {
    name: "EXTENSION .js",
    source: 'import { REGISTRY } from "./registry/diagnostics.js";',
    reaches: true,
    bindings: ["REGISTRY"],
  },
  {
    name: "EXTENSION .mjs",
    source: 'import { GUIDANCE } from "./guidance.gen.mjs";',
    reaches: true,
    bindings: ["GUIDANCE"],
  },
  {
    name: "NO-SUBSTITUTION TEMPLATE as a specifier",
    source: "import { GUIDANCE } from `./guidance.gen`;",
    reaches: true,
    bindings: ["GUIDANCE"],
  },
  {
    name: "no-substitution template in a dynamic import",
    source: "const m = await import(`./guidance.gen`);",
    reaches: true,
  },
  {
    name: "createRequire — the callee is not spelled `require`",
    source: 'const m = createRequire(import.meta.url)("./guidance.gen");',
    reaches: true,
  },
  {
    name: "module.require — a property access, not an identifier",
    source: 'const m = mod.require("./registry/diagnostics");',
    reaches: true,
  },
  {
    name: "eval of an import",
    source: "const m = await (0, eval)('import(\"./guidance.gen\")');",
    reaches: true,
  },
  {
    name: "new Function of an import",
    source: "const f = new Function('return import(\"./registry/diagnostics\")');",
    reaches: true,
  },
  {
    name: "a bare literal naming the corpus (the deliberate over-count)",
    source: 'const stem = "guidance.gen";',
    reaches: true,
  },
  {
    name: "a template HEAD naming the corpus",
    source: "const m = await import(`./guidance.gen${suffix}`);",
    reaches: true,
  },
] as const);

// UN-SKIP WHEN: `GUIDANCE`/`REGISTRY` are private behind one projection.
describe("[capgate case 10] the raw corpus has exactly one reader in src/", () => {
  test("10a EXACTLY one src/ module reaches the raw corpus", () => {
    // Exactly one, not "at most one": zero readers means the projection does not
    // exist, which is as false a state as two. The title used to say "exactly"
    // while the body asserted `<= 1` — a mismatch that would have read as
    // satisfied on an empty tree.
    const readers = reaches()
      .filter((r) => r.bindings.length > 0)
      .map((r) => `${r.file} [${r.bindings.join(", ")}]`);
    expect(
      readers,
      `the raw corpus has ${readers.length} readers; D7' wants exactly one ` + `projection module`,
    ).toHaveLength(1);
  });

  test("10b that one module reaches BOTH halves of the corpus", () => {
    // Two modules holding one binding each satisfies "one reader per binding"
    // while leaving two independent paths to the corpus. The projection is one
    // object, so it is one module, and it reads both.
    const readers = reaches().filter((r) => r.bindings.length > 0);
    const owners = [...new Set(readers.map((r) => r.file))].sort();
    expect(owners, `reached from ${owners.length} different modules`).toHaveLength(1);
    const reached = [...new Set(readers.flatMap((r) => r.bindings))].sort();
    // The guidance half is every instruction set's guidance, the default's `GUIDANCE` among them.
    expect(
      reached,
      "the single projection does not read both INSTRUCTION_SET_GUIDANCE and REGISTRY",
    ).toEqual(["INSTRUCTION_SET_GUIDANCE", "REGISTRY"]);
  });

  test("10c no reference escapes classification", () => {
    // A dynamic `import("./guidance.gen")` reaches the corpus exactly as a static
    // one does, and would otherwise satisfy every assertion above.
    const escapes = reaches().flatMap((r) => r.unclassified);
    expect(escapes, "unclassifiable reference to the generated corpus").toEqual([]);
  });

  test("10d the public surface re-exports the version and nothing else", () => {
    const index = readFileSync(join(REPO_ROOT, "packages/authoring-surface/src/index.ts"), "utf8");
    expect(index).toContain("GUIDANCE_VERSION");
    for (const binding of RAW_CORPUS_BINDINGS) {
      expect(
        new RegExp(
          `export\\s*\\{[^}]*\\b${binding}\\b[^}]*\\}\\s*from\\s*"\\./(?:guidance\\.gen|registry/diagnostics)"`,
        ).test(index),
        `@karst/authoring-surface re-exports ${binding}`,
      ).toBe(false);
    }
  });

  // =========================================================================
  // The debt this check carries — HRD-295, syntax versus resolution.
  // =========================================================================
  // Both of the following LOAD THE REAL CORPUS while 10a–10d stay green, and
  // both were executed by the driver before being written here. They are not a
  // spelling (the parser cooks each specifier faithfully) and not the composition
  // bound (nothing is assembled) — they are the gap between what a specifier SAYS
  // and what Node RESOLVES it to.
  //
  // UN-SKIP WHEN: a RESOLUTION-BASED check exists — one that resolves each `src/`
  // module's specifiers the way Node does (URL decoding, `package.json`
  // `imports`/`exports` and conditions, extension search, symlinks), or that reads
  // the emitted module graph, and asserts exactly one module resolves to the
  // corpus. Deliberately NOT a task number: no task owns this yet, and naming one
  // would imply a plan that does not exist.
  //
  // WHAT WAS REFUSED, so nobody re-derives it as an easy win: adding
  // `decodeURIComponent` before the stem match closes 10e alone. It reads exactly
  // as closed as escape-decoding did — which is the reasoning that produced this
  // round — and it leaves 10f and whatever the resolver does next. The rung is not
  // the fix; the mechanism is.

  test.skip("10e (HRD-295) a percent-encoded specifier resolves to the corpus and is not seen", () => {
    // EXECUTED: `import { GUIDANCE } from "./guidance%2Egen.ts"` planted in
    // `packages/authoring-surface/src/` loaded all 12 topics under Node with this file at 14/14.
    // The parser is not fooled — cooked text really is `./guidance%2Egen.ts` — so
    // there is nothing for a syntactic rule to catch. Node's resolver decodes it.
    expect(
      classifySource('import { GUIDANCE } from "./guidance%2Egen.ts";', "probe.ts"),
      "a percent-encoded corpus specifier was not reported",
    ).toBeDefined();
  });

  test.skip("10f (HRD-295) a package `imports` remap resolves to the corpus and is not seen", () => {
    // EXECUTED: adding `"imports": { "#c": "./src/guidance.gen.ts" }` to
    // `packages/authoring-surface/package.json` and importing `#c` loaded all 12 topics under
    // Node with this file at 14/14. This one is sharper than 10e — there is no
    // corpus stem ANYWHERE in `src/` to find, so no rule over `src/` literals can
    // ever see it. The fact lives in the manifest.
    const manifest = JSON.parse(
      readFileSync(join(REPO_ROOT, "packages/authoring-surface/package.json"), "utf8"),
    ) as { readonly imports?: Readonly<Record<string, string>> };
    // The precondition, and the reason the gap is latent rather than live: the
    // package publishes no subpath map today. An un-skipper who adds one must
    // make the check below true in the same commit.
    expect(
      manifest.imports ?? {},
      "packages/authoring-surface gained an `imports` map — every target must now be resolved before this rule can claim anything",
    ).toEqual({});
    expect(
      classifySource('import { GUIDANCE } from "#c";', "packages/authoring-surface/src/probe.ts"),
      "a subpath import a package map points at the corpus was not reported",
    ).toBeDefined();
  });
});

describe("[capgate] import-boundary scanner self-check", () => {
  test("every spelling in the fixture table classifies as the table says", () => {
    // THE REGRESSION FENCE. Seven evasions have shipped in this rule across its
    // text era, and the table carries every one. Against a parse the fence points
    // a different way: it is what a future rewrite of this file has to keep true,
    // form by form, rather than what stands between a regex and the next
    // spelling.
    const wrong: string[] = [];
    for (const fixture of SCANNER_FIXTURES) {
      const reach = classifySource(fixture.source, fixture.name);
      const reached = reach !== undefined;
      if (reached !== fixture.reaches) {
        wrong.push(
          `${fixture.name}: expected reaches=${fixture.reaches}, got ${reached} ` +
            `(bindings=[${reach?.bindings.join(",") ?? ""}] ` +
            `unclassified=${reach?.unclassified.length ?? 0})`,
        );
        continue;
      }
      if (fixture.bindings && reach) {
        if (reach.bindings.join(",") !== [...fixture.bindings].sort().join(",")) {
          wrong.push(
            `${fixture.name}: expected bindings [${[...fixture.bindings].sort().join(",")}], ` +
              `got [${reach.bindings.join(",")}]`,
          );
        }
      }
    }
    expect(wrong, "the scanner misclassifies a spelling").toEqual([]);
  });

  test("every form that hides a corpus binding is a reach, whole-corpus", () => {
    // Named separately from the table because these are the two shipped
    // blockers. Round 1: the three star forms recorded no bindings AND no
    // unclassified hits, so the reader count never saw them. Round 2: a default
    // combined with names, and `export { default as … }`, where a PARTIAL parse
    // found only the names it understood and shrugged at the rest.
    for (const source of [
      'import * as guidance from "./guidance.gen";',
      'export * from "./guidance.gen";',
      'export * as guidance from "./guidance.gen";',
      'import corpus, { GUIDANCE_VERSION } from "./guidance.gen";',
      'export { default as guidance } from "./guidance.gen";',
    ]) {
      const reach = classifySource(source, source);
      expect(reach, `form recorded no reach: ${source}`).toBeDefined();
      expect(reach?.bindings, source).toEqual([
        "DIAGNOSTICS",
        "GUIDANCE",
        "INSTRUCTION_SET_GUIDANCE",
        "REGISTRY",
        "REGISTRY_CONTRACT",
      ]);
    }
  });

  test("there is no hand-rolled exemption left to be wrong", () => {
    // WHAT THIS REPLACED. In the text era the exemption — "a named clause holding
    // no corpus name is not a reach" — had its own parser, and round 2 of that era
    // found the parser wrong: a clause it could not read was silently treated as
    // reaching nothing. The fix was to make the exemption conditional on a
    // COMPLETE parse of the clause, which is a sentence that only needs saying
    // when you are writing the parser yourself.
    //
    // A real parse removes the category. A clause binds what it binds, and the
    // three sources that used to exercise the hand-rolled parser now split by
    // whether they are VALID rather than by whether a regex could cope.
    for (const [source, binds] of [
      ['import { GUIDANCE_VERSION /* keep */ } from "./guidance.gen";', false],
      [
        'import {\n  GUIDANCE_VERSION as v,\n  // and whatever else\n} from "./guidance.gen";',
        false,
      ],
      ['import { GUIDANCE /* and this one IS the corpus */ } from "./guidance.gen";', true],
    ] as const) {
      const reach = classifySource(source, source);
      expect(Boolean(reach), `a comment in a clause changed what it binds: ${source}`).toBe(binds);
    }

    // …and what genuinely cannot be read is still not cleared. This is where the
    // conservative default went: not "the clause looked odd", but "this is not valid
    // source".
    for (const source of ['import { ...rest } from "./guidance.gen";', "const x = ;"]) {
      const reach = classifySource(source, source);
      expect(reach, `an unparseable source was cleared: ${source}`).toBeDefined();
      expect(reach?.unclassified.length, source).toBeGreaterThan(0);
    }
  });

  test("the parse-diagnostics arm is really wired to the compiler", () => {
    // `parseDiagnostics` is internal to the compiler's published types. An
    // internal that disappears would turn the arm above off in silence, which is
    // the exact failure class this file exists to refuse — so its presence is
    // fixtured in both directions rather than assumed.
    const parse = (source: string): ts.SourceFile =>
      ts.createSourceFile("m.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    expect(syntaxErrorCount(parse('import { GUIDANCE } from "./guidance.gen";'))).toBe(0);
    expect(syntaxErrorCount(parse('import { ...rest } from "./guidance.gen";'))).toBeGreaterThan(0);
    // -1 is the sentinel for "the compiler stopped reporting these at all", and it
    // is a violation rather than a pass; nothing may return it today.
    expect(syntaxErrorCount(parse("const x = 1;"))).toBe(0);
  });

  test("an ESCAPED specifier is the same statement as an unescaped one", () => {
    // THE FIFTH EVASION, kept as a BEHAVIOUR test after the parse redesign. It
    // was a shipped blocker — the file it hid in read as having no corpus
    // reference at all, so no assertion in case 10 could see it — and the fix at
    // the time was a decoder for the string-literal grammar.
    //
    // The decoder is gone. `StringLiteral.text` is the COOKED value, decoded by
    // the language's own lexer, so escapes are handled by the thing that defines
    // them. What survives is the property, and the property is what was ever
    // worth pinning: the same import, encoded and not, classifies identically.
    const plain = classifySource('import { GUIDANCE } from "./guidance.gen";', "plain");
    for (const encoded of [
      'import { GUIDANCE } from "./guidance\\u002egen";',
      'import { GUIDANCE } from "./guidance\\x2egen";',
      'import { GUIDANCE } from "./guidance\\.gen";',
      'import { GUIDANCE } from "./\\u0067uidance.gen";',
    ]) {
      const reach = classifySource(encoded, encoded);
      expect(reach, `an escaped specifier read as no reference at all: ${encoded}`).toBeDefined();
      expect(reach?.bindings, encoded).toEqual(plain?.bindings);
      expect(reach?.unclassified, encoded).toEqual([]);
    }

    // …and the escape hatches stay unclassified when they are encoded. In the
    // text era this needed a per-line sweep over decoded text; a parse sees the
    // call and reads its argument, so it needs nothing.
    const dynamic = classifySource('const m = await import("./guidance\u002egen");', "dyn");
    expect(dynamic?.unclassified.length, "an escaped dynamic import escaped classification").toBe(
      1,
    );

    // Non-vacuity in the other direction: nothing may INVENT a reference. A
    // backslash-heavy line that names nothing still classifies as nothing.
    expect(classifySource('const re = /a\\.b/; import { x } from "./other";', "n")).toBeUndefined();
    // An ESCAPED backslash is a literal backslash, not the start of an escape:
    // `"./guidance\\u002egen"` is a path with a backslash in it, not the corpus —
    // and the lexer knows that without being told.
    expect(
      classifySource('import { GUIDANCE } from "./guidance\\\\u002egen";', "esc"),
      "a literal backslash was decoded as if it started an escape",
    ).toBeUndefined();
  });

  test("EVERY LineTerminatorSequence continues a string, not just the easy three", () => {
    // FIX ROUND 2, kept as a BEHAVIOUR test. The hand-written decoder handled
    // `<LF>` and `<CR>` and consumed `<CR><LF>` one unit at a time, leaving a
    // stray newline inside the specifier; `<LS>` and `<PS>` were not in the set at
    // all. A reviewer planted all three in `src/` and Node LOADED each one while
    // case 10 stayed green.
    //
    // The population is ECMA-262 §12.3's, and it is now the LANGUAGE'S problem
    // rather than this file's — which is the whole argument for parsing. The list
    // stays because inheriting a property is not the same as having checked that
    // you inherited it.
    const LINE_TERMINATOR_SEQUENCES = ["\n", "\r\n", "\r", "\u2028", "\u2029"];
    const plain = classifySource('import { GUIDANCE } from "./guidance.gen";', "plain");
    for (const sequence of LINE_TERMINATOR_SEQUENCES) {
      const source = `import { GUIDANCE } from "./guidance\\${sequence}.gen";`;
      const reach = classifySource(source, JSON.stringify(sequence));
      expect(
        reach,
        `a string continued by ${JSON.stringify(sequence)} read as no reference at all`,
      ).toBeDefined();
      expect(reach?.bindings, JSON.stringify(sequence)).toEqual(plain?.bindings);
    }

    // The escape hatches too. In the text era this needed a fold over "logical"
    // lines — the heuristic that turned out to be the thing worth deleting, since
    // a `//` comment ending in `\` is not a continuation and the fold could not
    // tell. A parse has no notion of a logical line to get wrong.
    for (const sequence of LINE_TERMINATOR_SEQUENCES) {
      const source = `const m = await import("./guidance\\${sequence}.gen");`;
      const reach = classifySource(source, JSON.stringify(sequence));
      expect(
        reach?.unclassified.length,
        `a continued dynamic import escaped classification: ${JSON.stringify(sequence)}`,
      ).toBe(1);
    }

    // THE DEFECT THAT ENDED THE TEXT ERA, pinned in the place that would have
    // caught it. A `//` comment ending in `\` is not a JS line continuation; the
    // fold thought it was, joined the comment to the statement below, and then
    // dropped the whole unit because it started with `//`. All three escape
    // hatches went invisible while Node loaded them.
    for (const source of [
      '// a note ending in a backslash \\\nconst m = await import("./guidance.gen");',
      '// a note ending in a backslash \\\nconst m = require("./registry/diagnostics");',
      '// a note ending in a backslash \\\nimport "./guidance.gen";',
    ]) {
      expect(
        classifySource(source, source),
        `a corpus reference hid behind a comment ending in a backslash: ${source}`,
      ).toBeDefined();
    }

    // Non-vacuity in the other direction: an ordinary escaped backslash at the end
    // of a line is not a continuation and invents nothing.
    expect(
      classifySource('const path = "a\\\\";\nconst other = "b";', "even"),
      "an escaped backslash was read as a line continuation",
    ).toBeUndefined();
  });

  test("THE BOUND: a corpus name that appears in no single literal is not seen", () => {
    // RESTATED in a later round, because the earlier wording — "a specifier that is not a
    // string literal" — was too narrow, and claiming a bound narrower than the
    // truth is part of what went wrong. The rule now reads every literal in the
    // module, so the bound is not about specifier POSITION at all: it is that the
    // corpus name must appear in some one literal. Assembled from pieces, it does
    // not.
    //
    // Note what is NOT excluded, and used to be: `eval('import("./guidance.gen")')`
    // is seen, because the corpus is named in a literal there. So is
    // `createRequire(…)("./guidance.gen")`. The bound is composition, not indirection.
    for (const source of [
      "const m = await import(specifier);",
      'const m = await import("./guidance" + ".gen");',
      "const m = require(name);",
      "const m = await import(`./${stem}.gen`);",
      "const m = await import(String.fromCharCode(46, 47) + stem);",
    ]) {
      expect(
        classifySource(source, source),
        `the bound moved — this used to be unresolvable: ${source}`,
      ).toBeUndefined();
    }

    // A composed specifier that DOES name the corpus in one of its pieces is seen,
    // which is the line between "composition" and "indirection":
    expect(
      classifySource('const m = await import("./guidance.gen" + suffix);', "piece"),
      "a literal naming the corpus was missed because it sat in a concatenation",
    ).toBeDefined();

    // …and the bound is not free-floating: the author-shell module authority
    // imports one admitted served URL, and the shell asset loader imports a
    // content-addressed module URL the shell's own HTML names. Both run in the
    // browser, where the Node-side corpus is not loadable. The two harness
    // measurement tests import a Pi budget extension they just wrote to a temporary
    // file. The browser runtime loads image-owned modules by path: sqlite-wasm in
    // browser-sqlite and PGlite in the PGlite worker. The nested Node worker loads the Epoxy
    // provider's fixed full.js from its embedder-selected base (the pinned image in Karst).
    // Kit's standalone migration imports a fresh temporary schema module emitted from the
    // canonical projection; its only imports are the fixed shared Drizzle module URLs.
    // The project service loads
    // the fixed installed Pi bundle in the browser, and in the Pi Worker the pinned Pi package's
    // HTTP dispatcher module (addressed beside the package's resolved index, `pi-library.ts`) and
    // Karst's Pi extension by their fixed URLs. A `worker` boundary mode authoring Worker loads
    // its export port from `exporterModule`, which only the CLI sets: its own release-export
    // module, fixed beside the CLI module's URL (`command-common.ts`), itself a scanned src/
    // module. A test runtime authority's `libraryPartitionStore` names a library partition
    // store module that only test fixtures set (project-service's library-partition-test-store);
    // a release authority names none. These paths do not name the corpus. Project creation warms Node's compile cache by importing each release
    // dist module behind a data: module that throws first. That links and compiles the chunk
    // holding the corpus, but nothing evaluates, so no corpus value is read; the CommonJS packages
    // outside karst that every start loads are then evaluated. The predecessor
    // Session-host loader is deleted with the standalone bin. If another site appears,
    // this assertion is where the decision to widen or to bound again gets made —
    // flagging every non-static specifier as a corpus reach would reject these reviewed paths.
    // Read off the one tree scan rather than re-walking: this census used to be a
    // second full walk-and-parse of all 810 files, which is half of why this file
    // outran vitest's 5 s default budget under load.
    expect(
      scanned().nonStatic,
      "the population of non-static module specifiers moved; re-read THE BOUND above",
    ).toEqual([
      "packages/browser-runtime/src/node/host/network.ts",
      "packages/browser-runtime/src/pglite-worker.js",
      "packages/browser-runtime/src/sqlite-worker.ts",
      "packages/browser-shell/src/module-broker.ts",
      "packages/browser-shell/src/project-shell-module-loader.ts",
      "packages/db/src/shape/standalone-migration.ts",
      "packages/os/src/browser-sqlite.ts",
      "packages/project-service/src/browser-pi-library.ts",
      "packages/project-service/src/library-partition-store.ts",
      "packages/project-service/src/native-project-service.ts",
      "packages/project-service/src/pi-library.ts",
      "packages/project-service/src/pi-worker.ts",
      "packages/project-service/src/release-compile-cache.ts",
    ]);
  });

  test("the scanner actually resolves BINDINGS on the real tree, not just file hits", () => {
    // A scanner that finds files but no bindings satisfies every assertion in
    // case 10 while checking nothing.
    const bindings = new Set(reaches().flatMap((r) => r.bindings));
    expect([...bindings].sort(), "the scanner resolved no corpus binding at all").not.toEqual([]);
    for (const binding of bindings) expect(RAW_CORPUS_BINDINGS).toContain(binding);
  });

  test("the scanner covers every workspace src/ tree", () => {
    const trees = sourceTrees();
    expect(trees.length).toBeGreaterThan(10);
    expect(trees.some((t) => t.endsWith(join("packages", "authoring-surface", "src")))).toBe(true);
    expect(trees).toContain(join(REPO_ROOT, "packages/browser-runtime/src/node"));
  });

  test("the scanner does not count the generated modules as readers", () => {
    expect(reaches().some((r) => isCorpusModule(join(REPO_ROOT, r.file)))).toBe(false);
  });
});
