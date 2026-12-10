/**
 * Rendered system prompts: the exact prompt each production conversation kind compiles, checked in
 * as Markdown under `packages/authoring-surface/prompts/rendered/` so a person can read it whole
 * and every prompt change shows up as a prose diff. `rendered/variants/` holds a kind with one
 * project setting or fact changed, so the paragraphs that setting selects show up too; the tool list
 * (`rendered/tools.md`) covers the kinds only. A grouped tool is marked with its group: the model is
 * declared it only after `load_tools`, which each kind declares from its grant, loads that group.
 * `rendered/instruction-sets/<id>/` holds every kind and setting again for each registered variant
 * instruction set, as a project on that set compiles it, and under `guidance/` each guidance topic
 * the set changes, as `get_guidance` serves it whole.
 *
 * Each case composes the way `runtime.ts` does: the scaffold's configuration, the default serving
 * projection, `compileConversationGrant` over the bound composition (with the classifier helpers
 * where the case says so), and project facts from the default starter through
 * `composeProjectAgentAttachmentFacts` when the policy renders them.
 *
 * Regenerate after a prompt change:
 *   pnpm --filter @karst/project-service exec vitest run test/agent-prompt-renders.test.ts -u
 */
import { sourceContentHash } from "@karst/nf-transform/project-correspondence";
import type { FinalProjectHeadRefV2 } from "@karst/authoring";
import { DEFAULT_STARTER, readStarter } from "@karst/catalog/starters";
import { compileAgentPrompt } from "@karst/authoring-surface/agent-prompt-compiler";
import { PROMPT_BLOCK_SEPARATOR } from "../../authoring-surface/src/prompt-fragment.js";
import type { ProtocolHost } from "@karst/authoring-surface/final-protocol-host";
import {
  modelToolParametersV1,
  TOOL_GROUP_META_KEY,
  type AdvertisedToolSpecV1,
} from "../../authoring-surface/src/final-authoring-surface.js";
import {
  loadToolsSpecV1,
  TOOL_GROUPS,
  TOOLS_DECLARED_TOGETHER,
} from "../../authoring-surface/src/tool-groups.js";
import { planToolGrantedV1, updatePlanSpecV1 } from "../../authoring-surface/src/plan-tool.js";
import type { AgentPromptProjectFacts } from "../../authoring-surface/src/agent-project-guidance.js";
import { describe, expect, it } from "vitest";

import { DEFAULT_GUIDANCE_SET, projectionFor } from "../../authoring-surface/src/serving.js";
import {
  bindProjectAgentComposition,
  compileConversationGrant,
  createProjectAgentCompositionMaterial,
  PRODUCTION_INSTRUCTION_SET_REGISTRY,
} from "../src/agent-composition.js";
import {
  conversationPolicyV1,
  conversationRowPolicy,
  NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1,
  TERMINAL_CONVERSATION_POLICY_V1,
  type ConversationPolicyV1,
} from "../src/conversation-policy.js";
import { validateKarstConfiguration } from "../src/definition.js";
import { composeProjectAgentAttachmentFacts } from "../src/project-agent-attachment-facts.js";
import { appConfigNorm } from "./helpers/app-config-norm.js";
import { CHECKOUT_STARTERS } from "./checkout-starters.js";

/** The protocols `karst create` writes into karst.config.json. */
const SCAFFOLD_PROTOCOLS = ["bash", "patch", "source-edit"] as const;
const PROGRAM_ID = "sales-dashboard";
const RENDERED_DIR = "../../authoring-surface/prompts/rendered";
const SEPARATOR_BYTES = Buffer.byteLength(PROMPT_BLOCK_SEPARATOR, "utf8");
const SECTION_MARKER = /^<!-- section: [^\n]* -->\n/gmu;
const BYTES_MEASURE =
  "a tool's description plus its model schema (`modelToolParametersV1`) as compact JSON, in UTF-8 bytes";

