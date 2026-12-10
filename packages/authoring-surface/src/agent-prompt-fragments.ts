/**
 * Typed system-prompt fragments. Every sentence is authored in
 * `packages/authoring-surface/prompts/*.md`; this module selects the policy sections
 * (`prompts/conversation.md`) and fills their values.
 *
 * Compiler order is the core sections, the program role's sections, guidance
 * pointers, project facts and styling, shared outcome rules, required protocol
 * contracts, small accepted source, the deployment posture and unavailable tools,
 * then application instructions. Each section's id is its source name,
 * `<file>:<section>`, and the instruction set's table supplies its text.
 *
 * The compiled prompt of each production conversation kind is checked in under
 * `packages/authoring-surface/prompts/rendered/`; a change here moves those renders
 * (`packages/project-service/test/agent-prompt-renders.test.ts`, `-u` to regenerate).
 */

import {
  PROMPT_BLOCK_SEPARATOR,
  promptFragmentExcludedToolsV1,
  promptSlotV1,
  renderStandalonePromptSectionsV1,
  type PromptInstructionsV1,
  type PromptSectionV1,
} from "./prompt-fragment";

/** Which role a prompt serves: the project role, or one program's. */
export type AgentPromptRoleV1 = "project" | "program";

export interface AgentPromptStaticMaterial {
  /** The core sections (prompts/core.md) of the role, roster and flags. */
  readonly coreSections: readonly PromptSectionV1[];
  /** The program role's sections (prompts/program.md); none in the project role. */
  readonly roleSections: readonly PromptSectionV1[];
  /**
   * The outcome sections this composition teaches (prompts/outcomes.md), or none for a
   * composition without the target surface. Selected once at compose time so the shared outcome
   * sections cannot disagree with the protocol contracts beside them.
   */
  readonly outcomeSections: readonly PromptSectionV1[];
  /** Client authoring is enabled, so the guidance pointers require the client reads. */
  readonly clientAuthoring: boolean;
  /** Each selected protocol's contract (prompts/protocols.md), in protocol id order. */
  readonly protocolSections: readonly PromptSectionV1[];
  /** The generated "not available" sections of the policy's excluded tools; none when it excludes none. */
  readonly unavailableTools: readonly PromptSectionV1[];
}

export function joinPromptFragments(parts: readonly (string | null | undefined)[]): string {
  return parts
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(PROMPT_BLOCK_SEPARATOR);
}

/** The application's instructions for one chat, below every Karst rule (`prompts/conversation.md`). */
export function applicationInstructionsPromptSectionsV1(
  instructions: PromptInstructionsV1,
  text: string,
): readonly PromptSectionV1[] {
  return renderStandalonePromptSectionsV1(
    instructions,
    "conversation:application-instructions",
    {},
    { instructions: text },
  );
}

/**
 * The "not available" sections of a policy's excluded tools (`prompts/conversation.md` section
 * unavailable-tools), or none when it excludes none. They describe capabilities rather than naming
 * tools, so the prompt names only granted tools. Returns the excluded names no item describes as
 * `unknown`.
 */
export function unavailableToolsPromptRuleV1(
  instructions: PromptInstructionsV1,
  excluded: ReadonlySet<string>,
): {
  readonly sections: readonly PromptSectionV1[];
  readonly unknown: readonly string[];
} {
  const described = new Set(
    promptSlotV1(instructions, "conversation:unavailable-tools").flatMap((id) => [
      ...promptFragmentExcludedToolsV1(instructions.fragments, id),
    ]),
  );
  const unknown = [...excluded].filter((name) => !described.has(name)).sort();
  if (excluded.size === 0) return { sections: Object.freeze([]), unknown };
  return {
    sections: renderStandalonePromptSectionsV1(instructions, "conversation:unavailable-tools", {
      flags: { exclusions: true },
      excluded,
    }),
    unknown,
  };
}
