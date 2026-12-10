#!/usr/bin/env node
/**
 * lint-diagnostics.mjs — the registry ↔ emission coverage gate.
 *
 * `packages/authoring-surface/src/registry/diagnostics.ts` owns the diagnostic codes; source emits them.
 * The two must not drift. This lint collects every code name in value position (inside a string or
 * template literal, or the name of an exported constant) from package source, browser supervisor
 * modules and the source watcher, and cross-checks it against the registry. A name in a comment,
 * a type position or Markdown prose is not an emission.
 *
 *   (a) UNREGISTERED EMISSION — a code emitted in source with no registry row. `explain(code)`
 *       could not serve it, so an agent loop would miss.
 *   (d) REPAIR METADATA — an emitter names an unregistered repair id, a repair id its row does
 *       not offer, or a tool param no served authoring tool answers to.
 *   (e) SERVED REACHABILITY — a row with no reachable emitter.
 *   (k) FAULT AXIS — an emit site stamps a fault its row does not admit, or a code constant binds
 *       another name.
 *   (j) REGISTRY KEYS — a key that is not a code name (`KST_` + SCREAMING_SNAKE, at most 48
 *       characters), a served row whose `code` is not its key, or a key written twice in the
 *       registry source (an object literal keeps the last duplicate, so the loaded module cannot
 *       show it; the source text can).
 *   (l) ROW SHAPE — a blob storage code (`STORAGE_DIAGNOSTIC_CODES` and
 *       `KST_BLOB_COLUMN_WRITE_REFUSED`, the codes gated by `requires` today) whose row states no `requires`; a row that routes to a topic without a
 *       repair id; a `user` row marked `retry`; or a `notice` row with a `retry` or a `fix`.
 *   (m) FIX LINE — a `user` row with no `fix`, unless it is a `notice`. The check is presence only,
 *       as Solid's catalog test checks only that each code has a repair sentence; the wording is not
 *       judged.
 *
 * The registry module itself and generated mirrors (`*.gen.ts`) are not emitters, so they are
 * excluded from every emission scrape.
 *
 *   node scripts/lint-diagnostics.mjs     # exit 1 on any drift
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";
import { tsImport } from "tsx/esm/api";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.dirname(scriptDir);
/** The registry module, repository-relative. Not an emission site. */
export const REGISTRY_SOURCE = "packages/authoring-surface/src/registry/diagnostics.ts";
const FINAL_CORE_SURFACE = path.join(
  repoRoot,
  "packages",
  "authoring-surface",
  "src",
  "agent-protocol-core.ts",
);
const FINAL_PATCH_SURFACE = path.join(
  repoRoot,
  "packages",
  "authoring-surface",
  "src",
  "agent-protocol-patch.ts",
);
const SOURCE_TARGET_SURFACE = path.join(
  repoRoot,
  "packages",
  "authoring-surface",
  "src",
  "source-target-tools.ts",
);
/** The blob storage codes, the one group of rows gated by `requires`. */
const STORAGE_DIAGNOSTICS = path.join(
  repoRoot,
  "packages",
  "app-host",
  "src",
  "storage",
  "diagnostics.ts",
);
/** A code name: `KST_` + SCREAMING_SNAKE, at most {@link NAME_MAX_LENGTH} characters. */
export const NAME_FORM = /^KST_[A-Z][A-Z0-9_]*$/;
export const NAME_MAX_LENGTH = 48;
/** Code names inside a literal's text. A name ends the identifier it appears in. */
const NAME_IN_TEXT = /(?<![A-Za-z0-9_])KST_[A-Z0-9_]+(?![A-Za-z0-9_])/g;
/** A source file the census parses. Other files (Markdown) name codes only in prose. */
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/;
// Browser supervisor modules ship from web/; the source-checkout watcher runs from tools/.
export const PRODUCTION_SOURCE_PATHS = [
  "packages/*/src/**",
  "packages/browser-runtime/web/**",
  "packages/browser-runtime/src/node/**",
  "tools/source-watch/**",
];