interface RenderCase {
  readonly file: string;
  readonly title: string;
  readonly summary: string;
  readonly policy: ConversationPolicyV1;
  /** The row owner its binding names; a terminal attachment names none. */
  readonly owner?: "helm" | "application" | "program";
  readonly protocols?: readonly string[];
  readonly boundProgram?: string;
  /** The attachment is granted while classifier helpers are enabled (adds resolve_target). */
  readonly helpers?: boolean;
  /** A variant (under `variants/`): the kind it changes, and the one change. */
  readonly variantOf?: { readonly file: string; readonly change: string };
  /** The deployment posture; default `projectionFor(undefined)`'s. */
  readonly deployment?: Parameters<typeof projectionFor>[0];
  /** The client capability; default enabled. */
  readonly clientEnabled?: false;
  /** The host has photo search and `agent.network` is `"full"`. */
  readonly photoSearch?: true;
  /** A change to the starter's project facts. */
  readonly facts?: (facts: AgentPromptProjectFacts) => AgentPromptProjectFacts;
}

const CASES: readonly RenderCase[] = [
  {
    file: "standard.md",
    title: "Standard chat",
    summary:
      "The standard policy, with the question tools, in Helm's own chat (no row owner), which also holds attachment_save. An application chat whose row stores no policy gets the same prompt without attachment_save.",
    policy: conversationRowPolicy(undefined),
    owner: "helm",
  },
  {
    file: "standard-classifier-helpers.md",
    title: "Standard chat with classifier helpers",
    summary: "The standard chat granted while classifier helpers are enabled.",
    policy: conversationRowPolicy(undefined),
    owner: "helm",
    helpers: true,
  },
  {
    file: "terminal.md",
    title: "Terminal attachment",
    summary: "A terminal attachment: the standard policy without a question host.",
    policy: TERMINAL_CONVERSATION_POLICY_V1,
  },
  {
    file: "reduced.md",
    title: "Reduced chat",
    summary: "The reduced policy: an application chat whose row stores the reduced preset.",
    policy: conversationPolicyV1("reduced"),
    owner: "application",
  },
  {
    file: "program.md",
    title: "Program chat",
    summary:
      "The program preset, bound to one program, with the project target granted (agent.programChatProjectSource, the default): what an author's program chat gets.",
    policy: conversationPolicyV1("program"),
    owner: "program",
    boundProgram: PROGRAM_ID,
  },
  {
    file: "program-restricted.md",
    title: "Program chat (restricted)",
    summary:
      "The program preset restricted to its own program: no project target, no attachment tools, curl refuses private and loopback addresses, no project activity notices, and held operations cannot be confirmed. What a signed-in user's chat on their program gets.",
    policy: NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1,
    owner: "program",
    boundProgram: PROGRAM_ID,
  },
];

const STANDARD = CASES[0]!;
/** Each variant changes one setting or fact of a kind. */
const VARIANTS: readonly RenderCase[] = [
  {
    ...STANDARD,
    file: "variants/standard--accounts-on.md",
    title: "Standard chat, accounts on",
    variantOf: {
      file: STANDARD.file,
      change: "accounts on (`auth.enabled`), with collections that declare no `access` rule.",
    },
    deployment: { authEnabled: true, storageEnabled: false, authSignup: "invite" },
    facts: (facts) => ({
      ...facts,
      noAccessCollections: Object.freeze({ names: Object.freeze(["notes", "tasks"]), omitted: 1 }),
    }),
  },
  {
    ...STANDARD,
    file: "variants/standard--file-pages.md",
    title: "Standard chat, file-page routing",
    variantOf: {
      file: STANDARD.file,
      change: "`routing` configured with file pages under src/routes.",
    },
    facts: (facts) => ({
      ...facts,
      routing: Object.freeze({ directory: "src/routes", pages: "files" as const }),
    }),
  },
  {
    ...STANDARD,
    file: "variants/standard--no-client.md",
    title: "Standard chat, client disabled",
    variantOf: { file: STANDARD.file, change: "the client capability disabled." },
    clientEnabled: false,
  },
  {
    ...STANDARD,
    file: "variants/standard--application-instructions.md",
    title: "Standard chat with application instructions",
    variantOf: {
      file: STANDARD.file,
      change: "an application chat whose row stores instructions (no attachment_save).",
    },
    owner: "application",
    policy: conversationRowPolicy({
      instructions: "You are the help assistant of this task app. Keep answers short.",
    }),
  },
  {
    ...STANDARD,
    file: "variants/standard--patch-only.md",
    title: "Standard chat, patch only",
    variantOf: { file: STANDARD.file, change: "a project that selects only the patch protocol." },
    protocols: ["patch"],
  },
  {
    ...STANDARD,
    file: "variants/standard--source-edit-only.md",
    title: "Standard chat, source edit only",
    variantOf: {
      file: STANDARD.file,
      change: "a project that selects only the source-edit protocol.",
    },
    protocols: ["source-edit"],
  },
  {
    ...STANDARD,
    file: "variants/standard--photo-search.md",
    title: "Standard chat, photo search",
    variantOf: {
      file: STANDARD.file,
      change:
        'a host with photo search and `agent.network: "full"` (adds photo_search and photo_use).',
    },
    photoSearch: true,
  },
];

