/**
 * System-prompt fragments authored as Markdown under `packages/authoring-surface/prompts/` and
 * compiled into `prompt-fragments.gen.ts` by `scripts/gen-prompt-fragments.mjs`: each paragraph is
 * one prompt block, included when all its conditions hold; blocks are one blank line apart, except
 * that adjacent list paragraphs are one list, one item per line.
 */
import type { AgentPromptRoleV1 } from "./agent-prompt-fragments";
import {
  PROMPT_FRAGMENTS,
  TOOL_GROUPS,
  type PromptFlagName,
  type PromptFragmentName,
  type PromptFileName,
  type PromptFragmentTable,
  type PromptPlaceholderName,
  type PromptSectionOrder,
} from "./prompt-fragments.gen";

/** Prompt blocks (fragment paragraphs and prompt sections) are one blank line apart. */
export const PROMPT_BLOCK_SEPARATOR = "\n\n";

/** A paragraph's condition: the prompt role, a roster tool, a served topic, an exclusion or a flag. */
type PromptConditionV1 =
  | { readonly role: AgentPromptRoleV1 }
  | { readonly tool: string; readonly present: boolean }
  | { readonly topic: string; readonly present: boolean }
  | { readonly excluded: readonly string[] }
  | { readonly flag: PromptFlagName; readonly present: boolean };

/** What an include line pastes: a guidance topic's section, or every section of the topic. */
export interface PromptIncludeV1 {
  readonly topic: string;
  readonly section?: string;
}

/**
 * A fragment paragraph. An include paragraph's `text` is the guidance it names, which the
 * instruction set registry fills from the set's guidance; it is pasted as is, never filled.
 */
export interface PromptParagraphV1 {
  readonly when: readonly PromptConditionV1[];
  readonly text: string;
  readonly include?: PromptIncludeV1;
}

export type PromptFragment = readonly PromptParagraphV1[];

/**
 * What a fragment's conditions read: the role, the composed roster's tool names, the flags, and,
 * where a fragment names them, the served guidance topics and the policy's excluded tools. A
 * condition naming a flag, `tools`, `topics` or `excluded` the context lacks refuses at render.
 */
export interface PromptFragmentContextV1 {
  readonly role: AgentPromptRoleV1;
  readonly tools?: ReadonlySet<string>;
  readonly flags: Readonly<Partial<Record<PromptFlagName, boolean>>>;
  readonly topics?: ReadonlySet<string>;
  readonly excluded?: ReadonlySet<string>;
}

const HISTORY_TOOLS = ["read_history", "update_history", "view_revision", "restore_revision"];

/**
 * The context of one composition: `tools` is its composed roster, `projectSource` whether the
 * conversation may use the project target, `planTool` whether its client declares `update_plan`
 * (Pi, for the project role: `planToolGrantedV1`, which imports this module, is the default). Every
 * flag a fragment can name is defined here.
 */
export function promptFragmentContextV1(
  role: AgentPromptRoleV1,
  tools: ReadonlySet<string>,
  projectSource: boolean,
  planTool: boolean = role === "project",
): PromptFragmentContextV1 {
  const has = (name: string) => tools.has(name);
  // A grouped tool brings load_tools, and a Pi project conversation update_plan: the bridge
  // declares both beside the granted tools.
  const grouped = TOOL_GROUPS.some((group) => group.tools.some(has));
  const helpers = [...(grouped ? ["load_tools"] : []), ...(planTool ? ["update_plan"] : [])];
  return {
    role,
    tools: helpers.length === 0 ? tools : new Set([...tools, ...helpers]),
    flags: {
      // Any history tool selects the whole history contract: the compiler's tool-reference check
      // refuses a partial roster rather than teaching absent operations.
      history: HISTORY_TOOLS.some(has),
      // A partial program roster refuses the same way.
      programs: has("read_programs") || has("restore_program"),
      projectSource,
      // Only a source edit tool creates a program; bash edits existing source.
      sourceEdit: has("apply_patch") || has("source_edit"),
      // The source-target surface is the one working-draft surface.
      sourceTarget: has("recover_write"),
    },
  };
}

function supplied<T>(name: string, what: string, value: T | undefined): T {
  if (value === undefined)
    throw new TypeError(`prompt fragment ${name} reads ${what}, which its caller does not supply`);
  return value;
}

