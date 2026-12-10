// A test-only instruction option: every test that needs a second registered instruction set takes
// it from here. It does not ship, so it is not registered in production or offered by Helm's picker.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  createInstructionSetRegistry,
  type InstructionSetDefinition,
} from "@karst/authoring-surface/agent-protocol-registry";
import { INSTRUCTION_SETS } from "@karst/authoring-surface/agent-prompt-compiler";
import type { GuidanceSet } from "@karst/authoring-surface/final-authoring-surface";

import type { SettingsInstructionSetsV1 } from "@karst/chat/settings-protocol";
import type { HelmInstructionSets } from "../../src/helm-session.js";
import {
  compileInstructionSet,
  readPromptDefaults,
  // @ts-expect-error — the generator is a plain .mjs script; its pure variant compiler is imported here.
} from "../../../../scripts/gen-prompt-fragments.mjs";
// @ts-expect-error — the generator is a plain .mjs script; its variant guidance compiler is imported here.
import { variantGuidanceSet } from "../../../../scripts/gen-guidance.mjs";

const DEFAULT_SET: InstructionSetDefinition = INSTRUCTION_SETS.default!;

const FIXTURE_DIRECTORY = fileURLToPath(new URL("instruction-sets/fixture-terse", import.meta.url));
const FIXTURE_FILE = `${FIXTURE_DIRECTORY}/prompt.md`;
const compiledFixture = compileInstructionSet(
  "fixture-terse",
  readFileSync(FIXTURE_FILE, "utf8"),
  readPromptDefaults(),
  FIXTURE_FILE,
) as Omit<InstructionSetDefinition, "selection"> & { readonly description: string };

/** The section the fixture set inserts after `core:identity`, and its text. */
export const FIXTURE_SECTION = "core:fixture-terse";
export const FIXTURE_TEXT = "Answer in one short paragraph.";

/**
 * The solid sections the fixture set's guidance (`instruction-sets/fixture-terse/guidance/solid.md`)
 * replaces, removes and inserts, and the replacement's and the insert's text.
 */
export const FIXTURE_GUIDANCE = Object.freeze({
  topic: "solid",
  replaced: "Effects",
  replacedText: "Fixture effects: the variant's text for this section.",
  removed: "Stores",
  inserted: "Fixture conventions",
  insertedText: "Fixture conventions: a section only this instruction set serves.",
});

/** The fixture option, ungrouped. */
export const FIXTURE_OPTION = Object.freeze({
  id: "fixture-terse",
  description: compiledFixture.description,
});

/**
 * The set selecting only {@link FIXTURE_OPTION}: the default plus {@link FIXTURE_SECTION} and
 * {@link FIXTURE_GUIDANCE}, compiled from `instruction-sets/fixture-terse/` by the generators.
 */
export const FIXTURE_INSTRUCTION_SET: InstructionSetDefinition = Object.freeze({
  selection: Object.freeze([FIXTURE_OPTION.id]),
  fragments: compiledFixture.fragments,
  sectionOrder: compiledFixture.sectionOrder,
  guidance: (await variantGuidanceSet(FIXTURE_DIRECTORY)) as GuidanceSet,
});

/** The fixture option: the default set (`[]`) and the fixture set. */
export const TWO_INSTRUCTION_SETS = createInstructionSetRegistry({
  options: [FIXTURE_OPTION],
  sets: [DEFAULT_SET, FIXTURE_INSTRUCTION_SET],
});

/** Helm's {@link TWO_INSTRUCTION_SETS} for a project whose `agent.instructionSet` is `[]`. */
export const TWO_HELM_INSTRUCTION_SETS: HelmInstructionSets = Object.freeze({
  projectDefault: Object.freeze([]),
  registry: TWO_INSTRUCTION_SETS,
});

/** The launch reply's view of {@link TWO_HELM_INSTRUCTION_SETS}. */
export const TWO_LAUNCH_INSTRUCTION_SETS: SettingsInstructionSetsV1 = Object.freeze({
  projectDefault: Object.freeze([]),
  options: Object.freeze([FIXTURE_OPTION]),
  groups: Object.freeze([]),
});