const HEAD: FinalProjectHeadRefV2 = Object.freeze({
  sessionId: "session-1",
  walEpoch: "epoch-1",
  seq: 1,
  projectId: `npr2_b3:${"2".repeat(32)}`,
});
const DIGEST = `b3:${"1".repeat(32)}` as const;
const SNAPSHOT = Object.freeze({
  revision: 3 as const,
  head: HEAD,
  accepted: Object.freeze({
    acceptedRevisionId: `apr2_b3:${"3".repeat(32)}` as const,
    acceptedRecordId: `aprr3_b3:${"4".repeat(32)}` as const,
  }),
  derivationContextId: `dc1_b3:${"5".repeat(32)}` as const,
});

/** The tools' handlers are never called: a render reads only the manifest and the prompt. */
const UNUSED_HOST: ProtocolHost = {
  sourceTargetHost: {
    observe: async () => {
      throw new Error("unused");
    },
    mutate: async () => {
      throw new Error("unused");
    },
    recover: async () => null,
  },
  acceptedSource: async () => null,
  photoTools: {
    photo_search: async () => {
      throw new Error("unused");
    },
    photo_use: async () => {
      throw new Error("unused");
    },
  },
};

/** The default starter's accepted source and publication, projected as an attachment does. */
async function starterProjectFacts(clientEnabled: boolean) {
  const files = await Promise.all(
    readStarter(DEFAULT_STARTER, CHECKOUT_STARTERS).files.map(async (file) => {
      const bytes = new TextEncoder().encode(file.content);
      return Object.freeze({ path: file.path, bytes, contentHash: await sourceContentHash(bytes) });
    }),
  );
  return composeProjectAgentAttachmentFacts({
    source: Object.freeze({
      revision: 1 as const,
      snapshot: SNAPSHOT,
      files: Object.freeze(files.sort((left, right) => left.path.localeCompare(right.path))),
    }),
    acceptedNorm: appConfigNorm(
      readStarter(DEFAULT_STARTER, CHECKOUT_STARTERS).files.map((file) => ({
        path: file.path,
        source: file.content,
      })),
    ),
    publication: Object.freeze({
      acceptedHead: HEAD,
      carrier: Object.freeze({ path: "src/app.tsx", moduleId: "module-1" }),
      stylesheetGraph: Object.freeze({
        selectedEntries: Object.freeze(["src/app.css"]),
        graphId: "graph-1",
        compileInputId: `sci2_b3:${"4".repeat(32)}`,
        artifactId: DIGEST,
        cssDigest: DIGEST,
      }),
    }),
    clientEnabled,
    workingDraft: Object.freeze({ served: true as const }),
  });
}

interface Rendered {
  readonly markdown: string;
  readonly prompt: string;
  readonly tools: readonly AdvertisedToolSpecV1[];
  /** `load_tools` as this kind declares it; undefined when the grant holds no grouped tool. */
  readonly loader: AdvertisedToolSpecV1 | undefined;
  /** `update_plan`, which the bridge declares to the project role; undefined for a program chat. */
  readonly plan: AdvertisedToolSpecV1 | undefined;
}

/** The group the manifest names for `spec`; undefined for a tool declared from the start. */
const groupOf = (spec: AdvertisedToolSpecV1): string | undefined =>
  spec.privateBridgeMetadata?.[TOOL_GROUP_META_KEY] as string | undefined;

/** What declaring `spec` costs: {@link BYTES_MEASURE}. */
const declaredBytes = (spec: AdvertisedToolSpecV1): number =>
  Buffer.byteLength(spec.description, "utf8") +
  Buffer.byteLength(JSON.stringify(modelToolParametersV1(spec.inputSchema)), "utf8");

