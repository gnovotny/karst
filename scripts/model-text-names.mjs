/**
 * The tools and diagnostic codes model-visible text names, and the check that each exists. Shared by
 * `gen-prompt-fragments.mjs` (prompts/*.md) and `gen-guidance.mjs` (guidance/*.md); each reports a
 * problem with its own file and line.
 *
 * - A tool is a section of prompts/tools.md: `tool-descriptions-markdown.test.ts` holds every tool's
 *   description to its section, so the sections are the tool list.
 * - A code is a key of `src/registry/diagnostics.ts`'s `DIAGNOSTICS`. The file is read as text: the
 *   prompt generator runs on every start and test setup, and loading the module would need tsx.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SURFACE = path.join(repoRoot, "packages", "authoring-surface");
const TOOLS_MD = path.join(SURFACE, "prompts", "tools.md");
const REGISTRY = path.join(SURFACE, "src", "registry", "diagnostics.ts");

/**
 * The snake_case names the text may write that are not tools: the data filter operators, the
 * ask_questions fields and update_plan's task status. Any other snake_case word must be a tool.
 */
export const NON_TOOL_IDENTIFIERS = Object.freeze([
  "allow_custom",
  "allow_multiple",
  "in_progress",
  "not_equals",
  "not_in",
  "not_like",
]);

const REGISTRY_ROW = /^ {2}(KST_[A-Z][A-Z0-9_]*): \{/u;
const TOOL_SECTION = /^<!-- section: ([a-z][a-z0-9]*(?:_[a-z0-9]+)*) -->$/u;
const DIAGNOSTIC_CODE = /(?<![A-Za-z0-9_])KST_[A-Z0-9_]+(?![A-Za-z0-9_])/gu;
const SNAKE_NAME = /(?<![\w./{-])[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?![\w(])/gu;
const CODE_SPAN = /`[^`]*`/gu;

/** The registry's codes: a row is a two-space-indented `KST_NAME: {` line. */
export function registryCodes(source) {
  const codes = new Set();
  for (const line of source.split("\n")) {
    const row = REGISTRY_ROW.exec(line);
    if (row !== null) codes.add(row[1]);
  }
  return codes;
}

/** tools.md's sections: every tool. */
export function toolNames(toolsMarkdown) {
  return new Set(
    toolsMarkdown
      .split("\n")
      .map((line) => TOOL_SECTION.exec(line)?.[1])
      .filter((name) => name !== undefined),
  );
}

/** The tools and the registry's codes, read from the checkout. */
export function readNameAuthorities() {
  const codes = registryCodes(fs.readFileSync(REGISTRY, "utf8"));
  if (codes.size < 500) {
    throw new Error(
      `${path.relative(repoRoot, REGISTRY)}: only ${String(codes.size)} codes read: is the row layout changed?`,
    );
  }
  return { tools: toolNames(fs.readFileSync(TOOLS_MD, "utf8")), codes };
}

/**
 * The snake_case words of a line of prose. A code span counts only when it is exactly one such
 * word (`read_history`); any other span is code, whose identifiers are not tool names.
 */
export function proseNames(line) {
  const spans = [];
  const prose = line.replace(CODE_SPAN, (span) => {
    if (/^`[a-z][a-z0-9]*(?:_[a-z0-9]+)+`$/u.test(span)) spans.push(span.slice(1, -1));
    return " ";
  });
  return [...(prose.match(SNAKE_NAME) ?? []), ...spans];
}

/**
 * What is wrong with one line's names: each of `names` that is not a tool (or one of
 * {@link NON_TOOL_IDENTIFIERS}), and each code in `line` that the registry does not hold.
 */
export function nameProblems(line, names, { tools, codes }) {
  const problems = [];
  for (const name of names) {
    if (!tools.has(name) && !NON_TOOL_IDENTIFIERS.includes(name))
      problems.push(`"${name}" is not a tool (a prompts/tools.md section)`);
  }
  for (const [code] of line.matchAll(DIAGNOSTIC_CODE)) {
    if (!codes.has(code)) problems.push(`${code} is not a registered diagnostic`);
  }
  return problems;
}
