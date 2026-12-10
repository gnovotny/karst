/**
 * instruction-options.mjs — what both instruction generators share about the instruction options
 * under `packages/authoring-surface/prompts/variants/`: their pick-one groups (`groups.md`), an
 * option's group line, the conflict rule between two options, and the valid combinations.
 *
 * An option is a directory `variants/<id>/`; its `prompt.md` may name its group with one line,
 * `<!-- group: <id> -->`, alone after its opening comment. `variants/groups.md` declares each group:
 * a `## <id>` heading, then the lines `title: <text>`, `none: <text>` and `none-description: <text>`
 * (the group's empty choice). A valid combination takes at most one option of each group and any
 * subset of the ungrouped options; its selection is its option ids sorted, and its key (internal to
 * the generated modules) is those ids joined with `+`, `default` for the empty one.
 *
 * Two options outside a shared group conflict when both change one section, insert on one side of
 * one anchor, or one inserts beside a section the other removes. `scripts/gen-prompt-fragments.mjs`
 * checks the prompt sections and `scripts/gen-guidance.mjs` each guidance topic's `## ` sections.
 */
import fs from "node:fs";
import path from "node:path";

/** `variants/groups.md`: the option groups. */
export const OPTION_GROUPS_FILE = "groups.md";
/** The most valid combinations the generators compose. */
export const INSTRUCTION_COMBINATIONS_MAX = 256;
/** The key of the empty selection, the default prompt. */
export const DEFAULT_COMBINATION_KEY = "default";

const KEBAB = "[a-z][a-z0-9]*(?:-[a-z0-9]+)*";
const GROUP_LINE = new RegExp(`^<!-- group: (${KEBAB}) -->$`, "u");
const GROUP_HEADING = new RegExp(`^## (${KEBAB})$`, "u");
const GROUP_FIELDS = Object.freeze(["title", "none", "none-description"]);
/** At most as long as an option's description (`INSTRUCTION_SET_DESCRIPTION_MAX`). */
const GROUP_TEXT_MAX = 1024;

export class InstructionOptionError extends Error {}

function refuse(file, lineNumber, message) {
  throw new InstructionOptionError(`${file}:${String(lineNumber)}: ${message}`);
}

/** A combination's key: its sorted ids joined with `+`, or `default` when empty. */
export const combinationKey = (selection) =>
  selection.length === 0 ? DEFAULT_COMBINATION_KEY : selection.join("+");

/**
 * The group line of an option's `prompt.md` (`lines`, its lines), searched from line index `from`
 * (the line after its opening comment): `{ group, line }`, `line` 1-based, or null without one. The
 * line is the first non-blank line there, standing alone.
 */
export function optionGroupLine(file, lines, from) {
  let at = from;
  while (at < lines.length && lines[at] === "") at++;
  const matched = GROUP_LINE.exec(lines[at] ?? "");
  if (matched === null) {
    if ((lines[at] ?? "").startsWith("<!-- group:"))
      refuse(file, at + 1, "a group line is `<!-- group: <id> -->`, the id in kebab-case");
    return null;
  }
  if ((lines[at + 1] ?? "") !== "")
    refuse(file, at + 2, "a group line stands alone; leave a blank line after it");
  return { group: matched[1], line: at + 1 };
}

/**
 * Parse `groups.md`: `{ id, title, none: { title, description }, line }[]`, in file order. Each group
 * is a `## <id>` heading followed by its three `<field>: <text>` lines; the file may open with one
 * `<!--` … `-->` comment. Refuses, naming the file and line, anything else.
 */