/** The declared tools (`load_tools` and `update_plan` included) and the deferred ones, with their bytes. */
function declaration(
  tools: readonly AdvertisedToolSpecV1[],
  loader: AdvertisedToolSpecV1 | undefined,
  plan: AdvertisedToolSpecV1 | undefined,
) {
  const deferred = tools.filter((spec) => groupOf(spec) !== undefined);
  const declared = [
    ...tools.filter((spec) => groupOf(spec) === undefined),
    ...(loader === undefined ? [] : [loader]),
    ...(plan === undefined ? [] : [plan]),
  ];
  const sum = (specs: readonly AdvertisedToolSpecV1[]) =>
    specs.reduce((total, spec) => total + declaredBytes(spec), 0);
  return {
    declared: declared.length,
    declaredBytes: sum(declared),
    deferred: deferred.length,
    deferredBytes: sum(deferred),
    groups: new Set(deferred.map(groupOf)).size,
    ungroupedBytes: sum(tools),
  };
}

/** Each registered instruction option, selected alone and rendered under `instruction-sets/<id>/`. */
const INSTRUCTION_SET_IDS = PRODUCTION_INSTRUCTION_SET_REGISTRY.options.map(({ id }) => id);
/** The selection of render option `id`; `default` selects none. */
const selectionOf = (id: string): readonly string[] => (id === "default" ? [] : [id]);