function holds(
  name: string,
  condition: PromptConditionV1,
  context: PromptFragmentContextV1,
): boolean {
  if ("role" in condition) return condition.role === context.role;
  if ("tool" in condition)
    return (
      supplied(name, "the tool roster", context.tools).has(condition.tool) === condition.present
    );
  if ("topic" in condition)
    return supplied(name, "topics", context.topics).has(condition.topic) === condition.present;
  if ("excluded" in condition) {
    const excluded = supplied(name, "excluded", context.excluded);
    return condition.excluded.some((tool) => excluded.has(tool));
  }
  return (
    supplied(name, `the flag ${condition.flag}`, context.flags[condition.flag]) ===
    condition.present
  );
}

/** Selected paragraphs, one blank line apart; adjacent list paragraphs one newline apart. */
function joinParagraphs(texts: readonly string[]): string {
  return texts.reduce(
    (joined, text, index) =>
      index === 0
        ? text
        : `${joined}${text.startsWith("- ") && texts[index - 1]!.startsWith("- ") ? "\n" : PROMPT_BLOCK_SEPARATOR}${text}`,
    "",
  );
}

function fill(
  name: string,
  text: string,
  values: Readonly<Partial<Record<PromptPlaceholderName, string>>>,
): string {
  // A function replacement inserts each value as is: `$` in it is literal, and it is not rescanned.
  return text.replace(PLACEHOLDER, (_, key: PromptPlaceholderName) => {
    const value = values[key];
    if (value === undefined)
      throw new TypeError(`prompt fragment ${name} needs the value {{${key}}}`);
    return value;
  });
}

const PLACEHOLDER = /\{\{([A-Za-z]+)\}\}/gu;

/**
 * Section `name` of `table`. An instruction set's section order names only sections its table
 * holds (a removed section's place is empty), so a missing one is a defect and throws.
 */
function sectionOf(table: PromptFragmentTable, name: string): PromptFragment {
  const paragraphs = table[name];
  if (paragraphs === undefined) throw new TypeError(`prompt section ${name} is not in the table`);
  return paragraphs;
}

/**
 * Section `name` of `table`: its paragraphs whose conditions all hold, in file order, with each
 * `{{name}}` filled from `values`, one blank line apart, adjacent list paragraphs one newline
 * apart. A selected paragraph naming a value `values` lacks throws.
 */
function renderSection(
  table: PromptFragmentTable,
  name: string,
  context: PromptFragmentContextV1,
  values: Readonly<Partial<Record<PromptPlaceholderName, string>>>,
): string {
  return joinParagraphs(
    sectionOf(table, name)
      .filter((paragraph) => paragraph.when.every((condition) => holds(name, condition, context)))
      .map((paragraph) => {
        if (paragraph.include === undefined) return fill(name, paragraph.text, values);
        if (paragraph.text === "")
          throw new TypeError(
            `prompt fragment ${name} includes topic ${paragraph.include.topic} unexpanded: build its instruction set through createInstructionSetRegistry`,
          );
        return paragraph.text;
      }),
  );
}

/**
 * What an instruction set renders the prompt from: its fragment table and its section order
 * (`prompt-fragments.gen.ts` `INSTRUCTION_SETS`).
 */
export interface PromptInstructionsV1 {
  readonly fragments: PromptFragmentTable;
  readonly sectionOrder: PromptSectionOrder;
}

/** The sections `instructions` renders, in order, for prompt file `file`. */
export function promptFileSectionsV1(
  instructions: PromptInstructionsV1,
  file: PromptFileName,
): readonly string[] {
  return Object.values(instructions.sectionOrder[file]).flat();
}

/**
 * The sections `instructions` renders in default section `name`'s place: `name` unless removed,
 * and any section inserted before or after it. Throws for a section its order lacks.
 */
export function promptSlotV1(instructions: PromptInstructionsV1, name: string): readonly string[] {
  const file = name.slice(0, name.indexOf(":")) as PromptFileName;
  const slot = instructions.sectionOrder[file]?.[name];
  if (slot === undefined) throw new TypeError(`prompt section ${name} has no place in the order`);
  return slot;
}

/** A rendered prompt section: its `<file>:<section>` name and its text. */
export interface PromptSectionV1 {
  readonly id: string;
  readonly text: string;
}

/**
 * Each of an instruction set's sections `names` (one file's `sectionOrder`) rendered from its
 * `table`, in order: a section's paragraphs whose conditions all hold, in file order, with each
 * `{{name}}` filled from `values`. A section whose paragraphs all drop is omitted.
 */
