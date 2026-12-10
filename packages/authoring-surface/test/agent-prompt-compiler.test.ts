import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import {
  AGENT_PROMPT_COMPILER_FAILURES,
  AgentPromptCompilerError,
  composeAgentPrompt,
  compileAgentPrompt,
  digestAgentPromptBytes,
  digestAgentToolManifest,
  INSTRUCTION_OPTION_GROUPS,
  INSTRUCTION_OPTIONS,
  INSTRUCTION_SETS,
  STATIC_PROMPT_PREFLIGHT_MAX_BYTES,
  type ComposedAgentPrompt,
  type AgentPromptProjectFacts,
  type ComposeAgentPromptInput,
} from "../src/agent-prompt-compiler";
import {
  PROMPT_BLOCK_SEPARATOR,
  renderStandalonePromptFragmentV1,
  type PromptFragment,
} from "../src/prompt-fragment";
import { PROMPT_FRAGMENTS, PROMPT_SECTION_ORDER } from "../src/prompt-fragments.gen";
import {
  APP_ACT_TOOL_SPEC,
  APP_OBSERVE_TOOL_SPEC,
  ASK_QUESTIONS_TOOL_SPEC,
  AWAIT_PROGRAM_TOOL_SPEC,
  READ_PAGE_CONTEXT_TOOL_SPEC,
  coreAuthoringToolSpecsV1,
} from "../src/agent-protocol-core";
import {
  AgentProtocolRegistryError,
  createInstructionSetRegistry,
  type AgentProtocolDefinition,
  type InstructionSetDefinition,
  type InstructionSetRegistry,
} from "../src/agent-protocol-registry";
import {
  TOOL_GROUP_META_KEY,
  type AdvertisedToolSpecV1,
  type ToolSurface,
} from "../src/final-authoring-surface";
import {
  DEFAULT_GUIDANCE_SET,
  includedGuidanceV1,
  projectionFor,
  withCatalogServing,
  type GuidanceSet,
} from "../src/serving";
import {
  conversationComposedPrompt,
  createProjectAgentCompositionMaterial,
  createProjectAgentCompositionMaterialResolver,
  PRODUCTION_AGENT_PROTOCOL_REGISTRY,
} from "../../project-service/src/agent-composition";
import { validateKarstConfiguration } from "../../project-service/src/definition";
import {
  conversationPolicyV1,
  conversationRowPolicy,
  NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1,
  TERMINAL_CONVERSATION_POLICY_V1,
  type ConversationPolicyV1,
} from "../../project-service/src/conversation-policy";
import {
  compileInstructionSet,
  composeOptions,
  readGuidanceTopics,
  readPromptDefaults,
  variantGuidanceTopics,
  // @ts-expect-error — the generator is a plain .mjs script; its pure variant compiler is imported here.
} from "../../../scripts/gen-prompt-fragments.mjs";
// @ts-expect-error — the generator is a plain .mjs script; its variant guidance compiler is imported here.
import { variantGuidanceSet } from "../../../scripts/gen-guidance.mjs";

const CLOSED_DEPLOYMENT = projectionFor({
  authEnabled: false,
  storageEnabled: false,
  authSignup: "invite",
});
const SNAPSHOT = Object.freeze({
  revision: 3 as const,
  accepted: Object.freeze({
    acceptedRevisionId: `apr2_b3:${"1".repeat(32)}` as const,
    acceptedRecordId: `aprr3_b3:${"2".repeat(32)}` as const,
  }),
  head: Object.freeze({
    sessionId: "session-1",
    walEpoch: "epoch-1",
    seq: 4,
    projectId: `npr2_b3:${"3".repeat(32)}` as const,
  }),
  derivationContextId: `dc1_b3:${"4".repeat(32)}` as const,
});

const PROJECT: AgentPromptProjectFacts = {
  acceptedHead: {
    sessionId: SNAPSHOT.head.sessionId,
    walEpoch: SNAPSHOT.head.walEpoch,
    seq: SNAPSHOT.head.seq,
    normalizedProjectId: SNAPSHOT.head.projectId,
  },
  client: {
    solidVersion: "2.0.0-rc.5",
    entryPath: "ui/Start.tsx",
    importedStylesheetPaths: ["ui/theme.css", "ui/forms.css"],
    app: {
      config: { uneditable: "missing", path: "src/app-config.ts" },
      theme: { uneditable: "none", paths: [] },
    },
  },
  inlineSource: {
    files: [
      {
        path: "ui/Start.tsx",
        source: 'export default function Start() { return <div class="p-4" />; }\n',
      },
    ],
  },
};

/** The same attachment on a project that serves source-authoring revision 3. */
const DRAFTS_PROJECT: AgentPromptProjectFacts = {
  ...PROJECT,
  workingDraft: { served: true },
};

const EMPTY_SURFACE: ToolSurface = Object.freeze({
  specs: Object.freeze([]),
  has: () => false,
  call: async () => {
    throw new Error("unregistered test protocol");
  },
});

function protocol(
  id: string,
  options: {
    readonly toolSpecs?: readonly AdvertisedToolSpecV1[];
  } = {},
): AgentProtocolDefinition {
  return {
    id,
    toolSpecs:
      options.toolSpecs ??
      Object.freeze([
        Object.freeze({
          name: `${id}_tool`,
          description: id,
          inputSchema: Object.freeze({ type: "object" }),
        }),
      ]),
    createSurface: () => EMPTY_SURFACE,
  };
}

/** The default instruction set, as the production registry holds it. */
const DEFAULT_INSTRUCTION_SET: InstructionSetDefinition = INSTRUCTION_SETS.default!;

/** A test set: `default` is the empty selection, any other `id` an option selecting only itself. */
type TestInstructionSet = Omit<InstructionSetDefinition, "selection"> & {
  readonly id?: string;
  readonly description?: string;
};
const selectionOf = (id: string): readonly string[] => (id === "default" ? [] : [id]);

/** The registry of `sets`: each set but `default` is an option of its own id (no group). */
function testRegistry(sets: readonly TestInstructionSet[]): InstructionSetRegistry {
  const id = (set: TestInstructionSet): string => set.id ?? "default";
  return createInstructionSetRegistry({
    options: sets
      .filter((set) => id(set) !== "default")
      .map((set) => ({ id: id(set), description: set.description ?? id(set) })),
    sets: sets.map((set) => ({
      selection: selectionOf(id(set)),
      fragments: set.fragments,
      sectionOrder: set.sectionOrder,
      ...(set.guidance === undefined ? {} : { guidance: set.guidance }),
    })),
  });
}

/** The production options and every composed combination, without their guidance. */
const OPTION_REGISTRY = createInstructionSetRegistry({
  options: INSTRUCTION_OPTIONS,
  groups: INSTRUCTION_OPTION_GROUPS,
  sets: Object.values(INSTRUCTION_SETS),
});

/**
 * The default instruction set under `id`, with the test protocols' contracts in its table and
 * order: `protocols:<id>` is each of `rules`, by default `alpha-rules` and `zeta-rules`.
 */
function instruction(
  id: string,
  rules: Readonly<Record<string, string>> = {},
): InstructionSetDefinition {
  const contracts = { alpha: "alpha-rules", zeta: "zeta-rules", ...rules };
  return {
    ...DEFAULT_INSTRUCTION_SET,
    selection: selectionOf(id),
    fragments: {
      ...DEFAULT_INSTRUCTION_SET.fragments,
      ...Object.fromEntries(
        Object.entries(contracts).map(([protocolId, text]): [string, PromptFragment] => [
          `protocols:${protocolId}`,
          [{ when: [], text }],
        ]),
      ),
    },
    sectionOrder: {
      ...DEFAULT_INSTRUCTION_SET.sectionOrder,
      protocols: {
        ...DEFAULT_INSTRUCTION_SET.sectionOrder.protocols,
        ...Object.fromEntries(
          Object.keys(contracts).map((protocolId) => [
            `protocols:${protocolId}`,
            [`protocols:${protocolId}`],
          ]),
        ),
      },
    },
  };
}

function composePrompt(
  protocols: ComposeAgentPromptInput["protocols"],
  instructionSet: ComposeAgentPromptInput["instructionSet"],
  coreToolSpecs: ComposeAgentPromptInput["coreToolSpecs"] = [],
): ComposedAgentPrompt {
  return composeAgentPrompt({
    coreToolSpecs,
    protocols,
    instructionSet,
  });
}

/** The production composition of the selected source grammars. */
function composeSource(
  protocols: readonly ("bash" | "patch" | "source-edit")[],
  clientEnabled = true,
) {
  return createProjectAgentCompositionMaterial({
    admissionRuntime: "native",
    configuration: validateKarstConfiguration({
      data: { database: { kind: "pglite" } },
      agent: { protocols: [...protocols] },
    }),
    configurationPath: "/project/karst.config.json",
    clientEnabled,
    servingProjection: CLOSED_DEPLOYMENT,
  });
}