async function render(entry: RenderCase, instructionSet = "default"): Promise<Rendered> {
  const protocols = entry.protocols ?? SCAFFOLD_PROTOCOLS;
  const deployment = projectionFor(entry.deployment);
  const clientEnabled = entry.clientEnabled !== false;
  const material = createProjectAgentCompositionMaterial({
    admissionRuntime: "native",
    configuration: validateKarstConfiguration({
      data: { database: { kind: "sqlite" } },
      agent: {
        protocols,
        instructionSet: [...selectionOf(instructionSet)],
        ...(entry.photoSearch === undefined ? {} : { network: "full" }),
      },
    }),
    configurationPath: "/project/karst.config.json",
    clientEnabled,
    photoSearch: entry.photoSearch === true,
    servingProjection: deployment,
  });
  const bound = bindProjectAgentComposition(
    material,
    UNUSED_HOST,
    entry.helpers === true
      ? { resolveTarget: async () => ({ outcome: "none-fits" }) as never }
      : {},
  );
  const grant = compileConversationGrant(bound, {
    policy: entry.policy,
    ...(entry.owner === undefined ? {} : { owner: entry.owner }),
    ...(entry.boundProgram === undefined ? {} : { boundProgram: entry.boundProgram }),
  });
  const rendersFacts = entry.policy.prompt.projectFacts || entry.policy.prompt.inlineSource;
  const starter = rendersFacts ? await starterProjectFacts(clientEnabled) : undefined;
  const project =
    starter === undefined || entry.facts === undefined ? starter : entry.facts(starter);
  const compiled = compileAgentPrompt(grant.composedPrompt, {
    snapshot: SNAPSHOT,
    deployment,
    ...(project === undefined ? {} : { acceptedHead: project.acceptedHead, project }),
  });

  // Split the prompt back into its sections: UTF-8 byte lengths, each after the first counting the
  // blank line that separates it from the one before.
  const bytes = Buffer.from(compiled.prompt, "utf8");
  const bodies: string[] = [];
  let offset = 0;
  for (const [index, section] of compiled.sections.entries()) {
    const start = offset + (index === 0 ? 0 : SEPARATOR_BYTES);
    offset += section.byteLength;
    bodies.push(bytes.subarray(start, offset).toString("utf8"));
  }
  const tools = grant.manifest.tools;
  const loader = loadToolsSpecV1(tools.map((tool) => tool.name));
  const plan = planToolGrantedV1(entry.policy.prompt.role) ? updatePlanSpecV1() : undefined;
  const sizes = declaration(tools, loader, plan);
  const promptBytes = Buffer.byteLength(compiled.prompt, "utf8");
  // A variant sits one directory below the kinds, and an instruction set's renders two below the
  // tool list.
  const up = entry.variantOf === undefined ? "" : "../";
  const option = PRODUCTION_INSTRUCTION_SET_REGISTRY.options.find(
    ({ id }) => id === instructionSet,
  );
  const toolsUp = instructionSet === "default" ? up : `${up}../../`;
  const planned =
    plan === undefined ? "" : ` and [\`update_plan\`](${toolsUp}tools.md#update_plan)`;
  const variantLine =
    entry.variantOf === undefined
      ? []
      : [
          `- Variant of [${entry.variantOf.file.replace(/\.md$/u, "")}](${up}${entry.variantOf.file}): ${entry.variantOf.change}`,
        ];
  const setLine =
    instructionSet === "default"
      ? []
      : [
          `- Instruction set: \`${instructionSet}\` (${option?.description ?? ""}); the default set's render: [${entry.file.replace(/\.md$/u, "")}](${toolsUp}${entry.file})`,
        ];
  const markdown = [
    "<!--",
    "GENERATED by packages/project-service/test/agent-prompt-renders.test.ts. Do not edit.",
    "Regenerate: pnpm --filter @karst/project-service exec vitest run test/agent-prompt-renders.test.ts -u",
    "Below the rule, the prompt is exact once the `<!-- section: … -->` lines are removed.",
    "-->",
    "",
    `# ${entry.title}`,
    "",
    entry.summary,
    "",
    ...setLine,
    ...variantLine,
    `- Policy: \`${entry.policy.preset}\`, role \`${entry.policy.prompt.role}\`${entry.boundProgram === undefined ? "" : `, bound program \`${entry.boundProgram}\``}`,
    `- Protocols: ${protocols.map((id) => `\`${id}\``).join(", ")}`,
    `- Project facts: ${project === undefined ? "none" : `starter \`${DEFAULT_STARTER}\``}`,
    `- Prompt: ${String(promptBytes)} bytes, \`${compiled.digest}\` (the name of its \`.karst/logs/agent-prompts/\` file)`,
    `- Tools (${String(tools.length)}, descriptions and input schemas in [tools.md](${toolsUp}tools.md); a deferred tool shows its group): ${tools
      .map((tool) => {
        const group = groupOf(tool);
        return `[\`${tool.name}\`](${toolsUp}tools.md#${tool.name})${group === undefined ? "" : ` (\`${group}\`)`}`;
      })
      .join(", ")}`,
    loader === undefined
      ? `- Declared: ${String(sizes.declared)} tools${plan === undefined ? "" : ` with [\`update_plan\`](${toolsUp}tools.md#update_plan)`}, ${String(sizes.declaredBytes)} bytes; none deferred`
      : `- Declared: ${String(sizes.declared)} tools with [\`load_tools\`](${toolsUp}tools.md#load_tools)${planned}, ${String(sizes.declaredBytes)} bytes; deferred until \`load_tools\` loads their group: ${String(sizes.deferred)} tools in ${String(sizes.groups)} groups, ${String(sizes.deferredBytes)} bytes (measured as [tools.md](${toolsUp}tools.md) says)`,
    "",
    "| Section | Bytes |",
    "| --- | ---: |",
    ...compiled.sections.map((section) => `| \`${section.id}\` | ${String(section.byteLength)} |`),
    "",
    "---",
    "",
    compiled.sections
      .map((section, index) => `<!-- section: ${section.id} -->\n${bodies[index]!}`)
      .join(PROMPT_BLOCK_SEPARATOR),
    "",
  ].join("\n");
  return { markdown, prompt: compiled.prompt, tools, loader, plan };
}

/**
 * Every tool the cases advertise, once, with the description and input schema the model receives
 * and the cases that advertise it. A tool whose spec differs between cases lists each variant. The
 * schema is the one the Pi extension hands the model (`modelToolParametersV1`), not the full input
 * schema argument validation uses.
 */
function renderTools(
  rendered: readonly {
    readonly entry: RenderCase;
    readonly tools: readonly AdvertisedToolSpecV1[];
    readonly loader: AdvertisedToolSpecV1 | undefined;
    readonly plan: AdvertisedToolSpecV1 | undefined;
  }[],
): string {
  const byName = new Map<string, Map<string, { spec: AdvertisedToolSpecV1; cases: string[] }>>();
  for (const { entry, tools, loader, plan } of rendered) {
    for (const spec of [
      ...tools,
      ...(loader === undefined ? [] : [loader]),
      ...(plan === undefined ? [] : [plan]),
    ]) {
      const variants = byName.get(spec.name) ?? new Map();
      byName.set(spec.name, variants);
      const key = JSON.stringify({ description: spec.description, inputSchema: spec.inputSchema });
      const variant = variants.get(key) ?? { spec, cases: [] };
      variants.set(key, variant);
      variant.cases.push(entry.file.replace(/\.md$/u, ""));
    }
  }
  const caseLink = (name: string) => `[${name}](${name}.md)`;
  const variantBody = (spec: AdvertisedToolSpecV1) => [
    spec.description,
    "",
    "<details><summary>Input schema</summary>",
    "",
    "```json",
    JSON.stringify(modelToolParametersV1(spec.inputSchema), null, 2),
    "```",
    "",
    "</details>",
  ];
  const names = [...byName.keys()].sort();
  const standard = rendered.find(({ entry }) => entry === STANDARD)!;
  const sizes = declaration(standard.tools, standard.loader, standard.plan);
  return [
    "<!--",
    "GENERATED by packages/project-service/test/agent-prompt-renders.test.ts. Do not edit.",
    "Regenerate: pnpm --filter @karst/project-service exec vitest run test/agent-prompt-renders.test.ts -u",
    "-->",
    "",
    "# Agent tools",
    "",
    "Every tool the rendered conversations advertise, with the description and input schema the model receives beside the system prompt. The schema is the model's: value limits are dropped and a union's object arms merge; argument validation uses the full schema and refuses KST_SOURCE_REQUEST_INVALID naming the field.",
    "",
    "A tool in a group (`prompts/tool-groups.md`) is deferred: the model is declared it only after [`load_tools`](#load_tools), which every conversation with a grouped tool declares, loads its group.",
    "",
    `The [standard](standard.md) conversation declares ${String(sizes.declared)} tools in ${String(sizes.declaredBytes)} bytes, \`load_tools\` and \`update_plan\` included, and defers ${String(sizes.deferred)} tools in ${String(sizes.groups)} groups, ${String(sizes.deferredBytes)} bytes. Declaring all ${String(standard.tools.length)} of its granted tools, without \`load_tools\`, would take ${String(sizes.ungroupedBytes + declaredBytes(standard.plan!))} bytes with \`update_plan\`. Bytes are ${BYTES_MEASURE}.`,
    "",
    ...names.flatMap((name) => {
      const variants = [...byName.get(name)!.values()];
      const group = groupOf(variants[0]!.spec);
      return [
        `## ${name}`,
        "",
        ...(group === undefined
          ? []
          : [
              `Deferred: group \`${group}\`, declared once [\`load_tools\`](#load_tools) loads it.`,
              "",
            ]),
        ...(variants.length === 1
          ? [
              `Advertised in: ${variants[0]!.cases.map(caseLink).join(", ")}`,
              "",
              ...variantBody(variants[0]!.spec),
            ]
          : variants.flatMap((variant, index) => [
              `### Variant ${String(index + 1)}: ${variant.cases.map(caseLink).join(", ")}`,
              "",
              ...variantBody(variant.spec),
              "",
            ])),
        "",
      ];
    }),
  ].join("\n");
}

describe("rendered agent system prompts", () => {
  it("tools.md", async () => {
    const rendered = await Promise.all(
      CASES.map(async (entry) => {
        const { tools, loader, plan } = await render(entry);
        return { entry, tools, loader, plan };
      }),
    );
    // The photo tools, which only a variant advertises.
    const photos = VARIANTS.find((entry) => entry.photoSearch === true)!;
    const advertised = new Set(rendered.flatMap(({ tools }) => tools.map((tool) => tool.name)));
    rendered.push({
      entry: photos,
      tools: (await render(photos)).tools.filter((tool) => !advertised.has(tool.name)),
      loader: undefined,
      plan: undefined,
    });
    await expect(renderTools(rendered)).toMatchFileSnapshot(`${RENDERED_DIR}/tools.md`);
  });

  it("every advertised tool's group metadata is its TOOL_GROUPS group", async () => {
    const expected = new Map(
      TOOL_GROUPS.flatMap((group) => group.tools.map((tool) => [tool, group.id] as const)),
    );
    const seen = new Set<string>();
    for (const entry of [...CASES, ...VARIANTS]) {
      for (const spec of (await render(entry)).tools) {
        seen.add(spec.name);
        expect({ tool: spec.name, group: groupOf(spec) }).toEqual({
          tool: spec.name,
          group: expected.get(spec.name),
        });
      }
    }
    // Every group member is advertised somewhere, so each one is held to its group above.
    expect([...expected.keys()].filter((tool) => !seen.has(tool))).toEqual([]);
  });

  it("every advertised tool's model schema has no $defs or $ref, and keeps every description its input schema has", async () => {
    /** Every `description` string of a schema; a property named `description` is a field. */
    const descriptions = (node: unknown, out: string[] = [], properties = false): string[] => {
      if (Array.isArray(node)) for (const item of node) descriptions(item, out);
      else if (node !== null && typeof node === "object") {
        for (const [key, value] of Object.entries(node)) {
          if (!properties && key === "description" && typeof value === "string") out.push(value);
          else if (properties || !["const", "enum"].includes(key))
            descriptions(value, out, ["properties", "$defs", "patternProperties"].includes(key));
        }
      }
      return out;
    };
    const missing: string[] = [];
    for (const entry of [...CASES, ...VARIANTS]) {
      const { tools, loader, plan } = await render(entry);
      const specs = [
        ...tools,
        ...(loader === undefined ? [] : [loader]),
        ...(plan === undefined ? [] : [plan]),
      ];
      for (const spec of specs) {
        const declared = JSON.stringify(modelToolParametersV1(spec.inputSchema));
        expect(declared, spec.name).not.toMatch(/"\$(?:ref|defs)"/u);
        // A named shape's members are commented in the type its set's first tool declares.
        const definer = TOOLS_DECLARED_TOGETHER.find((set) => set.includes(spec.name))?.[0];
        const read = [
          ...descriptions(JSON.parse(declared)),
          spec.description,
          specs.find((tool) => tool.name === definer)?.description ?? "",
        ];
        for (const text of descriptions(spec.inputSchema))
          if (!read.some((where) => where.includes(text))) missing.push(`${spec.name}: ${text}`);
      }
    }
    expect([...new Set(missing)]).toEqual([]);
  });

  it.each([...CASES, ...VARIANTS])("$file", async (entry) => {
    const { markdown, prompt } = await render(entry);
    const body = markdown.slice(markdown.indexOf("\n---\n\n") + "\n---\n\n".length, -1);
    // The checked-in render is the prompt itself, plus the section marker lines.
    expect(body.replace(SECTION_MARKER, "")).toBe(prompt);
    await expect(markdown).toMatchFileSnapshot(`${RENDERED_DIR}/${entry.file}`);
  });

  describe.each(INSTRUCTION_SET_IDS)("instruction set %s", (id) => {
    // Photo search changes the tool list, the same in every set, and the guidance a set includes.
    const includes = Object.values(
      PRODUCTION_INSTRUCTION_SET_REGISTRY.resolve(selectionOf(id)).fragments,
    ).some((paragraphs) => paragraphs.some((paragraph) => paragraph.include !== undefined));
    const entries = [...CASES, ...VARIANTS].filter(
      (entry) => entry.photoSearch !== true || includes,
    );
    it.each(entries)("$file", async (entry) => {
      const { markdown, prompt } = await render(entry, id);
      const body = markdown.slice(markdown.indexOf("\n---\n\n") + "\n---\n\n".length, -1);
      expect(body.replace(SECTION_MARKER, "")).toBe(prompt);
      await expect(markdown).toMatchFileSnapshot(
        `${RENDERED_DIR}/instruction-sets/${id}/${entry.file}`,
      );
    });

    // Each topic whose guidance the set changes, whole; a topic it leaves is the default's object.
    const guidance =
      PRODUCTION_INSTRUCTION_SET_REGISTRY.resolve(selectionOf(id)).guidance ?? DEFAULT_GUIDANCE_SET;
    const changed = Object.keys(guidance.topics).filter(
      (topic) => guidance.topics[topic] !== DEFAULT_GUIDANCE_SET.topics[topic],
    );
    it.skipIf(changed.length === 0).each(changed)("guidance/%s.md", async (topic) => {
      await expect(
        [
          "<!--",
          "GENERATED by packages/project-service/test/agent-prompt-renders.test.ts. Do not edit.",
          `Topic ${topic} as instruction set ${id} serves it whole (guidance version ${guidance.version}).`,
          "-->",
          "",
          guidance.topics[topic]!.text,
        ].join("\n"),
      ).toMatchFileSnapshot(`${RENDERED_DIR}/instruction-sets/${id}/guidance/${topic}.md`);
    });
  });
});
