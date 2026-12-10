#!/usr/bin/env node
/**
 * gen-prompt-fragments.mjs — compile the agent system-prompt fragments authored as Markdown under
 * `packages/authoring-surface/prompts/*.md` into `packages/authoring-surface/src/prompt-fragments.gen.ts`.
 * `prompts/rendered/` holds the compiled prompts, a test's output, and `prompts/README.md` documents
 * this format for prompt authors; neither is read here.
 *
 * A fragment file is a sequence of paragraphs separated by blank lines. Each paragraph becomes one
 * prompt paragraph, one blank line from the next. A prose paragraph joins its wrapped lines with
 * single spaces, except that a line that is exactly one placeholder keeps its own line. A list paragraph is `- ` items, each continued on lines indented by two spaces and
 * joined the same way, one item per prompt line; adjacent list paragraphs join with one newline, so
 * each item may carry its own condition. A fence paragraph, from a line opening with three backticks
 * to a line of exactly three backticks, with no blank line inside, is copied as written. A paragraph
 * may open with one condition line, `<!-- when: a, b -->`, that includes it only when every
 * comma-separated condition holds:
 *
 *   role=project | role=program   the conversation's prompt role
 *   tool:<name>                   the composed roster advertises <name>
 *   !tool:<name>                  it does not
 *   topic:<name>                  the deployment serves guidance topic <name>
 *   !topic:<name>                 it does not
 *   excluded:<a>|<b>              the conversation's policy excludes any of these tools
 *   <flag> | !<flag>              a named flag of {@link PROMPT_FLAGS} holds, or does not
 *
 * The roster flags are computed in `promptFragmentContextV1` in
 * `packages/authoring-surface/src/prompt-fragment.ts`; the project-fact flags where those facts are
 * rendered. A paragraph whose condition names a flag, roster, topic set or exclusion its caller does
 * not supply refuses at render.
 *
 * A paragraph may name a value of {@link PROMPT_PLACEHOLDERS} as `{{name}}`; the renderer fills it
 * from the caller's values, never rescanning them, and refuses when one is missing.
 *
 * An include line, `<!-- include: <topic> ["<Section>"] -->`, alone (after its condition line) is a
 * paragraph that pastes guidance into the prompt: that section of the topic, or every section of it,
 * from the instruction set's guidance. Its conditions must hold `topic:<topic>`. It compiles to
 * `{ when, text: "", include: { topic, section } }`; the instruction set registry fills `text`
 * (`agent-protocol-registry.ts`) with that guidance between `<guidance topic="…">` tags. See {@link checkGuidanceReferences} for what it may name.
 *
 * A file is one fragment named after it, or, when it has section lines, one fragment per section,
 * `<file>:<section>`. A section line, `<!-- section: <id> -->`, optionally followed by `; when: a, b`
 * and `; markdown`, stands alone between blank lines and opens the section; its conditions join every
 * paragraph's. A sectioned file has no paragraph before its first section.
 *
 * A markdown section is one prompt paragraph that keeps its Markdown blocks: its body runs from the
 * line after the section line's blank line to the one before the blank line that precedes the next
 * section line (or the end of the file), and its blocks, separated by one blank line, stay separated
 * by one blank line in the prompt. A heading is one line; a prose block joins its wrapped lines with
 * single spaces; a list block is `- ` items, each continued on lines indented by two spaces and
 * joined the same way, one item per prompt line; a fence, from a line opening with three backticks to
 * a line of exactly three backticks, is copied as written. Conditions and other comments do not occur
 * inside it.
 *
 * The file may open with one documentation comment (`<!--` … `-->`, each on its own line), which is
 * stripped. Anything the format does not define refuses with its file and line: another comment, a
 * condition or placeholder outside the vocabulary, a condition line with no paragraph, a heading
 * wrapped across lines, leading or trailing whitespace, and numbered lists, quotes, tables or `~~~`
 * fences (a joined paragraph would silently merge their lines; add the construct here when a
 * fragment needs it).
 *
 * `tool-groups.md` is not a fragment: each section line also lists the group's members,
 * `<!-- section: <id>; tools: a|b -->`, and its one paragraph is the group's summary; the module
 * exports the groups as `TOOL_GROUPS` (see {@link parseToolGroups}).
 *
 * Every guidance section a prompt file names must be served, and every tool and diagnostic it names
 * must exist: see {@link checkGuidanceReferences} and {@link checkNames}.
 *
 * The module also exports each prompt file's section order (`PROMPT_SECTION_ORDER`) and the
 * registered instruction sets (`INSTRUCTION_SETS`): `default`, and each variant of
 * `prompts/variants/<id>/prompt.md`, read explicitly, whose whole-section changes
 * {@link compileInstructionSet} applies to the default prompt.
 *
 *   node scripts/gen-prompt-fragments.mjs          # regenerate prompt-fragments.gen.ts
 *   node scripts/gen-prompt-fragments.mjs --check  # exit 1 if it drifts
 *
 * `generatePromptFragments` regenerates in process: `tools/karst-source.mjs` calls it before it loads
 * the service, the `start --watch` supervisor runs this script when a prompt file changes, and the
 * Vitest global setup (`scripts/prompt-fragments.setup.mjs`) calls it before any test loads the
 * module. So an edit to prompts/*.md reaches the next start and the next test run.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  applyGuidanceVariant,
  GuidanceVariantError,
  readVariantGuidance,
} from "./guidance-variant.mjs";
import {
  checkOptionConflicts,
  checkOptionGroups,
  combinationKey,
  DEFAULT_COMBINATION_KEY,
  InstructionOptionError,
  optionCombinations,
  optionGroupLine,
  OPTION_GROUPS_FILE,
  readOptionGroups,
} from "./instruction-options.mjs";
import { nameProblems, proseNames, readNameAuthorities } from "./model-text-names.mjs";
import { writeFileIfChanged } from "./write-if-changed.mjs";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC_DIR = path.join(repoRoot, "packages", "authoring-surface", "prompts");
const GUIDANCE_DIR = path.join(repoRoot, "packages", "authoring-surface", "guidance");
/**
 * The sections of the guidance topics built in code rather than from `guidance/<topic>.md`: the
 * catalog topic's directory (`guidance-serving.ts`). Its entry sections are named at runtime and
 * are not pointed at from a prompt.
 */
export const CODE_TOPIC_SECTIONS = Object.freeze({ catalog: Object.freeze(["directory"]) });
const OUT = path.join(repoRoot, "packages", "authoring-surface", "src", "prompt-fragments.gen.ts");
/** The prompt files' checkout-relative directory. */
const PROMPT_DIR = "packages/authoring-surface/prompts";