/** The paragraphs of every fragment (or of those named `<prefix>:…`) whose conditions include `flag` set or unset. */
function paragraphsGatedOn(flag: string, present: boolean, prefix?: string): string[] {
  return Object.entries(PROMPT_FRAGMENTS)
    .filter(([name]) => prefix === undefined || name.startsWith(`${prefix}:`))
    .flatMap(([, paragraphs]) =>
      paragraphs
        .filter((paragraph) =>
          paragraph.when.some(
            (condition) =>
              "flag" in condition && condition.flag === flag && condition.present === present,
          ),
        )
        .map((paragraph) => paragraph.text),
    );
}

/** The core paragraphs gated on advertising `tool` (prompts/core.md), as a chat renders them. */
function invariantRulesOf(tool: string): string {
  return (
    Object.entries(PROMPT_FRAGMENTS)
      .filter(([name]) => name.startsWith("core:"))
      .flatMap(([, paragraphs]) => paragraphs)
      // A paragraph that also needs a tool absent is a terminal's alternative, not a chat's rule.
      .filter(
        (paragraph) =>
          paragraph.when.some(
            (condition) => "tool" in condition && condition.tool === tool && condition.present,
          ) && !paragraph.when.some((condition) => "tool" in condition && !condition.present),
      )
      .map((paragraph) => paragraph.text)
      .join(PROMPT_BLOCK_SEPARATOR)
  );
}