/** Tracked plus non-ignored untracked files under the given git pathspecs. */
function workingTreeFiles(pathspecs, root = repoRoot) {
  const output = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...pathspecs],
    { cwd: root, encoding: "utf8" },
  );
  return [...new Set(output.split("\0").filter(Boolean))]
    .filter((file) => fs.existsSync(path.join(root, file)))
    .sort();
}

/** A file that restates registry rows rather than emitting codes. */
function isRegistryMirror(file) {
  return file.endsWith(".gen.ts") || file === REGISTRY_SOURCE;
}

/** Every distinct code emitted in value position in the working-tree census, registry mirrors excluded. */
export function grepCodes(pathspecs, root = repoRoot) {
  return scanProductionDiagnostics(pathspecs, root).emitted;
}

/** The registry modules, loaded through tsx so their extensionless imports resolve. */
export async function loadRegistry() {
  const [diagnostics, repairIds, storage] = await Promise.all([
    tsImport(path.join(repoRoot, REGISTRY_SOURCE), import.meta.url),
    tsImport(
      path.join(repoRoot, "packages", "authoring-surface", "src", "registry", "repair-ids.ts"),
      import.meta.url,
    ),
    tsImport(STORAGE_DIAGNOSTICS, import.meta.url),
  ]);
  return {
    diagnostics: diagnostics.DIAGNOSTICS,
    served: diagnostics.REGISTRY,
    repairIds: repairIds.REPAIR_IDS,
    // `@karst/db` raises the one blob code outside the storage lane's set.
    storageCodes: new Set([...storage.STORAGE_DIAGNOSTIC_CODES, "KST_BLOB_COLUMN_WRITE_REFUSED"]),
    source: fs.readFileSync(path.join(repoRoot, REGISTRY_SOURCE), "utf8"),
  };
}

/**
 * (j) Every registry key is a code name, every served row's `code` is its key, and no key is
 * written twice in the registry source. tsx and TypeScript's emit keep the last of two duplicate
 * keys, so a duplicate is visible only in the source text.
 */