const KEBAB = "[a-z][a-z0-9]*(?:-[a-z0-9]+)*";
const CONDITION_LINE = /^<!-- when: (.*) -->$/u;
/** A section id is kebab-case or, naming a tool, snake_case. */
const SECTION_ID = "[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*";
const SECTION_LINE = new RegExp(`^<!-- section: (${SECTION_ID})((?:; [^;]+)*) -->$`, "u");
const ROLE_CONDITION = /^role=(project|program)$/u;
const TOOL_CONDITION = /^(!?)tool:([a-z][a-z0-9]*(?:_[a-z0-9]+)*)$/u;
const TOOL_NAME = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u;
const TOPIC_CONDITION = /^(!?)topic:([a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/u;
const EXCLUDED_CONDITION = /^excluded:([a-z][a-z0-9_]*(?:\|[a-z][a-z0-9_]*)*)$/u;
const FLAG_CONDITION = /^(!?)([a-zA-Z]+)$/u;
const PLACEHOLDER = /\{\{([^{}]*)\}\}/gu;
const INCLUDE_LINE = new RegExp(`^<!-- include: (${KEBAB})(?: "([^"]+)")? -->$`, "u");
/** The closed flag vocabulary. */
export const PROMPT_FLAGS = Object.freeze([
  // The composed roster (`promptFragmentContextV1`).
  "history",
  "programs",
  "projectSource",
  "sourceEdit",
  "sourceTarget",
  // The project facts and deployment (`agent-project-guidance.ts`, `agent-prompt-compiler.ts`).
  "appConfig",
  "authEnabled",
  "authGuidance",
  "client",
  "clientAuthoring",
  "clientEntry",
  "clientGuidance",
  "explicitPages",
  "filePages",
  "heldStart",
  "openCollections",
  "stylesheets",
  "workingDraft",
  "exclusions",
  // A tool description's (`toolDescription`).
  "topics",
]);
/** The closed placeholder vocabulary. */
export const PROMPT_PLACEHOLDERS = Object.freeze([
  "appSettings",
  "article",
  "authEnabled",
  "authSignup",
  "blobStorageEnabled",
  "clientEntry",
  "dataCreateRows",
  "groups",
  "heldRows",
  "inlineSourceFiles",
  "instructions",
  "openCollections",
  "programId",
  "routingDirectory",
  "shape",
  "shapes",
  "solidVersion",
  "stylesheets",
  "topics",
]);
const UNSUPPORTED_BLOCK = /^(?:```|~~~|[-*+] |\d+[.)] |>|\|)/u;
/** What a paragraph-mode line may not start with: a numbered list, a quote, a table or a ~~~ fence. */
const UNSUPPORTED_PARAGRAPH = /^(?:~~~|[*+] |\d+[.)] |>|\|)/u;
/** prompts/README.md documents this format for prompt authors; it is not a fragment. */
const AUTHOR_GUIDE = "README.md";
/** prompts/variants/<id>/prompt.md: an instruction set's prompt section changes. */
const VARIANTS_DIR = "variants";
const VARIANT_PROMPT = "prompt.md";
const FRAGMENT_NAME = new RegExp(`^${KEBAB}$`, "u");

export class PromptFragmentError extends Error {}

function refuse(file, lineNumber, message) {
  throw new PromptFragmentError(`${file}:${String(lineNumber)}: ${message}`);
}

/** `run()`, an option refusal (`instruction-options.mjs`) thrown as a prompt fragment refusal. */
function asPromptFragmentError(run) {
  try {
    return run();
  } catch (error) {
    if (error instanceof InstructionOptionError) throw new PromptFragmentError(error.message);
    throw error;
  }
}

function parseCondition(file, lineNumber, atom) {
  const role = ROLE_CONDITION.exec(atom);
  if (role !== null) return { role: role[1] };
  const tool = TOOL_CONDITION.exec(atom);
  if (tool !== null) return { tool: tool[2], present: tool[1] === "" };
  const topic = TOPIC_CONDITION.exec(atom);
  if (topic !== null) return { topic: topic[2], present: topic[1] === "" };
  const excluded = EXCLUDED_CONDITION.exec(atom);
  if (excluded !== null) return { excluded: excluded[1].split("|") };
  const flag = FLAG_CONDITION.exec(atom);
  if (flag !== null && PROMPT_FLAGS.includes(flag[2]))
    return { flag: flag[2], present: flag[1] === "" };
  return refuse(
    file,
    lineNumber,
    `unknown condition ${JSON.stringify(atom)}; expected role=project, role=program, tool:<name>, topic:<name> (each negatable), excluded:<a>|<b>, or a flag (${PROMPT_FLAGS.join(", ")}) or its negation`,
  );
}

function parseConditions(file, lineNumber, list) {
  return list.split(",").map((atom) => parseCondition(file, lineNumber, atom.trim()));
}

function checkPlaceholders(file, lineNumber, line) {
  for (const [, name] of line.matchAll(PLACEHOLDER)) {
    if (!PROMPT_PLACEHOLDERS.includes(name))
      refuse(
        file,
        lineNumber,
        `unknown placeholder {{${name}}}; expected one of ${PROMPT_PLACEHOLDERS.join(", ")}`,
      );
  }
  // A literal `}}` closes nested braces in prose; only an opening `{{` must be a placeholder.
  if (line.replace(PLACEHOLDER, "").includes("{{"))
    refuse(file, lineNumber, "`{{` opens no placeholder");
}

/**
 * A section line's options after its id: `; when: …`, `; tools: a|b` and `; markdown`, each at
 * most once. `tools:` lists a tool group's members; an empty list parses as none.
 */
function parseSectionOptions(file, lineNumber, text) {
  const options = { when: [], markdown: false };
  const seen = new Set();
  for (const option of text === "" ? [] : text.slice("; ".length).split("; ")) {
    const keyed = /^(when|tools):(?: (.*))?$/u.exec(option);
    const key = keyed === null ? option : keyed[1];
    if (seen.has(key)) refuse(file, lineNumber, `section option ${key} is repeated`);
    seen.add(key);
    if (key === "when") options.when = parseConditions(file, lineNumber, keyed[2] ?? "");
    else if (key === "tools") {
      options.tools = (keyed[2] ?? "").split("|").filter((name) => name !== "");
      for (const name of options.tools) {
        if (!TOOL_NAME.test(name))
          refuse(file, lineNumber, `tools: member ${JSON.stringify(name)} is not a tool name`);
      }
    } else if (key === "markdown") options.markdown = true;
    else
      refuse(
        file,
        lineNumber,
        `unknown section option ${JSON.stringify(option)}; expected when: …, tools: … or markdown`,
      );
  }
  return options;
}

/**
 * Read the markdown body of the section opened at `lines[at]` into `section`; returns the index of
 * the last line consumed.
 */
function readMarkdown(file, lines, at, section) {
  const lineNumber = at + 1;
  if (lines[at + 1] !== "")
    refuse(file, lineNumber + 1, "a section line stands alone; leave a blank line after it");
  let end = at + 2;
  while (end < lines.length && !(SECTION_LINE.test(lines[end]) && lines[end - 1] === "")) end++;
  const bodyEnd = end < lines.length ? end - 1 : end;
  const first = at + 2;
  if (bodyEnd <= first) refuse(file, lineNumber, "a markdown section has no body");
  const blocks = [];
  let index = first;
  while (index < bodyEnd) {
    const number = index + 1;
    if (lines[index] === "") refuse(file, number, "blocks are separated by one blank line");
    let next;
    if (lines[index].startsWith("```")) {
      next = index + 1;
      while (next < bodyEnd && lines[next] !== "```") next++;
      if (next === bodyEnd) refuse(file, number, "fence is not closed by a ``` line");
      next++;
      for (let line = index; line < next; line++) {
        if (lines[line].trimEnd() !== lines[line]) refuse(file, line + 1, "trailing whitespace");
        checkPlaceholders(file, line + 1, lines[line]);
      }
      blocks.push(lines.slice(index, next).join("\n"));
    } else {
      next = index;
      while (next < bodyEnd && lines[next] !== "") next++;
      blocks.push(markdownBlock(file, lines.slice(index, next), index));
    }
    if (next < bodyEnd) {
      if (lines[next] !== "") refuse(file, next + 1, "leave a blank line after a fence");
      next++;
      if (next === bodyEnd) refuse(file, next, "a markdown section does not end with a blank line");
    }
    index = next;
  }
  section.paragraphs.push({ when: section.when, text: blocks.join("\n\n") });
  return bodyEnd - 1;
}

/**
 * A prose block's lines as one paragraph, joined by spaces. A line that is exactly one
 * placeholder keeps its own line: its value is a multi-line list such as `heldRows`.
 */
function proseText(lines) {
  const alone = (line) => /^\{\{\w+\}\}$/u.test(line);
  return lines.reduce(
    (text, line, index) =>
      index === 0 ? line : `${text}${alone(line) || alone(lines[index - 1]) ? "\n" : " "}${line}`,
    "",
  );
}

/** One non-fence block of a markdown section, starting at `lines[offset]` of the file. */
function markdownBlock(file, block, offset) {
  block.forEach((line, at) => {
    const number = offset + at + 1;
    if (line.trimEnd() !== line) refuse(file, number, "trailing whitespace");
    if (line.includes("<!--") || line.includes("-->"))
      refuse(file, number, "comments do not occur inside a markdown section");
    checkPlaceholders(file, number, line);
  });
  if (block[0].startsWith("#")) {
    if (block.length > 1) refuse(file, offset + 1, "a heading is one line");
    return block[0];
  }
  if (block[0].startsWith("- ")) {
    const items = [];
    block.forEach((line, at) => {
      if (line.startsWith("- ")) items.push(line);
      else if (/^ {2}\S/u.test(line)) items[items.length - 1] += ` ${line.trimStart()}`;
      else
        refuse(
          file,
          offset + at + 1,
          "a list line starts an item with `- ` or continues one indented by two spaces",
        );
    });
    return items.join("\n");
  }
  block.forEach((line, at) => {
    if (line.trimStart() !== line || UNSUPPORTED_BLOCK.test(line))
      refuse(
        file,
        offset + at + 1,
        "a prose line has no indentation and starts no list, fence, quote or table; leave a blank line before a list or fence",
      );
  });
  return proseText(block);
}

/**
 * Parse one fragment file into its sections: `{ section, paragraphs }[]`, `section` null for a file
 * without section lines, and each paragraph `{ when, text }` with `when` every condition that must
 * hold, its section's first. Only {@link TOOL_GROUPS_FILE} lists tools on a section line.
 */
export function parsePromptFile(file, markdown) {
  return parseSections(file, markdown).map(({ section, line, tools, paragraphs }) => {
    if (tools !== undefined)
      refuse(file, line, `only ${TOOL_GROUPS_FILE} sections list tools: a tool group's members`);
    return { section, paragraphs };
  });
}

/** {@link parsePromptFile}'s sections, each with its section line's number and its `tools:` list. */
function parseSections(file, markdown) {
  if (markdown.includes("\r")) refuse(file, 1, "line endings must be LF");
  if (!markdown.endsWith("\n")) refuse(file, 1, "file must end with a newline");
  const lines = markdown.slice(0, -1).split("\n");
  let index = 0;
  if (lines[0] === "<!--") {
    const close = lines.indexOf("-->");
    if (close === -1) refuse(file, 1, "documentation comment is not closed by a `-->` line");
    for (let at = 1; at < close; at++) {
      if (lines[at].includes("-->"))
        refuse(file, at + 1, "`-->` inside the documentation comment closes it early");
    }
    index = close + 1;
  }

  const sections = [];
  let section = null;
  let pending = null;
  let sectionLineOpen = false;
  const flush = () => {
    if (pending === null) return;
    if (pending.lines.length === 0)
      refuse(file, pending.start, "condition line is not followed by a paragraph");
    if (pending.kind === "fence" && !pending.closed)
      refuse(file, pending.start, "fence is not closed by a ``` line before a blank line");
    if (pending.kind === "prose" && pending.lines[0].startsWith("#") && pending.lines.length > 1)
      refuse(file, pending.start, "a heading is one line");
    if (pending.kind === "include") {
      const when = [...(section?.when ?? []), ...pending.when];
      const { topic } = pending.include;
      if (!when.some((condition) => condition.topic === topic && condition.present))
        refuse(
          file,
          pending.start,
          `an include of topic ${topic} holds the condition topic:${topic}, so a deployment without the topic includes nothing`,
        );
    }
    if (section === null) {
      if (sections.length > 0)
        refuse(file, pending.start, "a sectioned file has no paragraph before its first section");
      section = { section: null, line: 1, when: [], paragraphs: [] };
      sections.push(section);
    }
    if (pending.kind === "include") {
      section.paragraphs.push({
        when: [...section.when, ...pending.when],
        text: "",
        include: pending.include,
      });
      pending = null;
      return;
    }
    const text =
      pending.kind === "fence"
        ? pending.lines.join("\n")
        : pending.kind === "list"
          ? pending.lines
              .reduce((items, line) => {
                if (line.startsWith("- ")) items.push(line);
                else items[items.length - 1] += ` ${line.trimStart()}`;
                return items;
              }, [])
              .join("\n")
          : proseText(pending.lines);
    section.paragraphs.push({ when: [...section.when, ...pending.when], text });
    pending = null;
  };
  const open = (lineNumber) =>
    (pending ??= { start: lineNumber, when: [], lines: [], kind: "prose", closed: false });
  for (; index < lines.length; index++) {
    const line = lines[index];
    const lineNumber = index + 1;
    if (line === "") {
      flush();
      sectionLineOpen = false;
      continue;
    }
    if (sectionLineOpen)
      refuse(file, lineNumber, "a section line stands alone; leave a blank line after it");
    if (pending?.kind === "include")
      refuse(
        file,
        lineNumber,
        "an include line is a paragraph of its own; leave a blank line after it",
      );
    if (pending?.kind === "fence") {
      if (pending.closed) refuse(file, lineNumber, "leave a blank line after a fence");
      if (line.trimEnd() !== line) refuse(file, lineNumber, "trailing whitespace");
      checkPlaceholders(file, lineNumber, line);
      pending.lines.push(line);
      if (line === "```") pending.closed = true;
      continue;
    }
    const continuation = pending?.kind === "list" && /^ {2}\S/u.test(line);
    if (!continuation && line.trim() !== line)
      refuse(file, lineNumber, "leading or trailing whitespace");
    if (continuation && line.trimEnd() !== line) refuse(file, lineNumber, "trailing whitespace");
    const opened = SECTION_LINE.exec(line);
    if (opened !== null) {
      if (pending !== null)
        refuse(file, lineNumber, "a section line stands alone; leave a blank line before it");
      if (section !== null && section.section === null)
        refuse(file, lineNumber, "a sectioned file has no paragraph before its first section");
      if (sections.some((entry) => entry.section === opened[1]))
        refuse(file, lineNumber, `section ${JSON.stringify(opened[1])} is already defined`);
      const options = parseSectionOptions(file, lineNumber, opened[2]);
      section = {
        section: opened[1],
        line: lineNumber,
        when: options.when,
        tools: options.tools,
        paragraphs: [],
      };
      sections.push(section);
      if (options.markdown) {
        index = readMarkdown(file, lines, index, section);
        continue;
      }
      sectionLineOpen = true;
      continue;
    }
    const condition = CONDITION_LINE.exec(line);
    if (condition !== null) {
      if (pending !== null)
        refuse(
          file,
          lineNumber,
          "a condition line opens a paragraph; leave a blank line before it",
        );
      pending = {
        start: lineNumber,
        when: parseConditions(file, lineNumber, condition[1]),
        lines: [],
        kind: "prose",
        closed: false,
      };
      continue;
    }
    const include = INCLUDE_LINE.exec(line);
    if (include !== null) {
      if (pending !== null && pending.lines.length > 0)
        refuse(
          file,
          lineNumber,
          "an include line is a paragraph of its own; leave a blank line before it",
        );
      const paragraph = open(lineNumber);
      paragraph.kind = "include";
      paragraph.lines.push(line);
      paragraph.include =
        include[2] === undefined
          ? { topic: include[1] }
          : { topic: include[1], section: include[2] };
      continue;
    }
    if (line.includes("<!--") || line.includes("-->"))
      refuse(
        file,
        lineNumber,
        "only a `<!-- when: … -->`, `<!-- section: … -->` or `<!-- include: … -->` line or the opening documentation comment may be a comment",
      );
    checkPlaceholders(file, lineNumber, line);
    if (line.startsWith("```") || line.startsWith("- ")) {
      const kind = line.startsWith("- ") ? "list" : "fence";
      if (pending !== null && pending.lines.length > 0 && pending.kind !== kind)
        refuse(file, lineNumber, `leave a blank line before a ${kind}`);
      open(lineNumber).kind = kind;
      pending.lines.push(line);
      continue;
    }
    if (pending?.kind === "list" && !continuation)
      refuse(
        file,
        lineNumber,
        "a list line starts an item with `- ` or continues one indented by two spaces",
      );
    if (UNSUPPORTED_PARAGRAPH.test(line))
      refuse(
        file,
        lineNumber,
        "numbered lists, quotes, tables and ~~~ fences are not supported in prompt fragments",
      );
    open(lineNumber).lines.push(line);
  }
  flush();
  if (sections.length === 0) refuse(file, 1, "fragment has no paragraphs");
  for (const entry of sections) {
    if (entry.paragraphs.length === 0)
      refuse(file, entry.line, `section ${JSON.stringify(entry.section)} has no paragraphs`);
  }
  return sections;
}

/** The tool group file: one section per group, compiled into `TOOL_GROUPS`, not a fragment. */
export const TOOL_GROUPS_FILE = "tool-groups.md";
/** The tools every conversation declares at once: the loader, and the recovery a lost write needs. */
export const ALWAYS_DECLARED_TOOLS = Object.freeze(["load_tools", "recover_write"]);
/**
 * Sets of tools always declared together: the first one's description defines the shapes the
 * others' schemas name, and a shape used more than once across a set is named
 * (`modelToolParametersV1`). A group holds all of a set or none of it, and a grant holding any of
 * a set holds its first (`composeAgentPrompt`). Exported in the generated module as
 * `TOOLS_DECLARED_TOGETHER`.
 */
export const TOOLS_DECLARED_TOGETHER = Object.freeze([
  Object.freeze(["application_write", "template_read"]),
]);

/**
 * Parse {@link TOOL_GROUPS_FILE} into `{ id, summary, tools }[]`, in file order. A section line
 * `<!-- section: <id>; tools: a|b -->` opens a group; its one unconditional prose paragraph is the
 * summary. `tools` is every tool (the prompts/tools.md sections). Refuses, with the section line, a
 * group with no summary or no members, a member that is not a tool, one of
 * {@link ALWAYS_DECLARED_TOOLS}, a tool already in another group, and a group holding some but not
 * all of a set of {@link TOOLS_DECLARED_TOGETHER}.
 */
export function parseToolGroups(file, markdown, tools) {
  const owner = new Map();
  return parseSections(file, markdown).map(({ section: id, line, tools: members, paragraphs }) => {
    if (id === null || !FRAGMENT_NAME.test(id))
      refuse(file, line, "a tool group opens with a section line naming it in kebab-case");
    const [summary, ...rest] = paragraphs;
    if (
      rest.length > 0 ||
      summary.when.length > 0 ||
      /^(?:#|- |```)/u.test(summary.text) ||
      summary.text.includes("{{")
    )
      refuse(
        file,
        line,
        `group "${id}"'s summary is one prose paragraph without conditions or placeholders`,
      );
    if (members === undefined || members.length === 0)
      refuse(file, line, `group "${id}" has no members; list them as tools: a|b`);
    for (const name of members) {
      if (ALWAYS_DECLARED_TOOLS.includes(name))
        refuse(file, line, `${name} is declared in every conversation; it joins no group`);
      if (!tools.has(name))
        refuse(file, line, `"${name}" is not a tool (a prompts/tools.md section)`);
      if (owner.has(name)) refuse(file, line, `"${name}" is already in group "${owner.get(name)}"`);
      owner.set(name, id);
    }
    for (const set of TOOLS_DECLARED_TOGETHER) {
      const missing = set.filter((name) => !members.includes(name));
      if (missing.length > 0 && missing.length < set.length)
        refuse(
          file,
          line,
          `group "${id}" holds ${set.filter((name) => members.includes(name)).join(", ")} without ${missing.join(", ")}: they are declared together`,
        );
    }
    return { id, summary: summary.text, tools: members };
  });
}

function renderCondition(condition) {
  if ("role" in condition) return `{ role: ${JSON.stringify(condition.role)} }`;
  if ("excluded" in condition) return `{ excluded: ${JSON.stringify(condition.excluded)} }`;
  const [key, value] =
    "tool" in condition
      ? ["tool", condition.tool]
      : "topic" in condition
        ? ["topic", condition.topic]
        : ["flag", condition.flag];
  return `{ ${key}: ${JSON.stringify(value)}, present: ${String(condition.present)} }`;
}

const union = (values) => values.map((value) => JSON.stringify(value)).join(" | ");

/**
 * The fragment files every instruction set shares: the tool and input field descriptions. With
 * {@link TOOL_GROUPS_FILE}, they are the files that are not prompt files.
 */
export const SHARED_FRAGMENT_FILES = Object.freeze(["fields", "tools"]);

/**
 * Each prompt file's section order, the order the compiler renders them: every fragment file but
 * {@link SHARED_FRAGMENT_FILES}, mapping each of its sections, in file order, to the sections
 * rendered in its place. In the default order that is the section itself; an instruction set drops
 * a removed section and adds a section inserted before or after it. The prompt places some sections
 * of one file apart (`project:facts`, `project:posture`), so an insert keeps its anchor's place.
 * `fragments` is `{ name }[]`, each file's in file order.
 */
export function promptSectionOrder(fragments) {
  const order = {};
  for (const { name } of fragments) {
    const file = name.split(":")[0];
    if (!SHARED_FRAGMENT_FILES.includes(file)) (order[file] ??= {})[name] = [name];
  }
  return order;
}

/** The empty selection's key; no option takes this id. */
export const DEFAULT_INSTRUCTION_SET_ID = DEFAULT_COMBINATION_KEY;
/**
 * The registry's bounds, which Helm's readers of it share (`SETTINGS_INSTRUCTION_OPTIONS_MAX` and
 * `SETTINGS_INSTRUCTION_SET_DESCRIPTION_MAX`, `packages/chat/src/settings-protocol.ts`): at most
 * this many options, each description at most this many UTF-16 code units.
 */
export const INSTRUCTION_OPTIONS_MAX = 32;
export const INSTRUCTION_SET_DESCRIPTION_MAX = 1024;
/** The protocol sections a variant may replace but not remove: the compiler refuses a protocol without rules. */
const REQUIRED_FILES = Object.freeze(["protocols"]);
/**
 * Other sections a variant may replace but not remove, and why. A replacement keeps every
 * placeholder and every `excluded:` tool of the default section.
 */
const REQUIRED_SECTIONS = Object.freeze({
  "conversation:application-instructions": "an application chat's instructions render in it",
  "conversation:unavailable-tools": "it describes every tool a policy can exclude",
});

/** Every tool an `excluded:` condition of `paragraphs` names. */
const excludedTools = (paragraphs) =>
  new Set(paragraphs.flatMap(({ when }) => when.flatMap((condition) => condition.excluded ?? [])));
const VARIANT_SECTION_LINE = new RegExp(
  `^<!-- section: (${KEBAB}):(${SECTION_ID})((?:; [^;]+)*) -->$`,
  "u",
);
const ANCHOR_OPTION = new RegExp(`^(before|after): (${KEBAB}):(${SECTION_ID})$`, "u");

/**
 * What a section's paragraphs read from their render: the condition kinds (role, tool, topic,
 * excluded, flag), the flags and the placeholders.
 */
function vocabulary(paragraphs) {
  const kinds = new Set();
  const flags = new Set();
  const placeholders = new Set();
  for (const { when, text } of paragraphs) {
    for (const condition of when) {
      const kind = ["role", "tool", "topic", "excluded", "flag"].find((key) => key in condition);
      kinds.add(kind);
      if (kind === "flag") flags.add(condition.flag);
    }
    for (const [, name] of text.matchAll(PLACEHOLDER)) placeholders.add(name);
  }
  return { kinds, flags, placeholders };
}

/**
 * The default prompt an instruction set changes, from the prompt files (`{ fileName, markdown }[]`
 * of prompts/*.md, sorted, tool-groups.md and the shared files included): `fragments` maps each
 * fragment name to its paragraphs, `order` is {@link promptSectionOrder}, and `sections` maps each
 * prompt file section to its section line's options, exactly as written, and its paragraphs.
 * `topics` and `names` are the authorities the default checks read.
 */
export function promptDefaults(files, topics, names) {
  const fragments = [];
  const sections = new Map();
  let groups = [];
  for (const { fileName, markdown } of files) {
    const name = fileName.slice(0, -".md".length);
    const file = path.posix.join("packages/authoring-surface/prompts", fileName);
    if (!FRAGMENT_NAME.test(name)) refuse(file, 1, "fragment file names are lowercase kebab-case");
    checkGuidanceReferences(file, markdown, topics);
    checkNames(file, markdown, names);
    if (fileName === TOOL_GROUPS_FILE) {
      groups = parseToolGroups(file, markdown, names.tools);
      for (const tool of TOOLS_DECLARED_TOGETHER.flat())
        if (!names.tools.has(tool))
          refuse(file, 1, `"${tool}" of TOOLS_DECLARED_TOGETHER is not a tool`);
      continue;
    }
    const lines = markdown.split("\n");
    for (const { section, line, tools, paragraphs } of parseSections(file, markdown)) {
      if (tools !== undefined)
        refuse(file, line, `only ${TOOL_GROUPS_FILE} sections list tools: a tool group's members`);
      const fragment = section === null ? name : `${name}:${section}`;
      fragments.push({ name: fragment, paragraphs });
      sections.set(fragment, {
        options: section === null ? "" : SECTION_LINE.exec(lines[line - 1])[2],
        paragraphs,
      });
    }
  }
  return { fragments, groups, order: promptSectionOrder(fragments), sections, topics, names };
}

/**
 * Compile the instruction set `id` from its `prompt.md` (`markdown`) against {@link promptDefaults}:
 * `{ description, fragments, sectionOrder, changed, removed }`. `fragments` is the default table with
 * each changed section replaced or added and each removed one dropped; `sectionOrder` is the default
 * order ({@link promptSectionOrder}) with removals dropped and inserts placed beside their anchors; `changed` and `removed` are those sections.
 *
 * The file opens with a comment whose first line is the description. Then each section line
 * `<!-- section: <file>:<section>[; when: …][; markdown][; before|after: <file>:<section>] -->`,
 * alone between blank lines, changes one prompt file section: without `before:` or `after:` it
 * replaces the default section, or removes it when its body is empty, and repeats the default
 * section line's options exactly; with one it inserts a new section beside an anchor of the same
 * file and states its own options. Every refusal names `file` and the line.
 */
export function compileInstructionSet(
  id,
  markdown,
  defaults,
  file = `packages/authoring-surface/prompts/variants/${id}/prompt.md`,
  topics = defaults.topics,
) {
  if (!FRAGMENT_NAME.test(id) || id === DEFAULT_INSTRUCTION_SET_ID)
    refuse(file, 1, `instruction set id ${JSON.stringify(id)} is not a kebab-case variant name`);
  if (markdown.includes("\r")) refuse(file, 1, "line endings must be LF");
  if (!markdown.endsWith("\n")) refuse(file, 1, "file must end with a newline");
  const lines = markdown.slice(0, -1).split("\n");
  const close = lines.indexOf("-->");
  if (lines[0] !== "<!--" || close === -1 || close === 1 || lines[1].trim() === "")
    refuse(file, 1, "a variant opens with a <!-- --> comment whose first line is its description");
  const description = lines[1];
  if (description.length > INSTRUCTION_SET_DESCRIPTION_MAX)
    refuse(
      file,
      2,
      `a variant's description is at most ${String(INSTRUCTION_SET_DESCRIPTION_MAX)} characters`,
    );
  const grouped = asPromptFragmentError(() => optionGroupLine(file, lines, close + 1));

  const heads = [];
  for (let at = grouped === null ? close + 1 : grouped.line; at < lines.length; at++) {
    const line = lines[at];
    const opened = VARIANT_SECTION_LINE.exec(line);
    // Any other section line would open a second section inside the body, and its text would be lost.
    if (opened === null && line.startsWith("<!-- section:"))
      refuse(file, at + 1, "a variant's section line names its target as <file>:<section>");
    if (opened === null) {
      if (heads.length === 0 && line !== "")
        refuse(file, at + 1, "a variant has nothing but section changes after its comment");
      continue;
    }
    if (lines[at - 1] !== "")
      refuse(file, at + 1, "a section line stands alone; leave a blank line before it");
    heads.push({ at, target: opened[1], section: opened[2], options: opened[3] });
  }

  const changed = {};
  const removed = [];
  const inserted = new Map();
  const touched = new Map();
  const removedLines = new Map();
  const insertLines = new Map();
  heads.forEach((head, index) => {
    const lineNumber = head.at + 1;
    const name = `${head.target}:${head.section}`;
    const order = defaults.order[head.target];
    if (order === undefined)
      refuse(
        file,
        lineNumber,
        `${head.target}.md is not a prompt file a variant may change (${Object.keys(defaults.order).join(", ")})`,
      );
    const anchors = head.options.split("; ").filter((option) => ANCHOR_OPTION.test(option));
    const options = head.options
      .split("; ")
      .filter((option) => !ANCHOR_OPTION.test(option))
      .join("; ");
    if (anchors.length > 1)
      refuse(file, lineNumber, "a section is inserted before or after one anchor");
    const end = index + 1 < heads.length ? heads[index + 1].at : lines.length;
    const body = lines.slice(head.at + 1, end);
    if (touched.has(name)) refuse(file, lineNumber, `section ${name} is changed more than once`);
    touched.set(name, lineNumber);

    let reads;
    if (anchors.length === 1) {
      const [, side, anchorFile, anchorSection] = ANCHOR_OPTION.exec(anchors[0]);
      const anchor = `${anchorFile}:${anchorSection}`;
      if (anchorFile !== head.target)
        refuse(
          file,
          lineNumber,
          `an inserted section's anchor ${anchor} is not in ${head.target}.md`,
        );
      if (!Object.hasOwn(order, anchor))
        refuse(file, lineNumber, `anchor ${anchor} is not a section of ${head.target}.md`);
      if (Object.hasOwn(order, name))
        refuse(
          file,
          lineNumber,
          `${name} is a section of ${head.target}.md; an insert takes a new id`,
        );
      const key = `${side}:${anchor}`;
      if (inserted.has(key))
        refuse(file, lineNumber, `${anchor} already has a section inserted ${side} it`);
      inserted.set(key, name);
      insertLines.set(key, lineNumber);
      reads = defaults.sections.get(anchor);
    } else {
      const target = defaults.sections.get(name);
      if (target === undefined || !Object.hasOwn(order, name))
        refuse(file, lineNumber, `${name} is not a section of ${head.target}.md`);
      if (options !== target.options)
        refuse(
          file,
          lineNumber,
          `the section line repeats ${name}'s options exactly: ${JSON.stringify(target.options)}`,
        );
      reads = target;
    }

    if (body.every((line) => line === "")) {
      if (anchors.length === 1) refuse(file, lineNumber, `inserted section ${name} has no body`);
      if (REQUIRED_FILES.includes(head.target))
        refuse(file, lineNumber, `${name} cannot be removed: a protocol requires its rules`);
      if (Object.hasOwn(REQUIRED_SECTIONS, name))
        refuse(file, lineNumber, `${name} cannot be removed: ${REQUIRED_SECTIONS[name]}`);
      removed.push(name);
      removedLines.set(name, lineNumber);
      return;
    }
    // The section as a prompt file of its own, on the variant's line numbers.
    let last = end - 1;
    while (lines[last] === "") last--;
    const own = [
      ...lines.slice(0, head.at).map(() => ""),
      `<!-- section: ${head.section}${options} -->`,
      ...lines.slice(head.at + 1, last + 1),
    ];
    const text = `${own.join("\n")}\n`;
    checkGuidanceReferences(file, text, topics);
    checkNames(file, text, defaults.names);
    const parsed = parsePromptFile(file, text);
    if (parsed.length !== 1)
      refuse(file, lineNumber, `${name}'s body holds another section; each change is one section`);
    const [{ paragraphs }] = parsed;
    const allowed = vocabulary(reads.paragraphs);
    const used = vocabulary(paragraphs);
    for (const [what, values] of [
      ["condition kind", "kinds"],
      ["flag", "flags"],
      ["placeholder", "placeholders"],
    ])
      for (const value of used[values])
        if (!allowed[values].has(value))
          refuse(
            file,
            lineNumber,
            `${name} uses the ${what} ${value}, which ${anchors.length === 1 ? "its anchor" : "the section it replaces"} does not; its render supplies only ${[...allowed[values]].join(", ") || "none"}`,
          );
    if (anchors.length === 0 && Object.hasOwn(REQUIRED_SECTIONS, name)) {
      for (const placeholder of allowed.placeholders)
        if (!used.placeholders.has(placeholder))
          refuse(
            file,
            lineNumber,
            `${name} must keep {{${placeholder}}}: ${REQUIRED_SECTIONS[name]}`,
          );
      const kept = excludedTools(paragraphs);
      for (const tool of excludedTools(reads.paragraphs))
        if (!kept.has(tool))
          refuse(
            file,
            lineNumber,
            `${name} must keep an excluded:${tool} item: ${REQUIRED_SECTIONS[name]}`,
          );
    }
    changed[name] = paragraphs;
  });

  const option = {
    description,
    ...(grouped === null ? {} : { group: grouped.group, groupLine: grouped.line }),
    changed,
    removed,
    inserted: Object.fromEntries(inserted),
    changes: { touched, removed: removedLines, inserts: insertLines },
  };
  return { ...option, ...composeOptions(defaults, [option]) };
}

/**
 * The prompt of the options `options` (compiled by {@link compileInstructionSet}) applied in order
 * to {@link promptDefaults}: `{ fragments, sectionOrder }`. Each changed section replaces or adds
 * its fragment, each removed one drops it, and each insert renders beside its anchor. The options
 * conflict with none of each other ({@link checkOptionConflicts}), so the order changes nothing.
 * `prompt-fragments.gen.ts`'s `composeOptions` does the same at load.
 */
export function composeOptions(defaults, options) {
  const fragments = Object.fromEntries(defaults.fragments.map((f) => [f.name, f.paragraphs]));
  const inserted = {};
  const removed = new Set();
  for (const option of options) {
    Object.assign(fragments, option.changed);
    for (const name of option.removed) {
      delete fragments[name];
      removed.add(name);
    }
    Object.assign(inserted, option.inserted);
  }
  const sectionOrder = Object.fromEntries(
    Object.entries(defaults.order).map(([target, slots]) => [
      target,
      Object.fromEntries(
        Object.keys(slots).map((name) => [
          name,
          [
            ...(inserted[`before:${name}`] === undefined ? [] : [inserted[`before:${name}`]]),
            ...(removed.has(name) ? [] : [name]),
            ...(inserted[`after:${name}`] === undefined ? [] : [inserted[`after:${name}`]]),
          ],
        ]),
      ),
    ]),
  );
  return { fragments, sectionOrder };
}

const renderParagraphs = (paragraphs, indent) =>
  paragraphs.map(
    (paragraph) =>
      `${indent}{ when: [${paragraph.when.map(renderCondition).join(", ")}], text: ${JSON.stringify(paragraph.text)}${paragraph.include === undefined ? "" : `, include: ${JSON.stringify(paragraph.include)}`} },`,
  );

/** An option's `OPTION_CHANGES` entry: its changed sections, removed ones and inserts. */
function renderOptionChanges(id, option) {
  return [
    `  ${JSON.stringify(id)}: {`,
    "    changed: {",
    ...Object.entries(option.changed).flatMap(([name, paragraphs]) => [
      `      ${JSON.stringify(name)}: [`,
      ...renderParagraphs(paragraphs, "        "),
      "      ],",
    ]),
    "    },",
    `    removed: ${JSON.stringify(option.removed)},`,
    `    inserted: ${JSON.stringify(option.inserted)},`,
    "  },",
  ];
}

/**
 * Render the generated module from `{ name, paragraphs }[]`, sorted by file and in file order
 * within one, the tool groups of {@link parseToolGroups}, each instruction option of
 * {@link compileInstructionSet} by id, the option groups (`instruction-options.mjs`
 * `parseOptionGroups`) and the valid combinations (`optionCombinations`), each its sorted ids.
 */
export function renderPromptFragmentsModule(
  fragments,
  groups = [],
  options = new Map(),
  optionGroups = [],
  combinations = [[]],
) {
  if (options.size > INSTRUCTION_OPTIONS_MAX)
    throw new PromptFragmentError(
      `at most ${String(INSTRUCTION_OPTIONS_MAX)} instruction options; found ${String(options.size)}`,
    );
  const order = promptSectionOrder(fragments);
  return [
    "/**",
    " * GENERATED — DO NOT EDIT. Source: packages/authoring-surface/prompts/*.md.",
    " *   Regenerate:  node scripts/gen-prompt-fragments.mjs",
    " *   Check drift: node scripts/gen-prompt-fragments.mjs --check",
    " *",
    " * Each fragment is its paragraphs in file order; `renderPromptSections` selects them.",
    " */",
    'import type { PromptFragment } from "./prompt-fragment";',
    "",
    `export type PromptFragmentName = ${union(fragments.map((fragment) => fragment.name))};`,
    "",
    `export type PromptFlagName = ${union(PROMPT_FLAGS)};`,
    "",
    `export type PromptPlaceholderName = ${union(PROMPT_PLACEHOLDERS)};`,
    "",
    `export type ToolGroupId = ${groups.length === 0 ? "never" : union(groups.map((group) => group.id))};`,
    "",
    "/** prompts/tool-groups.md: each group's summary and member tools, in file order. */",
    "export const TOOL_GROUPS: readonly { readonly id: ToolGroupId; readonly summary: string; readonly tools: readonly string[] }[] = [",
    ...groups.map(
      (group) =>
        `  { id: ${JSON.stringify(group.id)}, summary: ${JSON.stringify(group.summary)}, tools: ${JSON.stringify(group.tools)} },`,
    ),
    "];",
    "",
    "/** Sets of tools always declared together; the first one's description defines the shapes the others name. */",
    `export const TOOLS_DECLARED_TOGETHER: readonly (readonly string[])[] = ${JSON.stringify(TOOLS_DECLARED_TOGETHER)};`,
    "",
    "export const PROMPT_FRAGMENTS: Readonly<Record<PromptFragmentName, PromptFragment>> = {",
    ...fragments.flatMap((fragment) => [
      `  ${JSON.stringify(fragment.name)}: [`,
      ...renderParagraphs(fragment.paragraphs, "    "),
      "  ],",
    ]),
    "};",
    "",
    `export type PromptFileName = ${Object.keys(order).length === 0 ? "never" : union(Object.keys(order))};`,
    "",
    "/**",
    " * An instruction set's section order: for each prompt file, each of its default sections in file",
    " * order, mapped to the sections rendered in its place (itself unless removed, and any section",
    " * inserted before or after it).",
    " */",
    "export type PromptSectionOrder = Readonly<Record<PromptFileName, Readonly<Record<string, readonly string[]>>>>;",
    "",
    "/** The default section order: each prompt file's sections in file order, each in its own place. */",
    "export const PROMPT_SECTION_ORDER: PromptSectionOrder = {",
    ...Object.entries(order).map(
      ([file, slots]) => `  ${JSON.stringify(file)}: ${JSON.stringify(slots)},`,
    ),
    "};",
    "",
    "/** An instruction set's fragments: an option's changed sections replace or add to the default's, and its removed ones are absent. */",
    "export type PromptFragmentTable = Readonly<Record<string, PromptFragment>>;",
    "",
    "/** One instruction option (prompts/variants/<id>/), as pickers list it; `group` names its pick-one group. */",
    "export interface InstructionOptionV1 {",
    "  readonly id: string;",
    "  readonly description: string;",
    "  readonly group?: string;",
    "}",
    "",
    "/** A pick-one group of options (prompts/variants/groups.md): its title and its empty choice's. */",
    "export interface InstructionOptionGroupV1 {",
    "  readonly id: string;",
    "  readonly title: string;",
    "  readonly none: { readonly title: string; readonly description: string };",
    "}",
    "",
    "/** Each instruction option, by id. */",
    `export const INSTRUCTION_OPTIONS: readonly InstructionOptionV1[] = ${JSON.stringify(
      [...options].map(([id, option]) => ({
        id,
        description: option.description,
        ...(option.group === undefined ? {} : { group: option.group }),
      })),
    )};`,
    "",
    "/** Each option group, in prompts/variants/groups.md order. */",
    `export const INSTRUCTION_OPTION_GROUPS: readonly InstructionOptionGroupV1[] = ${JSON.stringify(
      optionGroups.map(({ id, title, none }) => ({ id, title, none })),
    )};`,
    "",
    "/** One composed instruction set: its selection (option ids sorted), fragments and section order. */",
    "export interface ComposedInstructionSet {",
    "  readonly selection: readonly string[];",
    "  readonly fragments: PromptFragmentTable;",
    "  readonly sectionOrder: PromptSectionOrder;",
    "}",
    "",
    ...(options.size === 0
      ? []
      : [
          "/** Each option's changes: its changed sections, removed ones, and inserts by `<side>:<anchor>`. */",
          "const OPTION_CHANGES: Readonly<Record<string, { readonly changed: PromptFragmentTable; readonly removed: readonly string[]; readonly inserted: Readonly<Record<string, string>> }>> = {",
          ...[...options].flatMap(([id, option]) => renderOptionChanges(id, option)),
          "};",
          "",
          "/** The options of `selection`, which conflict with none of each other, applied to the default prompt. */",
          "function composeOptions(selection: readonly string[]): ComposedInstructionSet {",
          "  const fragments: Record<string, PromptFragment> = { ...PROMPT_FRAGMENTS };",
          "  const inserted: Record<string, string> = {};",
          "  const removed = new Set<string>();",
          "  for (const id of selection) {",
          "    const option = OPTION_CHANGES[id]!;",
          "    Object.assign(fragments, option.changed);",
          "    for (const name of option.removed) {",
          "      delete fragments[name];",
          "      removed.add(name);",
          "    }",
          "    Object.assign(inserted, option.inserted);",
          "  }",
          "  const place = (name: string): string[] => [",
          "    ...(inserted[`before:${name}`] === undefined ? [] : [inserted[`before:${name}`]!]),",
          "    ...(removed.has(name) ? [] : [name]),",
          "    ...(inserted[`after:${name}`] === undefined ? [] : [inserted[`after:${name}`]!]),",
          "  ];",
          "  const sectionOrder = Object.fromEntries(",
          "    Object.entries(PROMPT_SECTION_ORDER).map(([file, slots]) => [",
          "      file,",
          "      Object.fromEntries(Object.keys(slots).map((name) => [name, place(name)])),",
          "    ]),",
          "  ) as unknown as PromptSectionOrder;",
          "  return { selection, fragments, sectionOrder };",
          "}",
          "",
        ]),
    "/**",
    " * Each valid combination of options, composed: `default` (no option) first. The key, the ids joined",
    " * with `+`, is internal to the generated modules; `INSTRUCTION_SET_GUIDANCE` has the same keys.",
    " */",
    "export const INSTRUCTION_SETS: Readonly<Record<string, ComposedInstructionSet>> = {",
    ...combinations.map((selection) =>
      selection.length === 0
        ? `  ${JSON.stringify(combinationKey(selection))}: { selection: [], fragments: PROMPT_FRAGMENTS, sectionOrder: PROMPT_SECTION_ORDER },`
        : `  ${JSON.stringify(combinationKey(selection))}: composeOptions(${JSON.stringify(selection)}),`,
    ),
    "};",
    "",
  ].join("\n");
}

/** Each `guidance/<topic>.md`'s text, by topic. */
function readGuidanceSources() {
  return new Map(
    fs
      .readdirSync(GUIDANCE_DIR)
      .filter((name) => name.endsWith(".md"))
      .sort()
      .map((fileName) => [
        fileName.slice(0, -".md".length),
        fs.readFileSync(path.join(GUIDANCE_DIR, fileName), "utf8"),
      ]),
  );
}

/** A guidance topic's section headings: its `## ` lines. */
const headingsOf = (markdown) =>
  Object.freeze(
    markdown
      .split("\n")
      .filter((line) => line.startsWith("## "))
      .map((line) => line.slice("## ".length)),
  );

/** Each served guidance topic's section headings: `guidance/<topic>.md`'s `## ` lines, and the code-built topics'. */
export function readGuidanceTopics() {
  const topics = new Map(Object.entries(CODE_TOPIC_SECTIONS));
  for (const [topic, markdown] of readGuidanceSources()) topics.set(topic, headingsOf(markdown));
  return topics;
}

/**
 * `topics` ({@link readGuidanceTopics}) as the option directories `directories` serve them together:
 * a topic their `guidance/<topic>.md` files change has the changed topic's headings
 * (`guidance-variant.mjs`), each directory's changes applied in order.
 */
export function variantGuidanceTopics(directories, topics) {
  const sources = readGuidanceSources();
  const changes = directories.flatMap((directory) =>
    readVariantGuidance(directory, [...sources.keys()], repoRoot),
  );
  if (changes.length === 0) return topics;
  const changed = new Map(topics);
  const merged = new Map();
  for (const { topic, file, markdown } of changes) {
    merged.set(
      topic,
      applyGuidanceVariant(topic, merged.get(topic) ?? sources.get(topic), markdown, file),
    );
    changed.set(topic, headingsOf(merged.get(topic)));
  }
  return changed;
}

const TOPIC_MENTION = /\b[Tt]opic ([a-z][a-z0-9]*(?:-[a-z0-9]+)*)/gu;
const SECTION_WORD = /\bsections?:? /gu;

/** The quoted names of a section reference starting at `at` (an opening quote), each with its offset. */
function quotedNames(text, at) {
  const names = [];
  let index = at;
  for (;;) {
    const close = text.indexOf('"', index + 1);
    if (close === -1) return names;
    names.push({ name: text.slice(index + 1, close), offset: index });
    index = close + 1;
    if (text.startsWith(" (", index)) {
      let depth = 0;
      for (let cursor = index + 1; cursor < text.length; cursor += 1) {
        if (text[cursor] === "(") depth += 1;
        else if (text[cursor] === ")" && --depth === 0) {
          index = cursor + 1;
          break;
        }
      }
    }
    const next = /^(?:, and |, | and | or )"/u.exec(text.slice(index));
    if (next === null) return names;
    index += next[0].length - 1;
  }
}

/**
 * Every guidance section a prompt file names exists: a name follows `section` or `sections` in
 * double quotes, belongs to the latest `topic <name>` before it (in its paragraph, or carried from
 * an earlier paragraph of the same section, as a list's lead), and matches a heading of that topic
 * exactly or as a prefix, as serving does. A capitalized name after `section` without quotes, a
 * name with no topic before it, or one its topic lacks refuses with the file and line. An include
 * line names a topic of `topics` built from `guidance/*.md` (not the catalog, which is composed at
 * runtime) and, optionally, one of its headings exactly. Returns how many names it checked.
 */
export function checkGuidanceReferences(file, markdown, topics) {
  const lines = markdown.split("\n");
  let topic;
  let inComment = false;
  let block = [];
  let checked = 0;
  const flush = () => {
    if (block.length === 0) return;
    const text = block.map(({ line }) => line).join(" ");
    const lineAt = (offset) => {
      let consumed = 0;
      for (const { line, number } of block) {
        consumed += line.length + 1;
        if (offset < consumed) return number;
      }
      return block.at(-1).number;
    };
    const mentions = [...text.matchAll(TOPIC_MENTION)].filter((match) => topics.has(match[1]));
    for (const match of text.matchAll(SECTION_WORD)) {
      const at = match.index + match[0].length;
      const before = mentions.filter((mention) => mention.index < match.index).at(-1);
      const owner = before?.[1] ?? topic;
      if (text[at] !== '"') {
        if (/[A-Z]/u.test(text[at] ?? ""))
          refuse(
            file,
            lineAt(at),
            `a guidance section name goes in double quotes after "${match[0].trim()}"`,
          );
        continue;
      }
      for (const { name, offset } of quotedNames(text, at)) {
        if (owner === undefined)
          refuse(
            file,
            lineAt(offset),
            `section "${name}" names no topic: write topic <name> before it`,
          );
        const headings = topics.get(owner);
        if (!headings.some((heading) => heading === name || heading.startsWith(name)))
          refuse(file, lineAt(offset), `topic ${owner} has no section "${name}"`);
        checked += 1;
      }
    }
    if (mentions.length > 0) topic = mentions.at(-1)[1];
    block = [];
  };
  lines.forEach((line, index) => {
    const number = index + 1;
    if (inComment) {
      if (line === "-->") inComment = false;
      return;
    }
    if (line === "<!--") {
      inComment = true;
      return;
    }
    if (SECTION_LINE.test(line)) {
      flush();
      topic = undefined;
      return;
    }
    if (line === "") return flush();
    if (CONDITION_LINE.test(line)) return;
    const include = INCLUDE_LINE.exec(line);
    if (include !== null) {
      const [, name, section] = include;
      if (Object.hasOwn(CODE_TOPIC_SECTIONS, name))
        refuse(
          file,
          number,
          `topic ${name} is composed from runtime knowledge; it cannot be included`,
        );
      if (!topics.has(name))
        refuse(file, number, `${name} is not a guidance topic (${[...topics.keys()].join(", ")})`);
      if (section !== undefined && !topics.get(name).includes(section))
        refuse(file, number, `topic ${name} has no section "${section}"`);
      checked += 1;
      return;
    }
    block.push({ line: line.trim(), number });
  });
  flush();
  return checked;
}

/**
 * Every tool and diagnostic a prompt file names exists (`model-text-names.mjs`): a snake_case word,
 * and a `tool:` or `excluded:` condition, names a tool; a `KST_` code name is a registry code.
 * Refuses with the file and line; the documentation comment is not checked.
 */
export function checkNames(file, markdown, authorities) {
  let inComment = false;
  markdown.split("\n").forEach((line, index) => {
    const number = index + 1;
    if (inComment) {
      if (line === "-->") inComment = false;
      return;
    }
    if (line === "<!--") {
      inComment = true;
      return;
    }
    if (SECTION_LINE.test(line)) return;
    const condition = CONDITION_LINE.exec(line);
    const names = condition
      ? condition[1].split(", ").flatMap((atom) => {
          const tool = TOOL_CONDITION.exec(atom)?.[2];
          if (tool !== undefined) return [tool];
          return EXCLUDED_CONDITION.exec(atom)?.[1].split("|") ?? [];
        })
      : proseNames(line);
    const [problem] = nameProblems(line, names, authorities);
    if (problem !== undefined) refuse(file, number, problem);
  });
}

/** {@link promptDefaults} of prompts/*.md. */
export function readPromptDefaults() {
  const files = fs
    .readdirSync(SRC_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== AUTHOR_GUIDE)
    .map((entry) => entry.name)
    .sort()
    .map((fileName) => ({
      fileName,
      markdown: fs.readFileSync(path.join(SRC_DIR, fileName), "utf8"),
    }));
  return promptDefaults(files, readGuidanceTopics(), readNameAuthorities());
}

/**
 * The default fragments and tool groups, each instruction option of prompts/variants/<id>/prompt.md
 * by id, the option groups of prompts/variants/groups.md and every valid combination. Refuses a
 * group no option or an undeclared group, a conflict between two options that combine, and a
 * combination whose options name a guidance section its composed guidance lacks.
 */
function readFragments() {
  const defaults = readPromptDefaults();
  const options = new Map();
  const directory = path.join(SRC_DIR, VARIANTS_DIR);
  const ids = fs.existsSync(directory)
    ? fs
        .readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    : [];
  const sources = new Map();
  for (const id of ids) {
    const source = path.join(directory, id, VARIANT_PROMPT);
    const file = path.relative(repoRoot, source).split(path.sep).join("/");
    if (!fs.existsSync(source)) refuse(file, 1, "a variant directory holds its prompt.md");
    const markdown = fs.readFileSync(source, "utf8");
    sources.set(id, { file, markdown, directory: path.join(directory, id) });
    const topics = variantGuidanceTopics([path.join(directory, id)], defaults.topics);
    options.set(id, compileInstructionSet(id, markdown, defaults, file, topics));
  }
  const listed = [...options].map(([id, option]) => ({
    id,
    ...option,
    file: sources.get(id).file,
  }));
  const { optionGroups, combinations } = asPromptFragmentError(() => {
    const declared = readOptionGroups(directory, repoRoot);
    checkOptionGroups(listed, declared, `${PROMPT_DIR}/${VARIANTS_DIR}/${OPTION_GROUPS_FILE}`);
    checkOptionConflicts(listed);
    return { optionGroups: declared, combinations: optionCombinations(listed) };
  });
  // An option's prompt names the guidance it composes with: recheck each against the guidance of
  // every combination that changes some guidance.
  for (const selection of combinations) {
    if (selection.length < 2) continue;
    const topics = variantGuidanceTopics(
      selection.map((id) => sources.get(id).directory),
      defaults.topics,
    );
    if (topics === defaults.topics) continue;
    for (const id of selection) {
      const { file, markdown } = sources.get(id);
      compileInstructionSet(id, markdown, defaults, file, topics);
    }
  }
  return {
    fragments: defaults.fragments,
    groups: defaults.groups,
    options,
    optionGroups,
    combinations,
  };
}

/** The generated module's checkout-relative path. */
export const PROMPT_FRAGMENTS_MODULE = path.relative(repoRoot, OUT).split(path.sep).join("/");

/**
 * Regenerate the module from prompts/*.md: true when it was written, false when it was current.
 * Throws a `PromptFragmentError` naming the file and line of a malformed prompt file.
 */
export function generatePromptFragments() {
  const { fragments, groups, options, optionGroups, combinations } = readFragments();
  return writeFileIfChanged(
    OUT,
    renderPromptFragmentsModule(fragments, groups, options, optionGroups, combinations),
  );
}

function main() {
  const check = process.argv.includes("--check");
  try {
    if (!check) {
      if (generatePromptFragments())
        console.log(`gen-prompt-fragments: wrote ${PROMPT_FRAGMENTS_MODULE}`);
      return 0;
    }
    const { fragments, groups, options, optionGroups, combinations } = readFragments();
    const output = renderPromptFragmentsModule(
      fragments,
      groups,
      options,
      optionGroups,
      combinations,
    );
    if (fs.existsSync(OUT) && fs.readFileSync(OUT, "utf8") === output) return 0;
    console.error(
      `gen-prompt-fragments: ${PROMPT_FRAGMENTS_MODULE} is stale; run node scripts/gen-prompt-fragments.mjs`,
    );
    return 1;
  } catch (error) {
    if (!(error instanceof PromptFragmentError || error instanceof GuidanceVariantError))
      throw error;
    console.error(`gen-prompt-fragments: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
