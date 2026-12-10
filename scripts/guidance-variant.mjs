/**
 * guidance-variant.mjs — apply an instruction set's guidance changes to one guidance topic.
 *
 * A variant's `prompts/variants/<id>/guidance/<topic>.md` holds `## ` sections of topic `<topic>`,
 * in the topic file's own format:
 *
 * - a section whose heading the default topic has replaces that section;
 * - a section with an empty body removes it;
 * - a new heading names where it goes on the line after it, `<!-- after: <Heading> -->` or
 *   `<!-- before: <Heading> -->`, with an existing heading.
 *
 * Topics are fixed: a variant changes sections of an existing topic and adds none, and cannot change
 * the catalog topic, which is composed from runtime knowledge. `scripts/gen-guidance.mjs` serves the
 * merged topic; `scripts/gen-prompt-fragments.mjs` checks a variant's prompt against its headings.
 * Every refusal names the variant file and line.
 */
import fs from "node:fs";
import path from "node:path";

/** The topic served from runtime knowledge (`guidance-serving.ts`), which no variant changes. */
export const RUNTIME_TOPIC = "catalog";
/** A variant's guidance directory, beside its `prompt.md`. */
export const VARIANT_GUIDANCE_DIR = "guidance";

const HEADING = /^##\s+(.+?)\s*$/u;
const ANCHOR = /^<!-- (before|after): (.+) -->$/u;
/** A section's servability marker (`gen-guidance.mjs`): its section is served only where it holds. */
const SECTION_CAPABILITY = /^<!-- capability: .+ -->$/u;

export class GuidanceVariantError extends Error {}

function refuse(file, lineNumber, message) {
  throw new GuidanceVariantError(`${file}:${String(lineNumber)}: ${message}`);
}

/** `markdown`'s lines (its final newline dropped), each with whether it is inside a ``` fence. */
function lines(markdown) {
  const all = markdown.endsWith("\n") ? markdown.slice(0, -1).split("\n") : markdown.split("\n");
  let fenced = false;
  return all.map((text) => {
    const fence = text.startsWith("```");
    const row = { text, heading: fenced || fence ? null : (HEADING.exec(text)?.[1] ?? null) };
    if (fence) fenced = !fenced;
    return row;
  });
}

/** `markdown` split at its `## ` headings: the lines before the first, then each section's lines. */
function sections(markdown) {
  const preamble = [];
  const found = [];
  lines(markdown).forEach((row, index) => {
    if (row.heading !== null) found.push({ heading: row.heading, line: index + 1, lines: [] });
    (found.at(-1)?.lines ?? preamble).push(row.text);
  });
  return { preamble, sections: found };
}

/**
 * Topic `topic`'s default `markdown` with the changes of variant file `file` (`variant`, its
 * text) applied: each default section is kept as written, replaced, or dropped, and each insert is
 * placed beside its anchor, one blank line from its neighbours.
 */