export function registryKeyFailures({ diagnostics, served, source }) {
  const failures = [];
  for (const key of Object.keys(diagnostics)) {
    if (!NAME_FORM.test(key) || key.length > NAME_MAX_LENGTH)
      failures.push(
        `(j) registry key "${key}" is not a code name (${NAME_FORM}, at most ${NAME_MAX_LENGTH} characters)`,
      );
  }
  for (const [key, row] of Object.entries(served)) {
    if (row.code !== key) failures.push(`(j) served row "${key}" carries code "${row.code}"`);
  }
  const seen = new Set();
  for (const match of source.matchAll(/^ {2}(\w+): \{/gm)) {
    if (seen.has(match[1])) failures.push(`(j) ${match[1]} is written twice in ${REGISTRY_SOURCE}`);
    seen.add(match[1]);
  }
  if (seen.size === 0) failures.push(`(j) no registry keys read from ${REGISTRY_SOURCE}`);
  return failures;
}

/**
 * The facts the checks read off the registry: the registered codes and each row's admitted
 * repair ids and fault axes.
 *
 * A row admits its `repairId` plus every registered repair id its `repairNotes` names (the
 * alternatives an emitter may send). It admits its `fault` axis, and a second `system` axis
 * exactly when `report-system-fault` is one of its repairs: that is the claim "this code has a
 * system arm", however the meaning spells it.
 */
export function registryFacts({ diagnostics, repairIds }) {
  const minted = new Set(Object.keys(diagnostics));
  const codeRepairIds = new Map();
  const codeFaults = new Map();
  const registeredRepairIds = new Set(repairIds);
  for (const [code, row] of Object.entries(diagnostics)) {
    const offered = new Set(row.repairId === null ? [] : [row.repairId]);
    for (const match of (row.repairNotes ?? "").matchAll(/`([a-z][a-z0-9-]*)`/g)) {
      if (registeredRepairIds.has(match[1])) offered.add(match[1]);
    }
    codeRepairIds.set(code, offered);
    const axes = new Set([row.fault]);
    if (offered.has("report-system-fault")) axes.add("system");
    codeFaults.set(code, axes);
  }
  return { minted, codeRepairIds, codeFaults, repairIds: registeredRepairIds };
}

/**
 * (l) Every blob storage code (`storageCodes`, the group whose rows are gated by `requires`) states
 * `requires` (a predicate or an explicit `null`), so a new storage code is classified from its
 * emitter instead of being taught by default. A row routing to a guidance topic must carry the
 * repair the topic teaches. `retry` marks a `system` row that continues authoring; a `user` row
 * always continues, so `retry` on it states nothing. A `notice` row refuses nothing: there is
 * nothing to retry or fix.
 */
export function registryShapeFailures(diagnostics, storageCodes) {
  const failures = [];
  for (const [code, row] of Object.entries(diagnostics)) {
    if (storageCodes.has(code) && row.requires === undefined) {
      failures.push(
        `(l) ${code} states no \`requires\` but is a blob storage code — ` +
          "write the requirement from its emitter, or `requires: null` for a code taught at every posture",
      );
    }
    if (row.topic !== undefined && row.repairId === null) {
      failures.push(`(l) ${code} routes to topic "${row.topic}" but carries no repair id`);
    }
    if (row.retry !== undefined && row.fault !== "system") {
      failures.push(
        `(l) ${code} is a \`${row.fault}\` row marked \`retry\`; only a \`system\` row retries`,
      );
    }
    if (row.notice !== undefined && (row.retry !== undefined || row.fix !== undefined)) {
      failures.push(
        `(l) ${code} is a \`notice\` row with a \`${row.retry !== undefined ? "retry" : "fix"}\`; a notice refuses nothing`,
      );
    }
  }
  return failures;
}

/**
 * (m) Every `user` row states its `fix`, the line served beside each diagnostic that names it; a
 * `notice` row refuses nothing and has none.
 */
export function fixLineFailures(diagnostics) {
  const failures = [];
  for (const [code, row] of Object.entries(diagnostics)) {
    if (
      row.fault === "user" &&
      row.notice === undefined &&
      (typeof row.fix !== "string" || row.fix.trim() === "")
    ) {
      failures.push(`(m) ${code} is a \`user\` row with no \`fix\``);
    }
  }
  return failures;
}

function scriptKindFor(fileName) {
  if (fileName.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (fileName.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (fileName.endsWith(".mts") || fileName.endsWith(".cts") || fileName.endsWith(".ts")) {
    return ts.ScriptKind.TS;
  }
  if (fileName.endsWith(".mjs") || fileName.endsWith(".cjs") || fileName.endsWith(".js")) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

/**
 * The code names `source` states in value position: inside a string or template literal, or as the
 * name of an exported constant. A literal type (`code: "KST_A" | "KST_B"`, a template literal type)
 * is a type position; comments and identifier references are not literals.
 */
export function scrapeValueCodes(source, fileName = "emitter.ts") {
  return scanSourceDiagnostics(source, fileName).valueCodes;
}

function tupleArms(typeNode, sourceFile) {
  let node = typeNode;
  if (node !== undefined && ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
    const name = node.typeName.text;
    let resolved;
    ts.forEachChild(sourceFile, (child) => {
      if (ts.isTypeAliasDeclaration(child) && child.name.text === name) resolved = child.type;
    });
    node = resolved;
  }
  if (node === undefined) return [];
  if (ts.isUnionTypeNode(node)) return node.types.filter((arm) => ts.isTupleTypeNode(arm));
  return ts.isTupleTypeNode(node) ? [node] : [];
}

/**
 * Emitter classes whose constructor carries both a diagnostic code and a fault axis,
 * with the ARGUMENT POSITIONS READ FROM THE SIGNATURE. Two such classes exist today and
 * they disagree on where the axis sits — `ClientExecutionError(code, message, ...attribution)`
 * puts it at 2 behind a labelled rest tuple, `WriteSetRefusal(code, fault, message)` at 1 —
 * so a hand-written roster would be wrong for one of them the day it was written, and
 * silently wrong for the next one added.
 */
export function scanFaultEmitterClasses(source, fileName = "faults.ts") {
  const classes = new Map();
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(fileName),
  );
  const visit = (node) => {
    if (ts.isClassDeclaration(node) && node.name !== undefined) {
      for (const member of node.members) {
        if (!ts.isConstructorDeclaration(member)) continue;
        let codeArg;
        let faultArg;
        member.parameters.forEach((parameter, index) => {
          if (!ts.isIdentifier(parameter.name)) return;
          if (parameter.name.text === "code" && parameter.dotDotDotToken === undefined) {
            codeArg = index;
            return;
          }
          if (parameter.name.text === "fault" && parameter.dotDotDotToken === undefined) {
            faultArg = index;
            return;
          }
          if (parameter.dotDotDotToken === undefined) return;
          // A rest parameter: the axis may be a labelled element of its tuple type.
          const offsets = new Set();
          for (const arm of tupleArms(parameter.type, sourceFile)) {
            arm.elements.forEach((element, position) => {
              if (ts.isNamedTupleMember(element) && element.name.text === "fault") {
                offsets.add(index + position);
              }
            });
          }
          // Arms that disagree on the position cannot be read statically; leave it unmapped
          // rather than guess, so the site is reported as uncovered instead of mis-paired.
          if (offsets.size === 1) faultArg = [...offsets][0];
        });
        if (codeArg !== undefined && faultArg !== undefined) {
          classes.set(node.name.text, { codeArg, faultArg });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return classes;
}

/** A code name string literal, or an identifier whose name is one (see `codeConstantFailures`). */
function codeArgument(expression) {
  const node = unwrapExpression(expression);
  if (
    (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
    NAME_FORM.test(node.text)
  ) {
    return node.text;
  }
  if (ts.isIdentifier(node) && NAME_FORM.test(node.text)) return node.text;
  return undefined;
}

function faultArgument(expression) {
  const node = unwrapExpression(expression);
  if (!ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node)) return undefined;
  return node.text === "user" || node.text === "system" ? node.text : undefined;
}

/**
 * Every `(code, fault)` pair a file states, in both shapes that exist:
 * an object literal carrying `code:` beside `fault:`, and a `new <EmitterClass>(…)`
 * whose positions come from `scanFaultEmitterClasses`. The positional half is the
 * one that matters: `unhandled-error.ts` passes an imported `KST_UNCAUGHT_REACTIVE_ERROR` identifier, so
 * a literal-only census pairs nothing there and any check built on it passes vacuously.
 */
export function scanFaultSites(source, fileName = "emitter.ts", emitterClasses = new Map()) {
  const pairs = [];
  const calls = [];
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(fileName),
  );
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const code = stringProperty(node, "code");
      const fault = stringProperty(node, "fault");
      if (code !== undefined && NAME_FORM.test(code) && (fault === "user" || fault === "system")) {
        pairs.push({ code, fault });
      }
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      const args = node.arguments ?? [];
      const call = {
        className: node.expression.text,
        codes: args.map((argument) => codeArgument(argument)),
        faults: args.map((argument) => faultArgument(argument)),
      };
      calls.push(call);
      const pair = resolveCall(call, emitterClasses);
      if (pair !== undefined) pairs.push(pair);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { pairs, calls };
}

/** One recorded `new <Class>(…)` against a known emitter shape. */
function resolveCall(call, emitterClasses) {
  const shape = emitterClasses.get(call.className);
  if (shape === undefined) return undefined;
  const code = call.codes[shape.codeArg];
  const fault = call.faults[shape.faultArg];
  return code === undefined || fault === undefined ? undefined : { code, fault };
}

/**
 * Reading `new ClientExecutionError(KST_UNCAUGHT_REACTIVE_ERROR, …)` as KST_UNCAUGHT_REACTIVE_ERROR is sound only while a constant
 * named for a code binds that code. `patch-codes.ts` is `export const KST_UNCAUGHT_REACTIVE_ERROR = "KST_UNCAUGHT_REACTIVE_ERROR"`;
 * a declaration that binds a different name would make every site importing it lie about
 * which row it must agree with, and no other check would notice.
 */
export function codeConstantFailures(source, fileName = "patch-codes.ts") {
  const failures = [];
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(fileName),
  );
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      NAME_FORM.test(node.name.text) &&
      node.initializer !== undefined
    ) {
      const value = unwrapExpression(node.initializer);
      if (
        (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) &&
        NAME_FORM.test(value.text) &&
        value.text !== node.name.text
      ) {
        failures.push(
          `(k) ${fileName}: const ${node.name.text} binds ${value.text} — a code constant must bind its own name`,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return failures;
}

/**
 * (k) FAULT-AXIS DRIFT — an emit site stamps an axis its registry row does not carry.
 * A `user` fault reported as `system` sends the authoring model to `report-system-fault`
 * instead of the repair its row lists, which is exactly what shipped for KST_UNCAUGHT_REACTIVE_ERROR until the
 * stage-2b branch review read the rules cold. An unregistered code is NOT this failure —
 * (a) already owns that, and two messages for one defect is noise.
 */
export function faultAxisFailures({ pairs, codeFaults }) {
  const failures = [];
  const seen = new Set();
  for (const { code, fault, file } of pairs) {
    const admitted = codeFaults.get(code);
    if (admitted === undefined || admitted.has(fault)) continue;
    const key = `${code} ${fault} ${file ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    failures.push(
      `(k) ${code} is emitted with fault "${fault}" at ${file ?? "an unnamed site"} but its registry row admits ` +
        `${[...admitted]
          .sort()
          .map((axis) => `"${axis}"`)
          .join(" / ")}`,
    );
  }
  return failures.sort();
}

function propertyName(property) {
  if (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) {
    return property.name.text;
  }
  return undefined;
}

function unwrapExpression(expression) {
  let current = expression;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function objectExpression(expression) {
  const current = unwrapExpression(expression);
  if (ts.isObjectLiteralExpression(current)) return current;
  if (
    ts.isCallExpression(current) &&
    current.arguments.length > 0 &&
    ts.isPropertyAccessExpression(current.expression) &&
    current.expression.expression.getText() === "Object" &&
    current.expression.name.text === "freeze"
  ) {
    const first = unwrapExpression(current.arguments[0]);
    if (ts.isObjectLiteralExpression(first)) return first;
  }
  return undefined;
}

function stringProperty(object, name) {
  const property = object.properties.find(
    (candidate) => ts.isPropertyAssignment(candidate) && propertyName(candidate) === name,
  );
  if (property === undefined || !ts.isPropertyAssignment(property)) return undefined;
  const value = unwrapExpression(property.initializer);
  return ts.isStringLiteral(value) ? value.text : undefined;
}

/**
 * Scrape literal repair metadata from production source. Repair ids are bound to the
 * registry; literal `tool` params are bound to the live authoring dispatcher. This is
 * intentionally a source-shape lint: dynamic repair metadata remains a typed/runtime
 * concern, while every current executable repair spelling is a literal at its emitter.
 */
export function scanRepairMetadata(source, fileName = "diagnostic-emitter.ts") {
  const { ids, tools, pairs } = scanSourceDiagnostics(source, fileName);
  return { ids, tools, pairs };
}

/** Collect both AST-backed diagnostic censuses in one parse of a source file. */
function scanSourceDiagnostics(source, fileName) {
  const ids = new Set(
    [
      ...source.matchAll(
        /\brepair\s*:\s*(?:Object\.freeze\(\s*)?\{\s*id\s*:\s*"([a-z][a-z0-9-]*)"/g,
      ),
    ].map((match) => match[1]),
  );
  const tools = new Set(
    [...source.matchAll(/\btool\s*:\s*"([a-z][a-z0-9_]*)"/g)].map((match) => match[1]),
  );
  const pairs = [];
  const valueCodes = new Set();
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(fileName),
  );
  const visit = (node) => {
    if (ts.isLiteralTypeNode(node) || ts.isTemplateLiteralTypeNode(node)) return;
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      for (const [name] of node.text.matchAll(NAME_IN_TEXT)) valueCodes.add(name);
    }
    if (
      ts.isVariableStatement(node) &&
      node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      for (const declaration of node.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && NAME_FORM.test(declaration.name.text))
          valueCodes.add(declaration.name.text);
      }
    }
    if (ts.isObjectLiteralExpression(node)) {
      const code = stringProperty(node, "code");
      const repairProperty = node.properties.find(
        (candidate) => ts.isPropertyAssignment(candidate) && propertyName(candidate) === "repair",
      );
      if (
        code !== undefined &&
        NAME_FORM.test(code) &&
        repairProperty !== undefined &&
        ts.isPropertyAssignment(repairProperty)
      ) {
        const repair = objectExpression(repairProperty.initializer);
        const id = repair === undefined ? undefined : stringProperty(repair, "id");
        if (id !== undefined) pairs.push({ code, id });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { ids, tools, pairs, valueCodes };
}

export function repairMetadataFailures(repairIds, authoringToolNames, metadata, codeRepairIds) {
  const failures = [];
  for (const id of [...metadata.ids].sort()) {
    if (!repairIds.has(id)) failures.push(`emitter names unregistered repair id ${id}`);
  }
  for (const tool of [...metadata.tools].sort()) {
    if (!authoringToolNames.has(tool)) {
      failures.push(`repair params name unserved authoring tool ${tool}`);
    }
  }
  if (codeRepairIds !== undefined) {
    for (const { code, id } of metadata.pairs) {
      if (codeRepairIds.get(code)?.has(id)) continue;
      failures.push(`${code} emits repair id ${id} absent from its registry row`);
    }
  }
  return failures;
}

/** (a) A code emitted in production source with no registry row. */
export function diagnosticCoverageFailures({ minted, emittedPackages }) {
  const failures = [];
  for (const code of [...emittedPackages].sort()) {
    if (minted.has(code)) continue;
    failures.push(
      `(a) ${code} emitted in production source but unregistered — add a row to ${REGISTRY_SOURCE}`,
    );
  }
  return { failures };
}

/** (e) A served row whose name no scanned source emits. */
export function servedRegistryReachabilityFailures({ minted, emittedReal }) {
  const failures = [];
  for (const code of [...minted].sort()) {
    if (!emittedReal.has(code)) {
      failures.push(`(e) ${code} is served but has no reachable non-generated emitter`);
    }
  }
  return failures;
}

/** The census: every script file under `pathspecs` but the registry mirrors, parsed once. */
function scanProductionDiagnostics(pathspecs = PRODUCTION_SOURCE_PATHS, root = repoRoot) {
  const repairMetadata = { ids: new Set(), tools: new Set(), pairs: [] };
  const emitted = new Set();
  const emitterClasses = new Map();
  const faultPairs = [];
  const deferredCalls = [];
  const constantFailures = [];
  for (const file of workingTreeFiles(pathspecs, root)) {
    if (isRegistryMirror(file) || !SCRIPT_FILE.test(file)) continue;
    const source = fs.readFileSync(path.join(root, file), "utf8");
    const scanned = scanSourceDiagnostics(source, file);
    for (const id of scanned.ids) repairMetadata.ids.add(id);
    for (const tool of scanned.tools) repairMetadata.tools.add(tool);
    repairMetadata.pairs.push(...scanned.pairs);
    for (const code of scanned.valueCodes) emitted.add(code);
    // An emitter class and the sites that use it are usually in different files, and the
    // file order is git's, not the dependency order. So every `new` is recorded here and
    // resolved once the whole class census exists — one AST parse per file either way.
    for (const [name, shape] of scanFaultEmitterClasses(source, file)) {
      emitterClasses.set(name, shape);
    }
    const sites = scanFaultSites(source, file, new Map());
    for (const pair of sites.pairs) faultPairs.push({ ...pair, file });
    for (const call of sites.calls) deferredCalls.push({ call, file });
    constantFailures.push(...codeConstantFailures(source, file));
  }
  let positional = 0;
  for (const { call, file } of deferredCalls) {
    const pair = resolveCall(call, emitterClasses);
    if (pair === undefined) continue;
    positional += 1;
    faultPairs.push({ ...pair, file });
  }
  return {
    repairMetadata,
    emitted,
    faultPairs,
    constantFailures,
    faultCensus: { total: faultPairs.length, positional, emitters: emitterClasses.size },
  };
}

function parseFrozenStringArray(source, binding, file) {
  const block = new RegExp(
    `export const ${binding} = Object\\.freeze\\(\\[([\\s\\S]*?)\\] as const\\);`,
  ).exec(source)?.[1];
  if (block === undefined) throw new Error(`could not locate ${binding} in ${file}`);
  const names = [...block.matchAll(/"([a-z][a-z0-9_]*)"/g)].map((match) => match[1]);
  if (names.length === 0) throw new Error(`${binding} has no readable tool names`);
  return names;
}

/**
 * Conversation routes that refuse with a `tool` repair param but are not MCP tools. KST_WORKING_DRAFT_PENDING
 * names the refusing entry point; a classifier project turn refuses it before any template work.
 */
const REFUSING_ROUTE_NAMES = ["classifier"];

/** Read the selected protocol tool populations from their production roster authorities. */
function parseAuthoringToolNames() {
  const coreSource = fs.readFileSync(FINAL_CORE_SURFACE, "utf8");
  const patchSource = fs.readFileSync(FINAL_PATCH_SURFACE, "utf8");
  const targetSource = fs.readFileSync(SOURCE_TARGET_SURFACE, "utf8");
  const targetNames = [...targetSource.matchAll(/\bname:\s*"([a-z][a-z0-9_]*)"/g)].map(
    (match) => match[1],
  );
  if (!targetNames.includes("recover_write") || !targetNames.includes("set_program_profile"))
    throw new Error("source target tool roster has no readable lifecycle tools");
  return new Set([
    ...parseFrozenStringArray(coreSource, "CORE_AUTHORING_TOOL_NAMES_V1", FINAL_CORE_SURFACE),
    ...targetNames,
    ...parseFrozenStringArray(patchSource, "PATCH_TOOL_NAMES_V1", FINAL_PATCH_SURFACE),
  ]);
}

export async function runDiagnosticsLint() {
  const registry = await loadRegistry();
  const facts = registryFacts(registry);
  const { minted, codeRepairIds, codeFaults, repairIds } = facts;
  const authoringToolNames = parseAuthoringToolNames();

  const productionDiagnostics = scanProductionDiagnostics();
  const emittedReal = productionDiagnostics.emitted;

  const failures = [];

  // (d) Wire repair singularity — a production emitter may name only a registered repair id that
  // its row offers, and executable repair params may name only a served authoring tool.
  for (const failure of repairMetadataFailures(
    repairIds,
    new Set([...authoringToolNames, ...REFUSING_ROUTE_NAMES]),
    productionDiagnostics.repairMetadata,
    codeRepairIds,
  )) {
    failures.push(`(d) ${failure}`);
  }

  // (k) Fault-axis agreement. The census covers the positional constructor shape as well as the
  // object literal: client-executor's sites pass an imported code constant, and a
  // literal-only census would pass this check vacuously on the emitter that motivated it.
  failures.push(...productionDiagnostics.constantFailures);
  failures.push(...faultAxisFailures({ pairs: productionDiagnostics.faultPairs, codeFaults }));

  // (a) Unregistered emissions.
  failures.push(...diagnosticCoverageFailures({ minted, emittedPackages: emittedReal }).failures);

  // (e) Served registry reachability.
  failures.push(...servedRegistryReachabilityFailures({ minted, emittedReal }));

  // (j) Registry keys.
  failures.push(...registryKeyFailures(registry));

  // (l) Teaching disposition, topic routing and retry.
  failures.push(...registryShapeFailures(registry.diagnostics, registry.storageCodes));

  // (m) Fix lines.
  failures.push(...fixLineFailures(registry.diagnostics));

  console.log(`lint-diagnostics: ${minted.size} registered · ${emittedReal.size} emitted`);
  // Census, printed so a refactor that empties it is visible. A fault-axis check over a
  // census of zero is the vacuous pass this rule exists to prevent.
  const census = productionDiagnostics.faultCensus;
  console.log(
    `  note  fault axis: ${census.total} emit pairs — ${census.positional} positional ` +
      `across ${census.emitters} emitter classes`,
  );
  if (failures.length > 0) {
    for (const f of failures) console.error(`  FAIL  ${f}`);
    console.error(
      `lint-diagnostics: ${failures.length} drift(s) — registry and emissions disagree.`,
    );
    return 1;
  }
  console.log("lint-diagnostics: registry ↔ emissions consistent.");
  return 0;
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  process.exitCode = await runDiagnosticsLint();
}
