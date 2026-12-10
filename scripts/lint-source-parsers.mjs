#!/usr/bin/env node
/**
 * scripts/lint-source-parsers.mjs — no new TypeScript reader of project source text.
 *
 * Analysis of an admitted revision reads its NF and the spans normalization issued, and never
 * re-derives from the text a fact NF holds (`docs/specs/nf-ir.md#decisions`): a second reader of one text is a second authority for what admitted source means.
 *
 * Every production file under `packages/*\/src` (tests and `.d.ts` excluded) is parsed when its text
 * names a guarded token. A violation is an import, re-export, `import("…")`, import type or
 * `require("…")` of `@typescript/typescript6` (type-only included), or a reference to
 * `createSourceFile`, `createScanner` or `preProcessFile` by name or string element access. Strings
 * and comments do not count. Not seen: `createRequire(...)(...)` and computed `import()` specifiers.
 *
 * A file in `ALLOWLIST` passes. Each entry is `keep §2(n): reason`, naming the one of the six
 * exclusions of §2 it falls under. The allowlist is per file, so a new reader inside a listed file
 * passes. An entry whose file is gone or has no reader left fails, so a file that stops reading
 * leaves the list.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "@typescript/typescript6";

const DEFAULT_REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TS_PACKAGE = "@typescript/typescript6";
const GUARDED = new Set(["createSourceFile", "createScanner", "preProcessFile"]);
const MENTION = /@typescript\/typescript6|createSourceFile|createScanner|preProcessFile/;

const NORMALIZER = "keep §2(1): normalization, the one parser of admitted source";

/**
 * `<package>/<path under src>` -> `group §section: reason`; §2(n) is exclusion n of §2.
 * @type {Readonly<Record<string, string>>}
 */
export const ALLOWLIST = Object.freeze({
  "nf-transform/normalize.ts": NORMALIZER,
  "nf-transform/type-lowering.ts": NORMALIZER,
  "nf-transform/source-comments.ts": NORMALIZER,
  "nf-transform/comment-ranges.ts": NORMALIZER,
  "nf-transform/source-scan.ts": NORMALIZER,
  "nf-transform/source-ast-depth.ts": NORMALIZER,
  "nf-transform/project-rewrites.ts": NORMALIZER,
  "nf-transform/instance-markers.ts": NORMALIZER,
  "nf-transform/class-attribute-alias.ts": NORMALIZER,
  "nf-transform/nf-operations/source.ts": "keep §2(2): an NF operation's new operand text",
  "nf-transform/nf-operations/extract.ts": "keep §2(2): an agent-supplied props type",
  "project-service/partial-component-projector.ts": "keep §2(2): streamed partial text",
  "project-service/template-expression-check.ts": "keep §2(2,3): fill expression, checker snippet",
  "project-service/router-link-rewrite.ts": "keep §2(2): a source write's text before admission",
  "authoring/source-type-lookup.ts": "keep §2(3): language-service type lookup",
  "ts-checker/verdict.ts": "keep §2(3): type checker verdict",
  "ts-checker/witness-renderer.ts": "keep §2(3): type checker witness rendering",
  "ts-checker/intrinsic-type-repair.ts": "keep §2(3): type checker repair",
  "ts-checker/promise-read-hint.ts":
    "keep §2(3): type checker hint on intrinsic-type-repair's parse",
  "ts-checker/relation-hint.ts": "keep §2(3): type checker hint on intrinsic-type-repair's parse",
  "ts-checker/strada-lsp-server.ts": "keep §2(3): type checker server (type-only)",
  "authoring/project-preparation-foundation.ts": "keep §2(3): checker script snapshot (type-only)",
  "authoring/publish.ts":
    "keep §2(4), ruling 4: ESM server emission, KST_IMPORT_EXPORT_FORM_UNSUPPORTED, KST_SOURCE_TEXT_EXECUTION",
  "authoring/source-declarations.ts": "keep §2(4): ESM server emission splits declarations",
  "authoring/browser-invocation-context.ts": "keep §2(4): rewrites emitted JavaScript",
  "project-service/url-vendoring.ts": "keep §2(5): fetched URL modules",
  "db/shape/standalone-migration.ts": "keep §2(5): generated drizzle schema code",
  "project-service/session-authorities.ts": "keep §2(5): the parser version string",
  "nf-transform/nf-operations/parity.ts": "keep §2(6): the NF parity oracle",
  "nf-transform/testing/typecheck.ts": "keep §2(6): test typecheck helper",
});