export function parseOptionGroups(file, markdown) {
  if (!markdown.endsWith("\n")) refuse(file, 1, "file must end with a newline");
  const lines = markdown.slice(0, -1).split("\n");
  let at = 0;
  if (lines[0] === "<!--") {
    at = lines.indexOf("-->");
    if (at === -1) refuse(file, 1, "the opening comment is not closed by a `-->` line");
    at++;
  }
  const groups = [];
  for (; at < lines.length; at++) {
    const line = lines[at];
    if (line === "") continue;
    const heading = GROUP_HEADING.exec(line);
    if (heading === null)
      refuse(file, at + 1, "a group opens with `## <id>`, the id in kebab-case");
    if (groups.some((group) => group.id === heading[1]))
      refuse(file, at + 1, `group ${heading[1]} is declared twice`);
    const fields = {};
    for (const [index, field] of GROUP_FIELDS.entries()) {
      const number = at + index + 3;
      const text = lines[at + index + 2];
      if (
        (index === 0 && lines[at + 1] !== "") ||
        text === undefined ||
        !text.startsWith(`${field}: `)
      )
        refuse(
          file,
          number,
          `group ${heading[1]} lists, after a blank line, ${GROUP_FIELDS.map((name) => `\`${name}: <text>\``).join(", ")}, one per line`,
        );
      const value = text.slice(field.length + 2);
      if (value.trim() !== value || value === "" || value.length > GROUP_TEXT_MAX)
        refuse(
          file,
          number,
          `${field} is text of 1 to ${String(GROUP_TEXT_MAX)} characters without surrounding spaces`,
        );
      fields[field] = value;
    }
    groups.push({
      id: heading[1],
      title: fields.title,
      none: { title: fields.none, description: fields["none-description"] },
      line: at + 1,
    });
    at += GROUP_FIELDS.length + 1;
  }
  return groups;
}

/** {@link parseOptionGroups} of `directory`'s `groups.md`; none when it has no such file. */
export function readOptionGroups(directory, root) {
  const source = path.join(directory, OPTION_GROUPS_FILE);
  if (!fs.existsSync(source)) return [];
  const file = path.relative(root, source).split(path.sep).join("/");
  return parseOptionGroups(file, fs.readFileSync(source, "utf8"));
}

/**
 * Hold `options` (`{ id, group?, file, groupLine? }[]`) to `groups` ({@link parseOptionGroups}): an
 * option names a declared group, and every declared group has an option.
 */
export function checkOptionGroups(options, groups, groupsFile) {
  for (const option of options)
    if (option.group !== undefined && !groups.some((group) => group.id === option.group))
      refuse(
        option.file,
        option.groupLine ?? 1,
        `group ${option.group} is not declared in ${groupsFile}`,
      );
  for (const group of groups)
    if (!options.some((option) => option.group === group.id))
      refuse(
        groupsFile,
        group.line,
        `group ${group.id} has no option; remove it or name it in one`,
      );
}

/**
 * Every valid combination of `options` (`{ id, group? }[]`), each its ids sorted: at most one option
 * per group, any subset of the ungrouped. The empty one first, then by key. Refuses more than
 * {@link INSTRUCTION_COMBINATIONS_MAX}.
 */
export function optionCombinations(options) {
  const choices = new Map();
  for (const option of options) {
    const key = option.group === undefined ? `option:${option.id}` : `group:${option.group}`;
    if (!choices.has(key)) choices.set(key, [null]);
    choices.get(key).push(option.id);
  }
  const count = [...choices.values()].reduce((total, list) => total * list.length, 1);
  if (count > INSTRUCTION_COMBINATIONS_MAX)
    throw new InstructionOptionError(
      `the instruction options make ${String(count)} combinations; at most ${String(INSTRUCTION_COMBINATIONS_MAX)} are composed (group options that never combine)`,
    );
  let selections = [[]];
  for (const list of choices.values())
    selections = selections.flatMap((selection) =>
      list.map((id) => (id === null ? selection : [...selection, id])),
    );
  return selections
    .map((selection) => selection.slice().sort())
    .sort((left, right) =>
      left.length === 0
        ? -1
        : right.length === 0
          ? 1
          : combinationKey(left) < combinationKey(right)
            ? -1
            : 1,
    );
}

/**
 * Refuse the first conflict between two of `options` outside a shared group. Each is
 * `{ id, group?, file, changes }`, `changes` being `{ touched, removed, inserts }`: `touched` maps each
 * section it replaces, removes or adds to its line, `removed` each section it removes, `inserts`
 * each `<side>:<anchor>` it inserts at. `what` names a section in the message.
 */
export function checkOptionConflicts(options, what = (name) => `section ${name}`) {
  for (const [index, left] of options.entries()) {
    for (const right of options.slice(index + 1)) {
      if (left.group !== undefined && left.group === right.group) continue;
      const clash = (name, line, otherLine, verb) =>
        refuse(
          right.file,
          line,
          `${what(name)} is ${verb} by both ${right.file} and ${left.file}:${String(otherLine)}; options that combine change different sections (or put both in one group)`,
        );
      for (const [name, line] of right.changes.touched) {
        const other = left.changes.touched.get(name);
        if (other !== undefined) clash(name, line, other, "changed");
      }
      for (const [key, line] of right.changes.inserts) {
        const other = left.changes.inserts.get(key);
        if (other !== undefined)
          clash(
            key.slice(key.indexOf(":") + 1),
            line,
            other,
            `inserted ${key.slice(0, key.indexOf(":"))}`,
          );
      }
      for (const [first, second] of [
        [left, right],
        [right, left],
      ])
        for (const [key, line] of first.changes.inserts) {
          const anchor = key.slice(key.indexOf(":") + 1);
          const removed = second.changes.removed.get(anchor);
          if (removed !== undefined)
            refuse(
              first.file,
              line,
              `${what(anchor)} has a section inserted beside it here and is removed by ${second.file}:${String(removed)}; options that combine change different sections (or put both in one group)`,
            );
        }
    }
  }
}