describe("agent prompt and artifact compiler", () => {
  type Equal<X, Y> =
    (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;
  type ExpectTrue<T extends true> = T;
  type ComposedHasNoPrompt = ExpectTrue<Equal<Extract<keyof ComposedAgentPrompt, "prompt">, never>>;
  const composedHasNoPrompt: ComposedHasNoPrompt = true;

  test("lists no tools: each reaches the model as its manifest declaration", () => {
    const composed = composeSource(["patch"]).composedPrompt;
    const compiled = compileAgentPrompt(composed, {
      snapshot: SNAPSHOT,
      deployment: CLOSED_DEPLOYMENT,
    });
    for (const tool of composed.manifest.tools) {
      expect(compiled.prompt).not.toMatch(new RegExp(`\\n- ${tool.name}(\\n|$)`));
      expect(compiled.prompt).not.toContain(`- ${tool.name}: ${tool.description}`);
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.inputSchema).toEqual(expect.objectContaining({ type: "object" }));
    }
    expect(compiled.sections.reduce((total, section) => total + section.byteLength, 0)).toBe(
      Buffer.byteLength(compiled.prompt, "utf8"),
    );
    expect(composed.manifestDigest).toBe(digestAgentToolManifest(composed.manifest));
    expect(compiled.digest).toBe(digestAgentPromptBytes(compiled.prompt));
  });

  test("patch plus replace compose one source-target surface without the bash contract", () => {
    const material = composeSource(["patch", "source-edit"]);
    const composed = material.composedPrompt;
    const compiled = compileAgentPrompt(composed, {
      snapshot: SNAPSHOT,
      deployment: CLOSED_DEPLOYMENT,
    });
    expect(composed.protocolIds).toEqual(["patch", "source-edit"]);
    expect(
      composed.manifest.tools.map(({ name }) => name).filter((name) => name === "accept_draft"),
    ).toEqual(["accept_draft"]);
    expect(compiled.digest).toBe(digestAgentPromptBytes(compiled.prompt));
    expect(compiled.prompt).not.toContain("## bash");
  });

  test("bash plus patch plus replace serve the bash contract once", () => {
    const composed = composeSource(["bash", "patch", "source-edit"]).composedPrompt;
    const compiled = compileAgentPrompt(composed, {
      snapshot: SNAPSHOT,
      deployment: CLOSED_DEPLOYMENT,
    });
    expect(composed.protocolIds).toEqual(["bash", "patch", "source-edit"]);
    const names = composed.manifest.tools.map(({ name }) => name);
    expect(names).toContain("bash");
    expect(compiled.prompt.split("## bash\n")).toHaveLength(2);
  });

  test("bash beside one edit tool names only that tool in the bash line", () => {
    for (const [grammar, present, absent] of [
      ["source-edit", "source_edit", "apply_patch"],
      ["patch", "apply_patch", "source_edit"],
    ] as const) {
      const compiled = compileAgentPrompt(composeSource(["bash", grammar]).composedPrompt, {
        snapshot: SNAPSHOT,
        deployment: CLOSED_DEPLOYMENT,
      });
      expect(compiled.prompt).toContain(`Edit source files with ${present} and find them`);
      expect(compiled.prompt).not.toContain(absent);
    }
  });

  test("bash alone composes the target surface without a source grammar", () => {
    const composed = composeSource(["bash"]).composedPrompt;
    const names = composed.manifest.tools.map(({ name }) => name);
    expect(names).toEqual(
      expect.arrayContaining([
        "bash",
        "recover_write",
        "accept_draft",
        "discard_draft",
        "source_read",
      ]),
    );
    expect(names).not.toContain("apply_patch");
    expect(names).not.toContain("source_edit");
  });

  test("bash alone never teaches a program create it cannot make, in either role", () => {
    const material = composeSource(["bash"]);
    const protocolNames = new Set(
      material.protocolDefinitions.flatMap((row) => row.toolSpecs.map((spec) => spec.name)),
    );
    const compose = (policy: ConversationPolicyV1, extra: Partial<ComposeAgentPromptInput> = {}) =>
      composeAgentPrompt({
        coreToolSpecs: [
          ...material.manifest.tools.filter(
            (spec) => !protocolNames.has(spec.name) && !policy.excludedTools.has(spec.name),
          ),
          AWAIT_PROGRAM_TOOL_SPEC,
          READ_PAGE_CONTEXT_TOOL_SPEC,
          APP_OBSERVE_TOOL_SPEC,
          APP_ACT_TOOL_SPEC,
        ],
        protocols: material.protocolDefinitions,
        instructionSet: material.instructionSet,
        clientAuthoring: true,
        policy,
        ...extra,
      });
    const render = (composed: ComposedAgentPrompt) =>
      compileAgentPrompt(composed, {
        snapshot: SNAPSHOT,
        deployment: CLOSED_DEPLOYMENT,
        acceptedHead: DRAFTS_PROJECT.acceptedHead,
        project: DRAFTS_PROJECT,
      }).prompt;
    // Whole paragraphs: one variant of a paragraph can begin with another.
    const development = render(material.composedPrompt).split(PROMPT_BLOCK_SEPARATOR);
    const program = render(
      compose(conversationPolicyV1("program"), { boundProgram: "orders" }),
    ).split(PROMPT_BLOCK_SEPARATOR);
    // Bash leaves sourceEdit unset: no paragraph that needs it, in either role.
    const needsSourceEdit = paragraphsGatedOn("sourceEdit", true);
    expect(needsSourceEdit.length).toBeGreaterThan(3);
    for (const text of needsSourceEdit) {
      expect(development).not.toContain(text);
      expect(program).not.toContain(text);
    }
    // The program prompt says what it can do instead: a template form, edits with bash.
    const withoutSourceEdit = paragraphsGatedOn("sourceEdit", false, "program");
    expect(withoutSourceEdit.length).toBeGreaterThan(2);
    for (const text of withoutSourceEdit) expect(program).toContain(text);
  });
  expect(composedHasNoPrompt).toBe(true);

  test("each conversation preset renders its role, framing, binding and unavailable-tools sections", () => {
    const material = composeSource(["patch", "source-edit"]);
    const protocolNames = new Set(
      material.protocolDefinitions.flatMap((row) => row.toolSpecs.map((spec) => spec.name)),
    );
    // The grant rule: the standard roster minus the excluded tools, plus the question tools.
    const compose = (policy: ConversationPolicyV1, extra: Partial<ComposeAgentPromptInput> = {}) =>
      composeAgentPrompt({
        coreToolSpecs: [
          ...material.manifest.tools.filter(
            (spec) => !protocolNames.has(spec.name) && !policy.excludedTools.has(spec.name),
          ),
          AWAIT_PROGRAM_TOOL_SPEC,
          ASK_QUESTIONS_TOOL_SPEC,
          READ_PAGE_CONTEXT_TOOL_SPEC,
          APP_OBSERVE_TOOL_SPEC,
          APP_ACT_TOOL_SPEC,
        ],
        protocols: material.protocolDefinitions,
        instructionSet: material.instructionSet,
        clientAuthoring: true,
        policy,
        ...extra,
      });
    const instructions = "You help customers with their orders.";
    const rows = [
      {
        name: "standard",
        policy: conversationPolicyV1("standard"),
        extra: {},
        sections: ["project:facts", "project:inline-source"],
        absent: ["program:binding", "conversation:unavailable-tools", "programs"],
      },
      {
        name: "reduced",
        policy: conversationPolicyV1("reduced", { instructions }),
        extra: {},
        sections: [
          "project:facts",
          "project:inline-source",
          "conversation:unavailable-tools",
          "conversation:application-instructions",
        ],
        absent: ["program:binding", "programs"],
      },
      {
        name: "program",
        policy: conversationPolicyV1("program"),
        extra: { boundProgram: "orders" },
        sections: [
          "program:binding",
          "program:targets",
          "program:rules",
          "program:await-program",
          "program:example",
          "conversation:unavailable-tools",
        ],
        absent: ["project:facts", "project:styling", "project:inline-source", "programs"],
      },
      {
        name: "program without the project target",
        policy: conversationPolicyV1("program", { projectTarget: false }),
        extra: { boundProgram: "orders" },
        sections: ["program:binding", "conversation:unavailable-tools"],
        absent: ["project:facts"],
      },
    ];
    for (const row of rows) {
      const composed = compose(row.policy, row.extra);
      const compiled = compileAgentPrompt(composed, {
        snapshot: SNAPSHOT,
        deployment: CLOSED_DEPLOYMENT,
        acceptedHead: DRAFTS_PROJECT.acceptedHead,
        project: DRAFTS_PROJECT,
      });
      const ids = compiled.sections.map((section) => section.id);
      expect(ids[0], row.name).toBe("core:identity");
      for (const id of row.sections) expect(ids, `${row.name} renders ${id}`).toContain(id);
      for (const id of row.absent) expect(ids, `${row.name} omits ${id}`).not.toContain(id);
      // Only the standard preset advertises the data tools, and only it teaches them.
      expect(
        compiled.prompt.includes(invariantRulesOf("data_create")),
        `${row.name} data rules`,
      ).toBe(row.policy.preset === "standard");
      if (row.policy.preset !== "standard") expect(compiled.prompt).not.toContain("data_");
      expect(compiled.sections.reduce((sum, section) => sum + section.byteLength, 0)).toBe(
        Buffer.byteLength(compiled.prompt, "utf8"),
      );
      expect(compiled.digest).toBe(digestAgentPromptBytes(compiled.prompt));
      if (row.policy.preset === "program") {
        // The example omits target and basis: it edits the bound program. It is the JSON fence
        // that writes files.
        const example = [...compiled.prompt.matchAll(/^```json\n([^\n]*)\n```$/gmu)]
          .map((match) => JSON.parse(match[1]!) as Record<string, unknown>)
          .find((value) => "files" in value);
        expect(example).toEqual({
          files: [
            { kind: "write", path: "karst-programs/orders/main.tsx", source: expect.any(String) },
          ],
        });
      }
    }
    // The application instructions close the prompt; a program prompt is fixed per program and grant.
    expect(
      compileAgentPrompt(compose(rows[1]!.policy, rows[1]!.extra), {
        snapshot: SNAPSHOT,
        deployment: CLOSED_DEPLOYMENT,
      }).prompt.endsWith(instructions),
    ).toBe(true);
    const otherHead = { ...SNAPSHOT, head: { ...SNAPSHOT.head, seq: 9 } };
    const composedPrompt = compose(rows[2]!.policy, rows[2]!.extra);
    expect(
      compileAgentPrompt(composedPrompt, { snapshot: otherHead, deployment: CLOSED_DEPLOYMENT })
        .prompt,
    ).toBe(
      compileAgentPrompt(composedPrompt, { snapshot: SNAPSHOT, deployment: CLOSED_DEPLOYMENT })
        .prompt,
    );
    // Only a client that declares update_plan (Pi, for the project role) is taught it.
    const planned = (extra: Partial<ComposeAgentPromptInput>) =>
      compileAgentPrompt(compose(conversationPolicyV1("standard"), extra), {
        snapshot: SNAPSHOT,
        deployment: CLOSED_DEPLOYMENT,
      }).prompt;
    expect(invariantRulesOf("update_plan")).not.toBe("");
    expect(planned({})).toContain(invariantRulesOf("update_plan"));
    expect(planned({ planTool: false })).not.toContain("update_plan");
    // A policy the roster contradicts, or a program role without its program, refuses.
    const invalid = expect.objectContaining({ code: "invalid-policy" });
    expect(() => compose(conversationPolicyV1("program"))).toThrow(invalid);
    expect(() => compose(conversationPolicyV1("standard"), { boundProgram: "orders" })).toThrow(
      invalid,
    );
    expect(() =>
      compose({ ...conversationPolicyV1("reduced"), excludedTools: new Set(["unknown_tool"]) }),
    ).toThrow(invalid);
    expect(() =>
      composeAgentPrompt({
        coreToolSpecs: [],
        protocols: [protocol("alpha")],
        instructionSet: instruction("default"),
        policy: conversationPolicyV1("program"),
        boundProgram: "orders",
      }),
    ).toThrow(invalid);
  });

  test("a registry resolves a selection of its options to the set it composes", () => {
    // Every valid combination: at most one approach option, any subset of the others.
    expect(Object.keys(INSTRUCTION_SETS)).toEqual([
      "default",
      "assembler",
      "assembler+prepared",
      "assembler+prepared+probing",
      "assembler+probing",
      "coder",
      "coder+prepared",
      "coder+prepared+probing",
      "coder+probing",
      "prepared",
      "prepared+probing",
      "probing",
    ]);
    expect(DEFAULT_INSTRUCTION_SET.selection).toEqual([]);
    expect(DEFAULT_INSTRUCTION_SET.fragments).toBe(PROMPT_FRAGMENTS);
    expect(DEFAULT_INSTRUCTION_SET.sectionOrder).toBe(PROMPT_SECTION_ORDER);
    expect(OPTION_REGISTRY.options.map(({ id, group }) => [id, group])).toEqual([
      ["assembler", "approach"],
      ["coder", "approach"],
      ["prepared", undefined],
      ["probing", undefined],
    ]);
    expect(OPTION_REGISTRY.groups).toEqual([
      {
        id: "approach",
        title: "Approach",
        none: {
          title: "Balanced",
          description: "Uses templates where they fit, writes code for the rest.",
        },
      },
    ]);
    // Any order resolves to the one set, its selection sorted.
    const composed = OPTION_REGISTRY.resolve(["probing", "coder", "prepared"]);
    expect(composed).toBe(OPTION_REGISTRY.resolve(["coder", "prepared", "probing"]));
    expect(composed.selection).toEqual(["coder", "prepared", "probing"]);
    expect(OPTION_REGISTRY.resolve([]).fragments).toBe(PROMPT_FRAGMENTS);
    // An unknown option, one selected twice, and two of one group refuse, naming the id.
    const refused = (selection: readonly string[], identity: string, message: RegExp) => {
      expect(() => OPTION_REGISTRY.resolve(selection)).toThrow(AgentProtocolRegistryError);
      expect(() => OPTION_REGISTRY.resolve(selection)).toThrow(
        expect.objectContaining({ code: "unknown-identity", identity }),
      );
      expect(() => OPTION_REGISTRY.resolve(selection)).toThrow(message);
    };
    refused(["terse"], "terse", /instruction option "terse" is not registered/u);
    refused(["probing", "probing"], "probing", /"probing" is selected twice/u);
    refused(
      ["coder", "probing", "assembler"],
      "coder",
      /instruction options "assembler" and "coder" are both in group "approach"; select one/u,
    );
    // A registry holds only the sets registered with it.
    const alone = createInstructionSetRegistry({ options: [], sets: [DEFAULT_INSTRUCTION_SET] });
    expect(alone.resolve([])).toBe(alone.resolve([]));
    expect(() => alone.resolve(["probing"])).toThrow(
      /instruction option "probing" is not registered/u,
    );
    expect(() =>
      createInstructionSetRegistry({
        options: [{ id: "probing", description: "p" }],
        sets: [DEFAULT_INSTRUCTION_SET],
      }).resolve(["probing"]),
    ).toThrow(/instruction set \["probing"\] is not registered/u);
    // Registration refuses a set whose selection is not sorted or names an option twice in a group.
    expect(() =>
      createInstructionSetRegistry({
        options: INSTRUCTION_OPTIONS,
        groups: INSTRUCTION_OPTION_GROUPS,
        sets: [{ ...DEFAULT_INSTRUCTION_SET, selection: ["probing", "coder"] }],
      }),
    ).toThrow(/is not in id order/u);
    expect(() =>
      createInstructionSetRegistry({
        options: INSTRUCTION_OPTIONS,
        sets: [],
      }),
    ).toThrow(/names undeclared group "approach"/u);
  });

  test("a combination is each option's changes applied in canonical order", () => {
    let combined = 0;
    for (const [key, set] of Object.entries(INSTRUCTION_SETS)) {
      if (set.selection.length < 2) continue;
      combined += 1;
      expect(key).toBe(set.selection.join("+"));
      expect(set.selection).toEqual([...set.selection].sort());
      const alone = set.selection.map((id) => INSTRUCTION_SETS[id]!);
      // Each section is the one option's that changes it, else the default's.
      const names = new Set(alone.flatMap((option) => Object.keys(option.fragments)));
      for (const name of names) {
        const changers = alone.filter(
          (option) => option.fragments[name] !== PROMPT_FRAGMENTS[name as never],
        );
        expect(changers.length, `${key} ${name}`).toBeLessThanOrEqual(1);
        expect(set.fragments[name], `${key} ${name}`).toBe(
          changers.length === 0 ? PROMPT_FRAGMENTS[name as never] : changers[0]!.fragments[name],
        );
      }
      // Each default section's place holds every option's inserts beside it, and the section
      // unless an option removes it.
      for (const [file, places] of Object.entries(PROMPT_SECTION_ORDER))
        for (const name of Object.keys(places)) {
          const slots: readonly (readonly string[])[] = alone.map(
            (option) =>
              (
                option.sectionOrder as Readonly<
                  Record<string, Readonly<Record<string, readonly string[]>>>
                >
              )[file]![name]!,
          );
          const kept = slots.every((slot) => slot.includes(name));
          const side = (before: boolean) =>
            slots.flatMap((slot) =>
              !slot.includes(name)
                ? before
                  ? slot
                  : []
                : before
                  ? slot.slice(0, slot.indexOf(name))
                  : slot.slice(slot.indexOf(name) + 1),
            );
          expect(
            (
              set.sectionOrder as Readonly<
                Record<string, Readonly<Record<string, readonly string[]>>>
              >
            )[file]![name],
            `${key} ${name}`,
          ).toEqual([...side(true), ...(kept ? [name] : []), ...side(false)]);
        }
    }
    expect(combined).toBe(7);
  });

  test("probing, prepared and coder compose: the probing block, the footgun list and the coder data example", () => {
    const standard = renderKinds(OPTION_REGISTRY, ["prepared", "probing", "coder"]).get(
      "standard",
    )!;
    const ids = standard.map((section) => section.id);
    expect(ids.slice(ids.indexOf("core:probing"), ids.indexOf("core:probing") + 2)).toEqual([
      "core:probing",
      "core:building",
    ]);
    const text = (id: string) => standard.find((section) => section.id === id)!.text;
    expect(text("core:probing")).toContain("Ask about open choices, then build.");
    expect(text("core:building")).toBe(
      renderKinds(OPTION_REGISTRY, ["coder"])
        .get("standard")!
        .find((section) => section.id === "core:building")!.text,
    );
    expect(text("guidance:client")).toContain(
      includedGuidanceV1(
        DEFAULT_GUIDANCE_SET,
        "solid",
        "What changed from 1.x (the AI footgun list)",
      ),
    );
    expect(text("guidance:client-data")).toContain("Example, customers with their orders");
    expect(text("guidance:client-data")).toContain("// file: src/server/schema.ts");
  });

  test("inserts of two options at different anchors both render beside their anchors", () => {
    const defaults = readPromptDefaults();
    const option = (id: string, side: string, anchor: string, text: string) =>
      compileInstructionSet(
        id,
        [
          "<!--",
          id,
          "-->",
          "",
          `<!-- section: core:${id}; ${side}: ${anchor} -->`,
          "",
          text,
          "",
        ].join("\n"),
        defaults,
        `${id}.md`,
      ) as { fragments: InstructionSetDefinition["fragments"] };
    const first = option("first", "after", "core:identity", "Fixture first insert.");
    const second = option("second", "before", "core:building", "Fixture second insert.");
    const both = composeOptions(defaults, [first, second]) as Omit<
      InstructionSetDefinition,
      "selection"
    >;
    const registry = createInstructionSetRegistry({
      options: [
        { id: "first", description: "first" },
        { id: "second", description: "second" },
      ],
      sets: [DEFAULT_INSTRUCTION_SET, { selection: ["first", "second"], ...both }],
    });
    const ids = renderKinds(registry, ["second", "first"])
      .get("standard")!
      .map((section) => section.id);
    expect(ids.slice(ids.indexOf("core:identity"), ids.indexOf("core:identity") + 2)).toEqual([
      "core:identity",
      "core:first",
    ]);
    expect(ids.slice(ids.indexOf("core:second"), ids.indexOf("core:second") + 2)).toEqual([
      "core:second",
      "core:building",
    ]);
  });

  test("protocol-array permutations keep identical manifest, digest, and static material", () => {
    const alpha = protocol("alpha", {
      toolSpecs: [
        {
          name: "zeta_tool",
          description: "zeta",
          inputSchema: { type: "object", properties: { n: { type: "number" } } },
        },
      ],
    });
    const zeta = protocol("zeta", {
      toolSpecs: [
        {
          name: "alpha_tool",
          description: "alpha",
          inputSchema: { properties: { n: { type: "number" } }, type: "object" },
        },
      ],
    });
    const brief = instruction("brief");
    const coreToolSpecs: readonly AdvertisedToolSpecV1[] = [
      {
        name: "mid_tool",
        description: "core",
        inputSchema: { type: "object" },
      },
    ];

    const zetaFirst = composePrompt([zeta, alpha], brief, coreToolSpecs);
    const alphaFirst = composePrompt([alpha, zeta], brief, coreToolSpecs);

    expect(zetaFirst.protocolIds).toEqual(["alpha", "zeta"]);
    expect(alphaFirst.protocolIds).toEqual(["alpha", "zeta"]);
    expect(zetaFirst.manifest.tools.map((tool) => tool.name)).toEqual([
      "alpha_tool",
      "mid_tool",
      "zeta_tool",
    ]);
    expect(alphaFirst.manifest.tools.map((tool) => tool.name)).toEqual([
      "alpha_tool",
      "mid_tool",
      "zeta_tool",
    ]);
    expect(zetaFirst.manifestDigest).toBe(alphaFirst.manifestDigest);
    expect(zetaFirst.staticMaterial).toEqual(alphaFirst.staticMaterial);
    expect(zetaFirst.staticMaterial.protocolSections).toEqual([
      { id: "protocols:alpha", text: "alpha-rules" },
      { id: "protocols:zeta", text: "zeta-rules" },
    ]);
    expect(JSON.stringify(zetaFirst)).toBe(JSON.stringify(alphaFirst));
  });

  test("the prompt carries no head IDs, so another head compiles the same bytes", () => {
    const composed = composeSource(["patch"]).composedPrompt;
    const first = compileAgentPrompt(composed, {
      snapshot: SNAPSHOT,
      deployment: CLOSED_DEPLOYMENT,
    });
    const second = compileAgentPrompt(composed, {
      snapshot: Object.freeze({
        ...SNAPSHOT,
        head: Object.freeze({ ...SNAPSHOT.head, sessionId: "session-2", seq: 5 }),
      }),
      deployment: CLOSED_DEPLOYMENT,
    });
    expect(second.prompt).toBe(first.prompt);
    expect(first.prompt).not.toContain(SNAPSHOT.head.sessionId);
    expect(first.prompt).not.toContain(SNAPSHOT.head.projectId);
  });

  test("refuses predecessor attachment snapshots", () => {
    expect(() =>
      compileAgentPrompt(composeSource(["patch"]).composedPrompt, {
        snapshot: {
          revision: 1,
          sessionId: "session-1",
          head: { walEpoch: "epoch-1", seq: 4, compatibilityProjectId: "project-1" },
          authoringContextId: "epoch-1",
        } as never,
        deployment: CLOSED_DEPLOYMENT,
      }),
    ).toThrow(expect.objectContaining({ code: "invalid-attachment" }));
  });

  test("the attachment states the accounts posture: accounts off, or on with pointers to served auth guidance", () => {
    // prompts/project.md section posture, as it renders for these flags.
    const posture = (authEnabled: boolean, authGuidance: boolean) =>
      renderStandalonePromptFragmentV1(
        PROMPT_FRAGMENTS,
        "project:posture",
        { flags: { authEnabled, authGuidance } },
        {
          authEnabled: String(authEnabled),
          blobStorageEnabled: String(authEnabled),
          authSignup: "invite",
        },
      );
    const attachment = (deployment: typeof CLOSED_DEPLOYMENT) => {
      const compiled = compileAgentPrompt(composeSource(["patch"]).composedPrompt, {
        snapshot: SNAPSHOT,
        deployment,
      });
      const ids = compiled.sections.map((section) => section.id);
      const at = ids.indexOf("project:posture");
      const start = compiled.sections
        .slice(0, at)
        .reduce((total, section) => total + section.byteLength, 0);
      return Buffer.from(compiled.prompt, "utf8")
        .subarray(start, start + compiled.sections[at]!.byteLength)
        .toString("utf8");
    };
    expect(attachment(CLOSED_DEPLOYMENT)).toBe(PROMPT_BLOCK_SEPARATOR + posture(false, false));
    const open = projectionFor({ authEnabled: true, storageEnabled: true, authSignup: "invite" });
    expect(attachment(open)).toBe(PROMPT_BLOCK_SEPARATOR + posture(true, true));
    // With no get_guidance to follow it, the pointer is left out.
    const withoutGuidance = compileAgentPrompt(
      composePrompt([protocol("alpha")], instruction("brief")),
      { snapshot: SNAPSHOT, deployment: open },
    ).prompt;
    expect(withoutGuidance).toContain(posture(true, false));
    expect(posture(true, false)).not.toBe(posture(true, true));
  });

  test("measures rendered UTF-8 sections with exact join delimiters", () => {
    const composed = composeAgentPrompt({
      coreToolSpecs: [],
      protocols: [protocol("zeta"), protocol("alpha")],
      instructionSet: instruction("brief", { alpha: "Résumé 漢字" }),
    });
    const compiled = compileAgentPrompt(composed, {
      snapshot: SNAPSHOT,
      deployment: CLOSED_DEPLOYMENT,
    });
    const ids = compiled.sections.map((section) => section.id);
    expect(ids.indexOf("protocols:alpha")).toBeLessThan(ids.indexOf("protocols:zeta"));
    expect(compiled.sections.find((section) => section.id === "protocols:alpha")?.byteLength).toBe(
      Buffer.byteLength("Résumé 漢字", "utf8") + PROMPT_BLOCK_SEPARATOR.length,
    );
    expect(compiled.sections.reduce((total, section) => total + section.byteLength, 0)).toBe(
      Buffer.byteLength(compiled.prompt, "utf8"),
    );
    expect(Object.isFrozen(compiled.sections)).toBe(true);
    for (const section of compiled.sections) expect(Object.isFrozen(section)).toBe(true);
  });

  test("omits absent inline source from rendered section measurements", () => {
    const compiled = compileAgentPrompt(composeSource(["patch"], false).composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: CLOSED_DEPLOYMENT,
    });
    const ids = compiled.sections.map((section) => section.id);
    expect(ids).not.toContain("project:inline-source");
    expect(compiled.sections.reduce((total, section) => total + section.byteLength, 0)).toBe(
      Buffer.byteLength(compiled.prompt, "utf8"),
    );
  });

  test("renders accepted entry, all imported CSS roots, selected runtime and protocol", () => {
    const compiled = compileAgentPrompt(composeSource(["patch"]).composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: CLOSED_DEPLOYMENT,
      acceptedHead: PROJECT.acceptedHead,
      project: PROJECT,
    });
    expect(compiled.prompt).toContain("Solid 2.0.0-rc.5");
    expect(compiled.prompt).toContain('Accepted client entry: "ui/Start.tsx"');
    expect(compiled.prompt).toContain('"ui/theme.css", "ui/forms.css"');
    expect(compiled.sections.reduce((sum, section) => sum + section.byteLength, 0)).toBe(
      Buffer.byteLength(compiled.prompt, "utf8"),
    );
  });

  test("client capability keeps styling guidance when there is no UI entry or imported CSS", () => {
    const compiled = compileAgentPrompt(composeSource(["patch"]).composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: CLOSED_DEPLOYMENT,
      acceptedHead: PROJECT.acceptedHead,
      project: {
        ...PROJECT,
        inlineSource: null,
        client: { ...PROJECT.client!, entryPath: null, importedStylesheetPaths: [] },
      },
    });
    const ids = compiled.sections.map((section) => section.id);
    expect(ids).toContain("project:styling");
    expect(ids).not.toContain("project:inline-source");
  });

  test("disabled client capability omits the styling and reactive blocks", () => {
    const compiled = compileAgentPrompt(composeSource(["patch"], false).composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: CLOSED_DEPLOYMENT,
      acceptedHead: PROJECT.acceptedHead,
      project: { ...PROJECT, client: null, inlineSource: null },
    });
    expect(compiled.sections.map((section) => section.id)).not.toContain("project:styling");
  });

  test("inline source keeps its exact bytes", () => {
    const compiled = compileAgentPrompt(composeSource(["patch"]).composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: CLOSED_DEPLOYMENT,
      acceptedHead: PROJECT.acceptedHead,
      project: PROJECT,
    });
    const file = PROJECT.inlineSource!.files[0]!;
    expect(compiled.prompt).toContain(`\n${file.source}\n\`\`\`\``);
  });

  test("inline source fences outlast every backtick run in the source", () => {
    const file = { ...PROJECT.inlineSource!.files[0]!, source: "export const doc = `\n````\n`;\n" };
    const compiled = compileAgentPrompt(composeSource(["patch"]).composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: CLOSED_DEPLOYMENT,
      acceptedHead: PROJECT.acceptedHead,
      project: { ...PROJECT, inlineSource: { files: [file] } },
    });
    expect(compiled.prompt).toContain(`\n\`\`\`\`\`tsx\n${file.source}\n\`\`\`\`\`\n`);
  });

  test("absent inline source is omitted completely", () => {
    const compiled = compileAgentPrompt(composeSource(["patch"]).composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: CLOSED_DEPLOYMENT,
      acceptedHead: PROJECT.acceptedHead,
      project: { ...PROJECT, inlineSource: null },
    });
    expect(compiled.sections.map((section) => section.id)).not.toContain("project:inline-source");
    expect(compiled.prompt).not.toContain(PROJECT.inlineSource!.files[0]!.source);
  });

  test("project facts from another accepted head refuse before prompt compilation", () => {
    expect(() =>
      compileAgentPrompt(composeSource(["patch"]).composedPrompt, {
        snapshot: SNAPSHOT,
        deployment: CLOSED_DEPLOYMENT,
        acceptedHead: PROJECT.acceptedHead,
        project: {
          ...PROJECT,
          acceptedHead: { ...PROJECT.acceptedHead, seq: SNAPSHOT.head.seq + 1 },
        },
      }),
    ).toThrow(expect.objectContaining({ code: "invalid-attachment" }));
  });

  test("duplicate public tool names refuse", () => {
    const shared: AdvertisedToolSpecV1 = {
      name: "shared_tool",
      description: "shared",
      inputSchema: { type: "object" },
    };
    expect(() =>
      composePrompt(
        [protocol("alpha", { toolSpecs: [shared] }), protocol("zeta", { toolSpecs: [shared] })],
        instruction("brief"),
      ),
    ).toThrow(AgentPromptCompilerError);
    expect(() =>
      composePrompt(
        [protocol("alpha", { toolSpecs: [shared] }), protocol("zeta", { toolSpecs: [shared] })],
        instruction("brief"),
      ),
    ).toThrow(
      expect.objectContaining({
        code: "duplicate-tool-name",
        toolName: "shared_tool",
        message: expect.stringContaining("shared_tool"),
      }),
    );
  });

  test("a roster with template_read and without application_write, whose shapes it names, refuses", () => {
    const tool = (name: string): AdvertisedToolSpecV1 => ({
      name,
      description: name,
      inputSchema: { type: "object" },
    });
    expect(() =>
      composePrompt(
        [protocol("alpha", { toolSpecs: [tool("template_read")] })],
        instruction("brief"),
      ),
    ).toThrow(
      expect.objectContaining({
        code: "invalid-policy",
        toolName: "template_read",
        message: expect.stringContaining("needs application_write"),
      }),
    );
    const both = [tool("application_write"), tool("template_read")];
    expect(
      composePrompt(
        [protocol("alpha", { toolSpecs: both })],
        instruction("brief"),
      ).manifest.tools.map(({ name }) => name),
    ).toEqual(["application_write", "template_read"]);
  });

  test("core and protocol public-name collisions refuse", () => {
    expect(() =>
      composePrompt(
        [
          protocol("alpha", {
            toolSpecs: [
              {
                name: "get_guidance",
                description: "colliding",
                inputSchema: { type: "object" },
              },
            ],
          }),
        ],
        instruction("brief"),
        coreAuthoringToolSpecsV1(),
      ),
    ).toThrow(
      expect.objectContaining({
        code: "duplicate-tool-name",
        toolName: "get_guidance",
        message: expect.stringContaining("get_guidance"),
      }),
    );
  });

  test("prompt references to absent tools refuse", () => {
    expect(() =>
      composePrompt(
        [protocol("alpha")],
        instruction("brief", { alpha: "call missing_tool before applying" }),
      ),
    ).toThrow(
      expect.objectContaining({
        code: "absent-tool-reference",
        message: expect.stringContaining("missing_tool"),
      }),
    );
    const genericDefault = composePrompt([protocol("alpha")], instruction("default"));
    expect(genericDefault.manifest.tools.map(({ name }) => name)).toEqual(["alpha_tool"]);
    const compiled = compileAgentPrompt(genericDefault, {
      snapshot: SNAPSHOT,
      deployment: CLOSED_DEPLOYMENT,
    });
    expect(compiled.prompt).not.toMatch(
      /read_history|update_history|view_revision|restore_revision/u,
    );
  });

  test("a partial history roster still refuses references to the missing history tools", () => {
    expect(() =>
      composePrompt(
        [protocol("alpha")],
        instruction("default"),
        coreAuthoringToolSpecsV1().filter(({ name }) => name === "read_history"),
      ),
    ).toThrow(expect.objectContaining({ code: "absent-tool-reference" }));
  });

  test("the program rules follow the program tools; a roster without restore_program omits its sentence", () => {
    const program = ["attach_program", "read_programs", "restore_program"];
    const withoutPrograms = composePrompt(
      [protocol("alpha")],
      instruction("default"),
      coreAuthoringToolSpecsV1().filter(({ name }) => !program.includes(name)),
    );
    expect(
      compileAgentPrompt(withoutPrograms, { snapshot: SNAPSHOT, deployment: CLOSED_DEPLOYMENT })
        .prompt,
    ).not.toMatch(/read_programs|restore_program|KST_PROGRAM_GENERATION_REFUSED/u);

    // The application chat roster has no program restore: its rules do not teach one.
    const withoutRestore = composePrompt(
      [protocol("alpha")],
      instruction("default"),
      coreAuthoringToolSpecsV1().filter(({ name }) => name !== "restore_program"),
    );
    expect(
      withoutRestore.staticMaterial.coreSections.map((section) => section.text).join("\n\n"),
    ).not.toContain("restore_program");
  });

  test("missing required protocol rules refuse and cannot be suppressed", () => {
    expect(() => composePrompt([protocol("alpha")], instruction("brief", { alpha: "" }))).toThrow(
      expect.objectContaining({
        code: "missing-required-protocol-rules",
        message: expect.stringContaining("alpha"),
      }),
    );
    expect(() =>
      composePrompt([protocol("alpha")], instruction("brief", { alpha: "   " })),
    ).toThrow(expect.objectContaining({ code: "missing-required-protocol-rules" }));
    // An instruction set without the protocol's section refuses the same way.
    expect(() => composePrompt([protocol("beta")], instruction("brief"))).toThrow(
      expect.objectContaining({
        code: "missing-required-protocol-rules",
        message: expect.stringContaining("beta"),
      }),
    );

    const composed = composePrompt([protocol("alpha"), protocol("zeta")], instruction("brief"));
    expect(composed.staticMaterial.protocolSections.map((section) => section.text)).toEqual([
      "alpha-rules",
      "zeta-rules",
    ]);
  });

  test("static material at or above 1 MiB fails preflight before the tool-reference scan", () => {
    const oversized = `call missing_tool\n${"x".repeat(STATIC_PROMPT_PREFLIGHT_MAX_BYTES)}`;
    expect(() =>
      composePrompt([protocol("alpha")], instruction("brief", { alpha: oversized })),
    ).toThrow(
      expect.objectContaining({
        code: "static-material-too-large",
        message: expect.stringContaining("static preflight"),
      }),
    );
  });

  test("canonical schema key order does not change the manifest digest", () => {
    const left = composePrompt(
      [
        protocol("alpha", {
          toolSpecs: [
            {
              name: "alpha_tool",
              description: "alpha",
              inputSchema: { type: "object", properties: { n: { type: "number" } } },
            },
          ],
        }),
      ],
      instruction("brief"),
    );
    const right = composePrompt(
      [
        protocol("alpha", {
          toolSpecs: [
            {
              name: "alpha_tool",
              description: "alpha",
              inputSchema: { properties: { n: { type: "number" } }, type: "object" },
            },
          ],
        }),
      ],
      instruction("brief"),
    );
    expect(left.manifestDigest).toBe(right.manifestDigest);
    expect(left.manifestDigest).toBe(digestAgentToolManifest(left.manifest));
  });

  test("instruction set does not change the composed manifest or digest", () => {
    const protocols = [protocol("alpha")];
    const coreToolSpecs: readonly AdvertisedToolSpecV1[] = [
      { name: "core_tool", description: "core", inputSchema: { type: "object" } },
    ];
    const brief = composePrompt(protocols, instruction("brief"), coreToolSpecs);
    const verbose = composePrompt(protocols, instruction("verbose"), coreToolSpecs);
    expect(brief.manifest.tools.map((tool) => tool.name)).toEqual(["alpha_tool", "core_tool"]);
    expect(brief.manifestDigest).toBe(verbose.manifestDigest);
    expect(brief.manifest.tools).toEqual(verbose.manifest.tools);
  });

  test("owned manifest tool specs are deeply immutable", () => {
    const inputSchema = {
      type: "object",
      properties: { n: { type: "number" } },
    };
    const composed = composePrompt(
      [
        protocol("alpha", {
          toolSpecs: [{ name: "alpha_tool", description: "alpha", inputSchema }],
        }),
      ],
      instruction("brief"),
    );
    const owned = composed.manifest.tools[0]!.inputSchema as {
      type: string;
      properties: { n: { type: string } };
    };
    expect(Object.isFrozen(composed.manifest)).toBe(true);
    expect(Object.isFrozen(composed.manifest.tools)).toBe(true);
    expect(Object.isFrozen(composed.manifest.tools[0])).toBe(true);
    expect(Object.isFrozen(owned)).toBe(true);
    expect(Object.isFrozen(owned.properties)).toBe(true);
    expect(Object.isFrozen(owned.properties.n)).toBe(true);
    expect(() => {
      owned.properties.n.type = "string";
    }).toThrow();
    inputSchema.properties.n.type = "string";
    expect(owned.properties.n.type).toBe("number");
  });

  test("owns host-only tool metadata without rendering it into prompt text", () => {
    const marker = "private-diagnostic-projection-marker";
    const composed = composePrompt(
      [
        protocol("alpha", {
          toolSpecs: [
            {
              name: "alpha_tool",
              description: "alpha",
              inputSchema: { type: "object" },
              privateBridgeMetadata: { evidence: [marker] },
            },
          ],
        }),
      ],
      instruction("brief"),
    );
    expect(composed.manifest.tools[0]?.privateBridgeMetadata).toEqual({ evidence: [marker] });
    expect(Object.isFrozen(composed.manifest.tools[0]?.privateBridgeMetadata)).toBe(true);
    expect(JSON.stringify(composed.staticMaterial)).not.toContain(marker);
  });

  test("a grouped tool's manifest metadata adds its group beside the spec's own", () => {
    const composed = composePrompt(
      [
        protocol("alpha", {
          toolSpecs: [
            {
              name: "reprint",
              description: "reprint",
              inputSchema: { type: "object" },
              privateBridgeMetadata: { evidence: ["kept"] },
            },
            { name: "alpha_tool", description: "alpha", inputSchema: { type: "object" } },
          ],
        }),
      ],
      instruction("brief"),
    );
    const byName = new Map(composed.manifest.tools.map((tool) => [tool.name, tool]));
    expect(byName.get("reprint")?.privateBridgeMetadata).toEqual({
      evidence: ["kept"],
      [TOOL_GROUP_META_KEY]: "reprint",
    });
    expect(byName.get("alpha_tool")?.privateBridgeMetadata).toBeUndefined();
  });

  test("uncloneable tool specs refuse with a coded compiler error", () => {
    expect(AGENT_PROMPT_COMPILER_FAILURES).toContain("uncloneable-tool-spec");
    const uncloneable = {
      type: "object",
      nope: () => {},
    };
    expect(() =>
      composePrompt(
        [
          protocol("alpha", {
            toolSpecs: [{ name: "alpha_tool", description: "alpha", inputSchema: uncloneable }],
          }),
        ],
        instruction("brief"),
      ),
    ).toThrow(
      expect.objectContaining({
        code: "uncloneable-tool-spec",
        message: expect.stringContaining("alpha_tool"),
      }),
    );
    expect(() =>
      composePrompt([protocol("alpha")], instruction("brief"), [
        {
          name: "core_tool",
          description: "core",
          inputSchema: uncloneable,
        },
      ]),
    ).toThrow(expect.objectContaining({ code: "uncloneable-tool-spec" }));
  });

  test("empty protocol population refuses even when core tools are present", () => {
    expect(() => composePrompt([], instruction("brief"), coreAuthoringToolSpecsV1())).toThrow(
      expect.objectContaining({
        code: "empty-population",
      }),
    );
  });

  /** The conversation kinds whose prompts differ in the sections they render. */
  const PROMPT_KINDS: readonly {
    readonly name: string;
    readonly policy: ConversationPolicyV1;
    readonly owner?: "helm" | "application" | "program";
    readonly boundProgram?: string;
    readonly helpers?: true;
  }[] = [
    { name: "standard", policy: conversationRowPolicy(undefined), owner: "helm" },
    {
      name: "classifier helpers",
      policy: conversationRowPolicy(undefined),
      owner: "helm",
      helpers: true,
    },
    { name: "terminal", policy: TERMINAL_CONVERSATION_POLICY_V1 },
    {
      name: "application instructions",
      policy: conversationRowPolicy({ instructions: "Keep answers short." }),
    },
    { name: "reduced", policy: conversationPolicyV1("reduced") },
    { name: "program", policy: conversationPolicyV1("program"), boundProgram: "orders" },
    {
      name: "program-restricted",
      policy: NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1,
      boundProgram: "orders",
    },
  ];

  /** A deployment that serves every topic, the catalog among them. */
  function catalogDeployment() {
    const served = projectionFor(undefined);
    return withCatalogServing(
      served,
      { knowledgeId: "knowledge", membershipId: "membership", policyId: "policy" },
      { purpose: "components", topicNames: [...served.topicNames, "catalog"] },
    );
  }

  /**
   * The startup composition material of a project on `selection` (a test set's id, or a list of
   * options) of `instructionSets` (test sets, or a registry).
   */
  function kindsMaterial(
    instructionSets: readonly TestInstructionSet[] | InstructionSetRegistry,
    selection: string | readonly string[],
    deployment = catalogDeployment(),
    clientEnabled = true,
  ) {
    return createProjectAgentCompositionMaterialResolver({
      protocols: PRODUCTION_AGENT_PROTOCOL_REGISTRY,
      instructionSets: Array.isArray(instructionSets)
        ? testRegistry(instructionSets)
        : (instructionSets as InstructionSetRegistry),
    })({
      admissionRuntime: "native",
      configuration: validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        execution: { attachmentHooks: true },
        agent: {
          protocols: ["bash", "patch", "source-edit"],
          instructionSet: typeof selection === "string" ? selectionOf(selection) : [...selection],
        },
      }),
      configurationPath: "/project/karst.config.json",
      clientEnabled,
      servingProjection: deployment,
    });
  }

  /**
   * Instruction set `id` of `instructionSets` compiled for each of {@link PROMPT_KINDS}: each
   * rendered section's id and text, without its leading join delimiter. The deployment serves the
   * catalog and the project compiles attachment hooks, so the sections they gate render too;
   * `clientEnabled` false renders a project without client authoring.
   */
  function renderKinds(
    instructionSets: readonly TestInstructionSet[] | InstructionSetRegistry,
    selection: string | readonly string[],
    clientEnabled = true,
  ) {
    const deployment = catalogDeployment();
    const base = kindsMaterial(instructionSets, selection, deployment, clientEnabled);
    return new Map(
      PROMPT_KINDS.map((kind) => {
        const compiled = compileAgentPrompt(
          conversationComposedPrompt(
            kind.helpers === true ? { ...base, ...base.helpers!() } : base,
            {
              policy: kind.policy,
              ...(kind.owner === undefined ? {} : { owner: kind.owner }),
              ...(kind.boundProgram === undefined ? {} : { boundProgram: kind.boundProgram }),
            },
          ),
          {
            snapshot: SNAPSHOT,
            deployment,
            acceptedHead: DRAFTS_PROJECT.acceptedHead,
            project: DRAFTS_PROJECT,
          },
        );
        const bytes = Buffer.from(compiled.prompt, "utf8");
        let at = 0;
        const sections = compiled.sections.map((section, index) => {
          const lead = index === 0 ? 0 : PROMPT_BLOCK_SEPARATOR.length;
          const text = bytes.subarray(at + lead, at + section.byteLength).toString("utf8");
          at += section.byteLength;
          return { id: section.id, text };
        });
        return [kind.name, sections] as const;
      }),
    );
  }

  test("every default prompt section renders in some conversation kind", () => {
    // The order names every section a variant may change; one no kind renders would change nothing.
    const rendered = new Set(
      [...renderKinds([DEFAULT_INSTRUCTION_SET], "default").values()].flatMap((sections) =>
        sections.map((section) => section.id),
      ),
    );
    const unrendered = Object.values(DEFAULT_INSTRUCTION_SET.sectionOrder)
      .flatMap((places) => Object.keys(places))
      .filter((id) => !rendered.has(id));
    expect(unrendered).toEqual([]);
  });

  test("a variant changes exactly its sections, in every conversation kind where they render", () => {
    const fixture = fileURLToPath(
      new URL("fixtures/instruction-sets/every-file/prompt.md", import.meta.url),
    );
    const variant = compileInstructionSet(
      "every-file",
      readFileSync(fixture, "utf8"),
      readPromptDefaults(),
      fixture,
    ) as {
      readonly description: string;
      readonly fragments: InstructionSetDefinition["fragments"];
      readonly sectionOrder: InstructionSetDefinition["sectionOrder"];
      readonly changed: Readonly<Record<string, PromptFragment>>;
      readonly removed: readonly string[];
    };
    /** The sections the variant renders in default section `id`'s place, from its order. */
    const slotOf = (id: string) =>
      Object.values(variant.sectionOrder).find((places) => Object.hasOwn(places, id))?.[id] ?? [id];
    const sets = [
      DEFAULT_INSTRUCTION_SET,
      {
        id: "every-file",
        description: variant.description,
        fragments: variant.fragments,
        sectionOrder: variant.sectionOrder,
      },
    ];
    const defaults = renderKinds(sets, "default");
    const changed = renderKinds(sets, "every-file");
    const fixtureText = (id: string) =>
      variant.changed[id]!.map((paragraph) => paragraph.text).join(PROMPT_BLOCK_SEPARATOR);
    const seen = new Set<string>();
    for (const kind of PROMPT_KINDS) {
      const before = defaults.get(kind.name)!;
      const after = changed.get(kind.name)!;
      // The default prompt with each section replaced by its slot: removed ones dropped, and each
      // insert before or after its anchor (every anchor renders wherever its file's sections do).
      const expected = before.flatMap((section) =>
        slotOf(section.id).map((id) =>
          id === section.id ? section : { id, text: fixtureText(id) },
        ),
      );
      expect(
        after.map((section) => section.id),
        kind.name,
      ).toEqual(expected.map((section) => section.id));
      after.forEach((section, index) => {
        if (Object.hasOwn(variant.changed, section.id)) {
          seen.add(section.id);
          expect(section.text, `${kind.name} ${section.id}`).toContain("Fixture ");
          expect(section.text, `${kind.name} ${section.id}`).not.toBe(
            before.find((row) => row.id === section.id)?.text,
          );
        } else {
          expect(section.text, `${kind.name} ${section.id}`).toBe(expected[index]!.text);
        }
      });
      for (const { id } of before) if (variant.removed.includes(id)) seen.add(id);
      // A before: insert precedes its anchor and an after: insert follows it.
      const ids = after.map((section) => section.id);
      if (ids.includes("outcomes:targets"))
        expect(ids.slice(ids.indexOf("outcomes:targets") - 1).slice(0, 3), kind.name).toEqual([
          "outcomes:fixture-before",
          "outcomes:targets",
          "outcomes:fixture-insert",
        ]);
    }
    // Every change shows in some kind: each replaced or inserted section renders, and each removed
    // one renders by default.
    expect([...seen].sort()).toEqual([...Object.keys(variant.changed), ...variant.removed].sort());
  });

  test("probing is the default plus core:probing before core:building, in each project chat with ask_questions", () => {
    const marker = "Ask about open choices, then build.";
    const probing: TestInstructionSet = { id: "probing", ...INSTRUCTION_SETS["probing"]! };
    // Its table is the default's, each section the same object, plus the one inserted section.
    expect(Object.keys(probing.fragments).sort()).toEqual(
      [...Object.keys(PROMPT_FRAGMENTS), "core:probing"].sort(),
    );
    for (const [id, fragment] of Object.entries(PROMPT_FRAGMENTS))
      expect(probing.fragments[id], id).toBe(fragment);
    const sets = [DEFAULT_INSTRUCTION_SET, probing];
    const defaults = renderKinds(sets, "default");
    const asked = renderKinds(sets, "probing");
    const withBlock: string[] = [];
    for (const kind of PROMPT_KINDS) {
      const after = asked.get(kind.name)!;
      expect(
        after.filter((section) => section.id !== "core:probing"),
        kind.name,
      ).toEqual(defaults.get(kind.name));
      const at = after.findIndex((section) => section.id === "core:probing");
      if (at === -1) continue;
      withBlock.push(kind.name);
      expect(after[at + 1]?.id, kind.name).toBe("core:building");
      const block = after[at]!.text;
      expect(block.startsWith(marker), kind.name).toBe(true);
      expect(block).toContain("one ask_questions call with up to 3 questions");
      expect(block).toContain("and again whenever the work reaches a choice the request left open");
      expect(block).toContain(
        "When it returns skipped, build with each question's recommended option, ask nothing more for this request",
      );
      expect(block).toContain("these two tests replace the three tests of topic asking-the-user");
      expect(block).toContain('Example during the build: "Add a way to cancel bookings"');
      expect(block).toContain('"recommended": true');
    }
    // Every chat with ask_questions in the project role; a terminal and a program chat have none.
    expect(withBlock).toEqual([
      "standard",
      "classifier helpers",
      "application instructions",
      "reduced",
    ]);
    // The marker proves this option ran: only a combination holding it holds the text.
    for (const [id, set] of Object.entries(INSTRUCTION_SETS))
      expect(
        Object.values(set.fragments).some((fragment) =>
          fragment.some((paragraph) => paragraph.text.includes(marker)),
        ),
        id,
      ).toBe(set.selection.includes("probing"));
  });

  test("ask_questions tells every instruction set's chats to mark the best fit recommended", () => {
    for (const [id, { selection }] of Object.entries(INSTRUCTION_SETS)) {
      const composed = conversationComposedPrompt(kindsMaterial(OPTION_REGISTRY, selection), {
        policy: conversationRowPolicy(undefined),
      });
      const ask = composed.manifest.tools.find((tool) => tool.name === "ask_questions");
      expect(ask?.description, id).toContain(
        "In each question with options, mark the one option that best fits the request as recommended.",
      );
    }
  });

  test("an include line pastes the set's guidance sections into the prompt, under its conditions", async () => {
    const directory = fileURLToPath(
      new URL("fixtures/instruction-sets/guidance-include", import.meta.url),
    );
    const file = `${directory}/prompt.md`;
    const variant = compileInstructionSet(
      "guidance-include",
      readFileSync(file, "utf8"),
      readPromptDefaults(),
      file,
      variantGuidanceTopics([directory], readGuidanceTopics()),
    ) as TestInstructionSet;
    const guidance = (await variantGuidanceSet(directory)) as GuidanceSet;
    const set = {
      id: "guidance-include",
      description: variant.description,
      fragments: variant.fragments,
      sectionOrder: variant.sectionOrder,
      guidance,
    };
    // The compiled paragraphs name what they include; the registry fills them, once.
    const includes = variant.fragments["guidance:client"]!.filter((p) => p.include !== undefined);
    expect(includes.map((p) => [p.include, p.text])).toEqual([
      [{ topic: "solid", section: "What changed from 1.x (the AI footgun list)" }, ""],
      [{ topic: "gaps-and-restrictions" }, ""],
      [{ topic: "design" }, ""],
    ]);
    const included = [
      includedGuidanceV1(guidance, "solid", "What changed from 1.x (the AI footgun list)"),
      includedGuidanceV1(guidance, "gaps-and-restrictions"),
      includedGuidanceV1(guidance, "design"),
    ];
    // The set's own footgun list, not the default's, between guidance tags: its heading retitled,
    // a heading inside it one level lower, a fence's `#` line untouched.
    expect(included[0]).toBe(
      [
        '<guidance topic="solid">',
        "### solid: What changed from 1.x (the AI footgun list)",
        "",
        "Fixture footgun list: the set's own text for this section.",
        "",
        "#### Fixture subheading",
        "",
        "Fixture subsection text.",
        "",
        "```sh",
        "# a comment in a fence, not a heading",
        "```",
        "</guidance>",
      ].join("\n"),
    );
    // A whole topic is one tag pair around every section; no heading inside stays above `###`.
    const outsideFences = (text: string) => text.replace(/^```[^\n]*\n[\s\S]*?^```$/gmu, "");
    for (const [index, name] of ["solid", "gaps-and-restrictions", "design"].entries()) {
      expect(included[index]!.startsWith(`<guidance topic="${name}">\n### ${name}: `)).toBe(true);
      expect(included[index]!.endsWith("\n</guidance>")).toBe(true);
      expect(included[index]!.match(/<\/?guidance\b/gu)).toHaveLength(2);
      expect(outsideFences(included[index]!)).not.toMatch(/^#{1,2} /mu);
    }
    expect(
      includedGuidanceV1(
        DEFAULT_GUIDANCE_SET,
        "solid",
        "What changed from 1.x (the AI footgun list)",
      ),
    ).toMatch(/^#### Imports moved$/mu);
    expect(
      includedGuidanceV1(
        DEFAULT_GUIDANCE_SET,
        "solid",
        "What changed from 1.x (the AI footgun list)",
      ),
    ).not.toBe(included[0]);
    const designHeadings = guidance.topics.design!.sections.map(({ heading }) => heading);
    expect(included[2]!.match(/^### .*$/gmu)).toEqual(
      expect.arrayContaining(designHeadings.map((heading) => `### design: ${heading}`)),
    );
    expect(included[2]).not.toMatch(/^## /mu);

    const sets = [DEFAULT_INSTRUCTION_SET, set];
    const client = (id: string, clientEnabled: boolean) =>
      renderKinds(sets, id, clientEnabled)
        .get("standard")!
        .find((section) => section.id === "guidance:client");
    const on = client("guidance-include", true)!;
    expect(on.text).toBe(
      [
        "Fixture client: the following is included.",
        ...included,
        "Fixture after: text after the includes.",
      ].join("\n\n"),
    );
    // The text after the last include follows its end tag, outside every tag pair.
    expect(on.text.endsWith("</guidance>\n\nFixture after: text after the includes.")).toBe(true);
    // The section-bytes table carries the included bytes.
    const bytes = (id: string) =>
      compileAgentPrompt(
        conversationComposedPrompt(
          createProjectAgentCompositionMaterialResolver({
            protocols: PRODUCTION_AGENT_PROTOCOL_REGISTRY,
            instructionSets: testRegistry(sets),
          })({
            admissionRuntime: "native",
            configuration: validateKarstConfiguration({
              data: { database: { kind: "pglite" } },
              agent: { protocols: ["patch"], instructionSet: selectionOf(id) },
            }),
            configurationPath: "/project/karst.config.json",
            clientEnabled: true,
            servingProjection: catalogDeployment(),
          }),
          { policy: conversationRowPolicy(undefined) },
        ),
        { snapshot: SNAPSHOT, deployment: catalogDeployment() },
      ).sections.find((section) => section.id === "guidance:client")!.byteLength;
    expect(bytes("guidance-include")).toBe(Buffer.byteLength(`\n\n${on.text}`, "utf8"));
    expect(bytes("guidance-include") - bytes("default")).toBe(
      Buffer.byteLength(on.text, "utf8") - Buffer.byteLength(client("default", true)!.text, "utf8"),
    );
    // Without client authoring no include holds, and nothing is pasted.
    const off = client("guidance-include", false);
    for (const text of included) expect(off?.text ?? "").not.toContain(text);
    // A set without guidance of its own includes from the default corpus.
    const plain: TestInstructionSet = {
      id: "plain",
      description: set.description,
      fragments: set.fragments,
      sectionOrder: set.sectionOrder,
    };
    const plainClient = renderKinds([DEFAULT_INSTRUCTION_SET, plain], "plain")
      .get("standard")!
      .find((section) => section.id === "guidance:client")!;
    expect(plainClient.text).toContain(
      includedGuidanceV1(
        DEFAULT_GUIDANCE_SET,
        "solid",
        "What changed from 1.x (the AI footgun list)",
      ),
    );
  });

  test("registering a set refuses an include of text only some deployments are served", () => {
    const including = (include: { topic: string; section?: string }) => () =>
      testRegistry([
        {
          ...DEFAULT_INSTRUCTION_SET,
          id: "gated",
          fragments: {
            ...DEFAULT_INSTRUCTION_SET.fragments,
            "guidance:client": [{ when: [], text: "", include }],
          },
        },
      ]);
    // A gated section, a section holding a gated passage, and names the corpus lacks.
    expect(including({ topic: "programs", section: "Request identity" })).toThrow(
      /instruction set \["gated"\] section guidance:client: .*served only to some deployments/u,
    );
    expect(including({ topic: "templates" })).toThrow(/holds a passage served only to some/u);
    expect(including({ topic: "no-such-topic" })).toThrow(/is not a guidance topic/u);
    expect(including({ topic: "solid", section: "No such" })).toThrow(/has no section "No such"/u);
    expect(including({ topic: "solid", section: "Effects" })).not.toThrow();
  });
});