export function applyGuidanceVariant(topic, markdown, variant, file) {
  if (variant.includes("\r")) refuse(file, 1, "line endings must be LF");
  if (!variant.endsWith("\n")) refuse(file, 1, "file must end with a newline");
  const base = sections(markdown);
  const known = new Set(base.sections.map((section) => section.heading));
  const gates = new Map(
    base.sections.map((section) => [
      section.heading,
      section.lines.filter((text) => SECTION_CAPABILITY.test(text)),
    ]),
  );
  const changes = sections(variant);
  const stray = changes.preamble.findIndex((line) => line !== "");
  if (stray !== -1)
    refuse(
      file,
      stray + 1,
      "a variant topic file holds only `## ` sections; this line precedes the first",
    );
  if (changes.sections.length === 0)
    refuse(file, 1, "a variant topic file changes at least one section");

  const replaced = new Map();
  const removed = new Set();
  const inserted = new Map();
  const touched = new Set();
  for (const change of changes.sections) {
    const { heading, line } = change;
    if (touched.has(heading)) refuse(file, line, `section "${heading}" is changed more than once`);
    touched.add(heading);
    const anchor = ANCHOR.exec(change.lines[1] ?? "");
    const body = change.lines.slice(anchor === null ? 1 : 2);
    let last = body.length;
    while (last > 0 && body[last - 1] === "") last--;
    const text = [change.lines[0], ...body.slice(0, last)];
    if (anchor === null) {
      if (!known.has(heading))
        refuse(
          file,
          line,
          `topic ${topic} has no section "${heading}"; a new section names its place on the next line: <!-- after: <Heading> --> or <!-- before: <Heading> -->`,
        );
      if (last === 0) {
        removed.add(heading);
        continue;
      }
      // A replacement keeps its target's gate: without the line it would serve every deployment.
      for (const gate of gates.get(heading))
        if (!text.includes(gate))
          refuse(
            file,
            line,
            `section "${heading}" is served only where ${gate} holds; its replacement states the same line`,
          );
      replaced.set(heading, text);
      continue;
    }
    const [, side, target] = anchor;
    if (known.has(heading))
      refuse(
        file,
        line,
        `topic ${topic} already has a section "${heading}"; an insert takes a new heading`,
      );
    if (!known.has(target))
      refuse(file, line + 1, `topic ${topic} has no section "${target}" to insert ${side}`);
    if (last === 0) refuse(file, line, `inserted section "${heading}" has no body`);
    const key = `${side}:${target}`;
    if (inserted.has(key))
      refuse(file, line + 1, `section "${target}" already has a section inserted ${side} it`);
    inserted.set(key, text);
  }

  const chunks = [base.preamble];
  for (const section of base.sections) {
    const before = inserted.get(`before:${section.heading}`);
    if (before !== undefined) chunks.push(before);
    if (replaced.has(section.heading)) chunks.push(replaced.get(section.heading));
    else if (!removed.has(section.heading)) chunks.push(section.lines);
    const after = inserted.get(`after:${section.heading}`);
    if (after !== undefined) chunks.push(after);
  }
  // A default section keeps its own trailing blank line; a variant section gets one before the next.
  const out = [];
  for (const chunk of chunks) {
    if (chunk.length === 0) continue;
    if (out.length > 0 && out.at(-1) !== "") out.push("");
    out.push(...chunk);
  }
  while (out.at(-1) === "") out.pop();
  return `${out.join("\n")}\n`;
}

/**
 * What `variant` (an option's `guidance/<topic>.md`) changes, as the option conflict check
 * (`instruction-options.mjs`) reads it: `{ touched, removed, inserts }`, each a map to the heading's
 * line. A section is named `<topic> "<Heading>"`; an insert key is `<side>:<section>`.
 * {@link applyGuidanceVariant} refuses whatever is malformed.
 */
export function guidanceChangeTargets(topic, variant) {
  const name = (heading) => `${topic} "${heading}"`;
  const targets = { touched: new Map(), removed: new Map(), inserts: new Map() };
  for (const { heading, line, lines: text } of sections(variant).sections) {
    targets.touched.set(name(heading), line);
    const anchor = ANCHOR.exec(text[1] ?? "");
    if (anchor !== null) targets.inserts.set(`${anchor[1]}:${name(anchor[2])}`, line);
    else if (text.slice(1).every((row) => row === "")) targets.removed.set(name(heading), line);
  }
  return targets;
}

/**
 * The guidance changes of the variant directory `directory`: its `guidance/<topic>.md` files as
 * `{ topic, file, markdown }`, sorted by topic, `file` relative to `root`. Refuses a file naming no
 * topic of `topics` and the catalog topic.
 */
export function readVariantGuidance(directory, topics, root) {
  const guidance = path.join(directory, VARIANT_GUIDANCE_DIR);
  if (!fs.existsSync(guidance)) return [];
  return fs
    .readdirSync(guidance, { withFileTypes: true })
    .map((entry) => {
      const file = path.relative(root, path.join(guidance, entry.name)).split(path.sep).join("/");
      if (!entry.isFile() || !entry.name.endsWith(".md"))
        refuse(file, 1, "a variant's guidance directory holds only <topic>.md files");
      const topic = entry.name.slice(0, -".md".length);
      if (topic === RUNTIME_TOPIC)
        refuse(
          file,
          1,
          "the catalog topic is composed from runtime knowledge; a variant cannot change it",
        );
      if (!topics.includes(topic))
        refuse(
          file,
          1,
          `${topic} is not a guidance topic (${topics.join(", ")}); a variant adds no topic`,
        );
      return { topic, file, markdown: fs.readFileSync(path.join(guidance, entry.name), "utf8") };
    })
    .sort((left, right) => (left.topic < right.topic ? -1 : 1));
}