const keyOf = (file) => file.replace(/^packages\/([^/]+)\/src\//, "$1/");

const isTsSpecifier = (node) =>
  node !== undefined &&
  ts.isStringLiteralLike(node) &&
  (node.text === TS_PACKAGE || node.text.startsWith(`${TS_PACKAGE}/`));

/** @returns {{ line: number, what: string }[]} the TypeScript readers in one source file */
export function scanSource(source, file) {
  const kind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const out = [];
  const add = (node, what) =>
    out.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, what });
  const visit = (node) => {
    const imported =
      ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        isTsSpecifier(node.moduleSpecifier)) ||
      (ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference) &&
        isTsSpecifier(node.moduleReference.expression)) ||
      (ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        isTsSpecifier(node.argument.literal)) ||
      (ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
        isTsSpecifier(node.arguments[0]));
    if (imported) add(node, `imports ${TS_PACKAGE}`);
    else if (ts.isIdentifier(node) && GUARDED.has(node.text)) add(node, `names ${node.text}`);
    else if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      GUARDED.has(node.argumentExpression.text)
    )
      add(node, `names ${node.argumentExpression.text}`);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Production source files under `packages/*\/src`, repo-relative and sorted. */
function listSources(repo) {
  const files = [];
  const walk = (abs, rel) => {
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      if (e.name === "node_modules") continue;
      if (e.isDirectory()) walk(join(abs, e.name), `${rel}/${e.name}`);
      else if (/\.[cm]?[jt]sx?$/.test(e.name) && !/\.(d\.[cm]?ts|test\.[cm]?[jt]sx?)$/.test(e.name))
        files.push(`${rel}/${e.name}`);
    }
  };
  const pkgs = join(repo, "packages");
  for (const pkg of existsSync(pkgs) ? readdirSync(pkgs) : []) {
    if (existsSync(join(pkgs, pkg, "src"))) walk(join(pkgs, pkg, "src"), `packages/${pkg}/src`);
  }
  return files.sort();
}

/** @returns {{ violations: string[], stale: string[], scanned: number }} */
export function scan(repo = DEFAULT_REPO, allowlist = ALLOWLIST) {
  const used = new Set();
  const violations = [];
  const files = listSources(repo);
  for (const file of files) {
    const source = readFileSync(join(repo, file), "utf8");
    const found = MENTION.test(source) ? scanSource(source, file) : [];
    if (found.length === 0) continue;
    if (keyOf(file) in allowlist) used.add(keyOf(file));
    else violations.push(...found.map((v) => `${file}:${v.line}: ${v.what}`));
  }
  const stale = Object.keys(allowlist).filter((key) => !used.has(key));
  return { violations, stale, scanned: files.length };
}

export function main(repo = DEFAULT_REPO, allowlist = ALLOWLIST) {
  const { violations, stale, scanned } = scan(repo, allowlist);
  if (stale.length > 0) {
    console.error("lint-source-parsers: ALLOWLIST entries whose file is gone or reads no source:");
    for (const s of stale) console.error(`  ${s}`);
  }
  if (violations.length > 0) {
    console.error(
      `lint-source-parsers: ${violations.length} TypeScript source reader(s) outside the allowlist. ` +
        "Analysis of an admitted revision reads its NF and the spans normalization issued " +
        "(docs/specs/nf-ir.md#decisions).",
    );
    for (const v of violations) console.error(`  ${v}`);
  }
  if (stale.length > 0 || violations.length > 0) return 1;
  console.log(
    `lint-source-parsers: ok — ${scanned} production files, ${Object.keys(allowlist).length} allowlisted`,
  );
  return 0;
}

if (resolve(process.argv[1] ?? "") === resolve(fileURLToPath(import.meta.url))) {
  process.exit(main());
}