export function renderPromptSections(
  table: PromptFragmentTable,
  names: readonly string[],
  context: PromptFragmentContextV1,
  values: Readonly<Partial<Record<PromptPlaceholderName, string>>> = {},
): readonly PromptSectionV1[] {
  return Object.freeze(
    names.flatMap((id) => {
      const text = renderSection(table, id, context, values);
      return text === "" ? [] : [Object.freeze({ id, text })];
    }),
  );
}

/**
 * Fragment `name` of `table` outside any composition (the project facts, the deployment posture,
 * a policy's sections, a tool description): rendered over `flags` and, where it names them,
 * `topics` and `excluded`. A role or tool condition in it refuses, since no roster is given.
 */
export function renderStandalonePromptFragmentV1(
  table: PromptFragmentTable,
  name: string,
  conditions: {
    readonly flags?: Readonly<Partial<Record<PromptFlagName, boolean>>>;
    readonly topics?: ReadonlySet<string>;
    readonly excluded?: ReadonlySet<string>;
  } = {},
  values: Readonly<Partial<Record<PromptPlaceholderName, string>>> = {},
  separator?: string,
): string {
  const context: PromptFragmentContextV1 = {
    role: "project",
    tools: new Set(),
    flags: conditions.flags ?? {},
    ...(conditions.topics === undefined ? {} : { topics: conditions.topics }),
    ...(conditions.excluded === undefined ? {} : { excluded: conditions.excluded }),
  };
  const texts = sectionOf(table, name)
    .filter((paragraph) =>
      paragraph.when.every((condition) => {
        if ("role" in condition || "tool" in condition)
          throw new TypeError(`prompt fragment ${name} names a role or tool outside a composition`);
        return holds(name, condition, context);
      }),
    )
    .map((paragraph) => fill(name, paragraph.text, values));
  return separator === undefined ? joinParagraphs(texts) : texts.join(separator);
}

/**
 * The sections `instructions` renders in default section `name`'s place ({@link promptSlotV1}),
 * each by {@link renderStandalonePromptFragmentV1} over the same conditions and values; a section
 * whose paragraphs all drop is omitted.
 */
export function renderStandalonePromptSectionsV1(
  instructions: PromptInstructionsV1,
  name: PromptFragmentName,
  conditions: Parameters<typeof renderStandalonePromptFragmentV1>[2] = {},
  values: Readonly<Partial<Record<PromptPlaceholderName, string>>> = {},
): readonly PromptSectionV1[] {
  return Object.freeze(
    promptSlotV1(instructions, name).flatMap((id) => {
      const text = renderStandalonePromptFragmentV1(instructions.fragments, id, conditions, values);
      return text === "" ? [] : [Object.freeze({ id, text })];
    }),
  );
}

/** Every tool an `excluded:` condition of fragment `name` of `table` names. */
export function promptFragmentExcludedToolsV1(
  table: PromptFragmentTable,
  name: string,
): ReadonlySet<string> {
  return new Set(
    sectionOf(table, name).flatMap((paragraph) =>
      paragraph.when.flatMap((condition) => ("excluded" in condition ? condition.excluded : [])),
    ),
  );
}

/** A field text `prompts/fields.md` holds: one of its sections. */
export type FieldTextNameV1 = PromptFragmentName extends infer Name
  ? Name extends `fields:${infer Field}`
    ? Field
    : never
  : never;

/**
 * The description `prompts/fields.md` section `name` gives a tool input field, with its
 * placeholders filled from `values`.
 */
export function fieldText(
  name: FieldTextNameV1,
  values: Readonly<Partial<Record<PromptPlaceholderName, string>>> = {},
): string {
  return renderStandalonePromptFragmentV1(PROMPT_FRAGMENTS, `fields:${name}`, {}, values);
}

/** A tool `prompts/tools.md` describes: one of its sections. */
export type DescribedToolNameV1 = PromptFragmentName extends infer Name
  ? Name extends `tools:${infer Tool}`
    ? Tool
    : never
  : never;

/**
 * The description `prompts/tools.md` gives the tool `name`, as its spec advertises it: outside the
 * system prompt, its paragraphs are one per line. A description's conditions name only flags, and
 * its placeholders are filled from `values`.
 */
export function toolDescription(
  name: DescribedToolNameV1,
  options: {
    readonly flags?: Readonly<Partial<Record<PromptFlagName, boolean>>>;
    readonly values?: Readonly<Partial<Record<PromptPlaceholderName, string>>>;
  } = {},
): string {
  return renderStandalonePromptFragmentV1(
    PROMPT_FRAGMENTS,
    `tools:${name}`,
    { flags: options.flags ?? {} },
    options.values ?? {},
    "\n",
  );
}
