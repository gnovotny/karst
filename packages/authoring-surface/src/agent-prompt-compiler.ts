/**
 * Deterministic prompt and artifact compiler.
 *
 * Composes static prompt material and a canonical tool manifest from
 * protocol-neutral core tool specs, protocol definitions, an instruction set,
 * and global restrictions. Core tools join duplicate-name rejection,
 * public-name order, and the manifest digest, and emit no protocol contract.
 * Exact prompt bytes and the prompt digest are produced only after attachment
 * facts. Static material is preflighted against 1 MiB before the tool-reference
 * scan; that preflight is not the encoded attachment-reply bound.
 */

import {
  decodeProjectSnapshotV3,
  encodeProjectSnapshotV3,
  type ProjectSnapshotV3,
} from "@karst/authoring/project-authoring-wire";
import { sha256 } from "@karst/crypto";
import { workTimed } from "@karst/crypto/work";

import type { AgentProtocolDefinition, InstructionSetDefinition } from "./agent-protocol-registry";
import {
  applicationInstructionsPromptSectionsV1,
  unavailableToolsPromptRuleV1,
  joinPromptFragments,
  type AgentPromptRoleV1,
  type AgentPromptStaticMaterial,
} from "./agent-prompt-fragments";
import {
  PROMPT_BLOCK_SEPARATOR,
  promptFileSectionsV1,
  promptFragmentContextV1,
  promptSlotV1,
  renderPromptSections,
  renderStandalonePromptSectionsV1,
  type PromptInstructionsV1,
  type PromptSectionV1,
} from "./prompt-fragment";
import { TOOL_GROUP_META_KEY, type AdvertisedToolSpecV1 } from "./final-authoring-surface.js";
import { planToolGrantedV1, UPDATE_PLAN_TOOL_NAME } from "./plan-tool";
import { ownProgramId } from "./program-id.js";
import type { ServingProjection } from "./serving";
import { LOAD_TOOLS_TOOL_NAME, TOOLS_DECLARED_TOGETHER, toolGroupOfV1 } from "./tool-groups";
import {
  renderGuidanceRetrieval,
  renderInlineSource,
  renderProjectFacts,
  renderProjectStyling,
  type AgentPromptProjectFacts,
} from "./agent-project-guidance";

export type { AgentPromptRoleV1, AgentPromptStaticMaterial } from "./agent-prompt-fragments";
export type { AgentPromptProjectFacts } from "./agent-project-guidance";
export {
  INSTRUCTION_OPTION_GROUPS,
  INSTRUCTION_OPTIONS,
  INSTRUCTION_SETS,
} from "./prompt-fragments.gen";
export {
  INLINE_SOURCE_MAX_BYTES,
  INLINE_SOURCE_MAX_FILES,
  REQUIRED_SOLID_SECTION,
} from "./agent-project-guidance";

export const AGENT_PROMPT_COMPILER_FAILURES = Object.freeze([
  "duplicate-tool-name",
  "absent-tool-reference",
  "missing-required-protocol-rules",
  "empty-population",
  "static-material-too-large",
  "invalid-attachment",
  "uncloneable-tool-spec",
  "invalid-policy",
] as const);

export type AgentPromptCompilerFailure = (typeof AGENT_PROMPT_COMPILER_FAILURES)[number];

export class AgentPromptCompilerError extends Error {
  readonly toolName: string | undefined;

  constructor(
    readonly code: AgentPromptCompilerFailure,
    message: string,
    toolName?: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "AgentPromptCompilerError";
    this.toolName = toolName;
  }
}

/** Static composition preflight; not the encoded attachment-reply bound. */
export const STATIC_PROMPT_PREFLIGHT_MAX_BYTES = 1024 * 1024;

export const AGENT_TOOL_MANIFEST_DIGEST_SCHEMA = "karst.mcp/agent-tool-manifest/1" as const;

/**
 * The prompt part of a conversation policy. A
 * project-service `ConversationPolicyV1` is one: pass it as is.
 */
export interface AgentPromptPolicyV1 {
  /** Standard roster tools the grant omits; the prompt describes them as not available. */
  readonly excludedTools: ReadonlySet<string>;
  readonly prompt: {
    /** `program`: the program role, targets and working rules replace the project role and work routing. */
    readonly role: AgentPromptRoleV1;
    /** Accepted project facts and styling. */
    readonly projectFacts: boolean;
    /** The complete accepted source, when it is small. */
    readonly inlineSource: boolean;
    /** The application-user framing section, after every Karst rule. */
  };
  /** The grant admits the project target; only a program conversation can lack it (`agent.programChatProjectSource`). */
  readonly projectTarget: boolean;
  /** The application's "Application instructions" section, last. */
  readonly instructions?: string;
}

/** The standard policy: every compiler input that names no policy. */
const STANDARD_AGENT_PROMPT_POLICY_V1: AgentPromptPolicyV1 = Object.freeze({
  excludedTools: Object.freeze(new Set<string>()),
  prompt: Object.freeze({
    role: "project" as const,
    projectFacts: true,
    inlineSource: true,
  }),
  projectTarget: true,
});

const TOOL_REFERENCE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g;
const UTF8 = new TextEncoder();

export interface CanonicalAgentToolManifest {
  readonly tools: readonly AdvertisedToolSpecV1[];
}

export interface ComposedAgentPrompt {
  readonly protocolIds: readonly string[];
  /** The instruction set every section renders from: its table and its section order. */
  readonly instructionSet: InstructionSetDefinition;
  readonly manifest: CanonicalAgentToolManifest;
  /**
   * Digest of `manifest`, computed on first read and retained: a project composes its prompt
   * at open, but only an agent grant reads the digest.
   */
  readonly manifestDigest: `sha256:${string}`;
  readonly staticMaterial: AgentPromptStaticMaterial;
  readonly policy: AgentPromptPolicyV1;
}

export interface AgentPromptAttachmentFacts {
  readonly snapshot: ProjectSnapshotV3;
  readonly deployment: ServingProjection;
  readonly acceptedHead?: AgentPromptProjectFacts["acceptedHead"];
  /** Rendered as the policy selects (`projectFacts`, `inlineSource`). */
  readonly project?: AgentPromptProjectFacts;
}

export interface CompiledAgentPrompt {
  readonly prompt: string;
  readonly digest: `sha256:${string}`;
  /** Rendered contributions, including each section's leading join delimiter. */
  readonly sections: readonly {
    readonly id: string;
    readonly byteLength: number;
  }[];
}

export interface ComposeAgentPromptInput {
  readonly coreToolSpecs: readonly AdvertisedToolSpecV1[];
  readonly protocols: readonly AgentProtocolDefinition[];
  readonly instructionSet: InstructionSetDefinition;
  /** The composition enables client authoring, so the prompt requires its client guidance reads. */
  readonly clientAuthoring?: boolean;
  /** Startup-selected prompt-ready guidance, already rendered by its owning module. */
  /** The conversation's prompt policy; default {@link STANDARD_AGENT_PROMPT_POLICY_V1}. */
  readonly policy?: AgentPromptPolicyV1;
  /** The bound program's id: required with, and only with, the `program` role. */
  readonly boundProgram?: string;
  /**
   * The conversation's client declares `update_plan`, so the prompt teaches it. Default: the role's
   * grant (`planToolGrantedV1`); `false` for a client without the tool (a non-Pi terminal client).
   */
  readonly planTool?: boolean;
}

function refuse(code: AgentPromptCompilerFailure, message: string, toolName?: string): never {
  throw new AgentPromptCompilerError(code, message, toolName);
}

function compareUtf8(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => compareUtf8(left, right));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function digestUtf8(bytes: string): `sha256:${string}` {
  let digest = "";
  for (const byte of sha256(UTF8.encode(bytes))) {
    digest += byte.toString(16).padStart(2, "0");
  }
  return `sha256:${digest}`;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
  } else {
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return Object.freeze(value);
}

/**
 * A frozen copy of `spec` as the manifest advertises it. A grouped tool (`TOOL_GROUPS`) gains its
 * group under `TOOL_GROUP_META_KEY`, beside the spec's other private metadata; no tool contract
 * sets that key.
 */
function ownToolSpec(spec: AdvertisedToolSpecV1): AdvertisedToolSpecV1 {
  let inputSchema: object;
  let outputSchema: object | undefined;
  let meta: Readonly<Record<string, unknown>> | undefined;
  try {
    inputSchema = structuredClone(spec.inputSchema);
    outputSchema = spec.outputSchema === undefined ? undefined : structuredClone(spec.outputSchema);
    meta =
      spec.privateBridgeMetadata === undefined
        ? undefined
        : structuredClone(spec.privateBridgeMetadata);
  } catch {
    refuse(
      "uncloneable-tool-spec",
      `tool spec "${spec.name}" inputSchema is not structured-cloneable`,
    );
  }
  const group = toolGroupOfV1(spec.name);
  if (group !== undefined) meta = { ...meta, [TOOL_GROUP_META_KEY]: group };
  return Object.freeze({
    name: spec.name,
    description: spec.description,
    inputSchema: deepFreeze(inputSchema),
    ...(outputSchema === undefined ? {} : { outputSchema: deepFreeze(outputSchema) }),
    ...(meta === undefined ? {} : { privateBridgeMetadata: deepFreeze(meta) }),
  });
}

function ownSnapshot(value: ProjectSnapshotV3): ProjectSnapshotV3 {
  try {
    return decodeProjectSnapshotV3(encodeProjectSnapshotV3(value));
  } catch {
    refuse("invalid-attachment", "attachment snapshot is not an accepted ProjectSnapshot");
  }
}

function collectToolReferences(text: string): readonly string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(TOOL_REFERENCE)) {
    const name = match[0];
    if (name !== undefined) found.add(name);
  }
  return [...found];
}

/** A frozen copy of `policy`, refusing a program role without exactly one valid bound program. */
function ownPolicy(policy: AgentPromptPolicyV1, bound: string | undefined): AgentPromptPolicyV1 {
  const program = policy.prompt.role === "program";
  if (program !== (bound !== undefined)) {
    refuse(
      "invalid-policy",
      program
        ? "the program role requires a bound program"
        : "only the program role takes a bound program",
    );
  }
  if (bound !== undefined) {
    try {
      ownProgramId(bound);
    } catch (error) {
      refuse(
        "invalid-policy",
        error instanceof Error ? error.message : "bound program id is invalid",
      );
    }
  }
  const { role, projectFacts, inlineSource } = policy.prompt;
  return Object.freeze({
    excludedTools: Object.freeze(new Set(policy.excludedTools)),
    prompt: Object.freeze({ role, projectFacts, inlineSource }),
    projectTarget: policy.projectTarget,
    ...(policy.instructions === undefined || policy.instructions.length === 0
      ? {}
      : { instructions: policy.instructions }),
  });
}

/** The deployment posture. The tools reach the model as declarations, not as a prompt list. */
function renderAttachmentFragment(
  instructions: PromptInstructionsV1,
  deployment: ServingProjection,
  tools: readonly AdvertisedToolSpecV1[],
): readonly PromptSectionV1[] {
  const posture = deployment.posture;
  if (posture === undefined) {
    refuse(
      "invalid-attachment",
      "a resolved deployment posture is required for the agent system prompt",
    );
  }
  // prompts/project.md section posture: the posture list, and the accounts line it selects.
  return renderStandalonePromptSectionsV1(
    instructions,
    "project:posture",
    {
      flags: {
        authEnabled: posture.authEnabled,
        authGuidance:
          tools.some((tool) => tool.name === "get_guidance") && deployment.topics.has("auth"),
      },
    },
    {
      authEnabled: String(posture.authEnabled),
      blobStorageEnabled: String(posture.storageEnabled),
      authSignup: posture.authSignup,
    },
  );
}

export function digestAgentToolManifest(manifest: CanonicalAgentToolManifest): `sha256:${string}` {
  return digestUtf8(
    canonicalJson({
      schema: AGENT_TOOL_MANIFEST_DIGEST_SCHEMA,
      tools: manifest.tools,
    }),
  );
}

export function digestAgentPromptBytes(prompt: string): `sha256:${string}` {
  return digestUtf8(prompt);
}

function advertiseSpec(
  spec: AdvertisedToolSpecV1,
  seenNames: Set<string>,
  advertised: AdvertisedToolSpecV1[],
): void {
  if (seenNames.has(spec.name)) {
    refuse(
      "duplicate-tool-name",
      `public tool name "${spec.name}" is advertised more than once`,
      spec.name,
    );
  }
  seenNames.add(spec.name);
  advertised.push(spec);
}

export function composeAgentPrompt(input: ComposeAgentPromptInput): ComposedAgentPrompt {
  const protocols = input.protocols;
  if (!Array.isArray(protocols) || protocols.length === 0) {
    refuse("empty-population", "protocol population must be non-empty");
  }

  const policy = ownPolicy(input.policy ?? STANDARD_AGENT_PROMPT_POLICY_V1, input.boundProgram);
  const role = policy.prompt.role;
  const ordered = protocols.slice().sort((left, right) => compareUtf8(left.id, right.id));
  const protocolIds = Object.freeze(ordered.map((protocol) => protocol.id));
  const instructions = input.instructionSet;
  const advertised: AdvertisedToolSpecV1[] = [];
  const seenNames = new Set<string>();

  for (const spec of input.coreToolSpecs) {
    advertiseSpec(spec, seenNames, advertised);
  }

  for (const protocol of ordered) {
    for (const spec of protocol.toolSpecs) {
      advertiseSpec(spec, seenNames, advertised);
    }
  }

  advertised.sort((left, right) => compareUtf8(left.name, right.name));
  // The source-target surface is the one working-draft surface.
  const targetSource = seenNames.has("recover_write");
  if (role === "program" && !targetSource) {
    refuse("invalid-policy", "the program role requires the standard source target tools");
  }
  // The others of a set name shapes the first one's description defines.
  for (const [first, ...others] of TOOLS_DECLARED_TOGETHER) {
    const naming = others.filter((name) => seenNames.has(name));
    if (first !== undefined && naming.length > 0 && !seenNames.has(first))
      refuse(
        "invalid-policy",
        `${naming.join(", ")} name shapes ${first}'s description defines; a roster with them needs ${first}`,
        naming[0],
      );
  }
  for (const name of policy.excludedTools) {
    if (seenNames.has(name))
      refuse("invalid-policy", `excluded tool "${name}" is advertised`, name);
  }
  const unavailable = unavailableToolsPromptRuleV1(instructions, policy.excludedTools);
  if (unavailable.unknown.length > 0) {
    refuse(
      "invalid-policy",
      `excluded tools have no capability description: ${unavailable.unknown.join(", ")}`,
    );
  }
  const planned = planToolGrantedV1(role) && input.planTool !== false;
  const fragmentContext = promptFragmentContextV1(role, seenNames, policy.projectTarget, planned);
  const fileSections = (file: "core" | "program" | "outcomes") =>
    promptFileSectionsV1(instructions, file);
  const outcomeSections = targetSource
    ? renderPromptSections(instructions.fragments, fileSections("outcomes"), fragmentContext)
    : Object.freeze([]);
  // Each protocol's contract is the instruction set's `protocols:<id>` section, which it requires.
  const protocolSections = Object.freeze(
    ordered.flatMap((protocol) => {
      const id = `protocols:${protocol.id}`;
      const sections = Object.hasOwn(instructions.sectionOrder.protocols, id)
        ? renderPromptSections(
            instructions.fragments,
            promptSlotV1(instructions, id),
            fragmentContext,
          )
        : [];
      if (!sections.some((section) => section.id === id && section.text.trim().length > 0)) {
        refuse(
          "missing-required-protocol-rules",
          `protocol "${protocol.id}" is missing required prompt rules`,
        );
      }
      return sections;
    }),
  );

  // prompts/core.md selects the role's rules by role, roster and flags. The project role routes
  // work between application source and programs; the program role works on its bound program,
  // so its sections (prompts/program.md) follow the core sections.
  const coreSections = renderPromptSections(
    instructions.fragments,
    fileSections("core"),
    fragmentContext,
  );
  const roleSections =
    role === "program"
      ? renderPromptSections(instructions.fragments, fileSections("program"), fragmentContext, {
          programId: input.boundProgram!,
        })
      : Object.freeze([]);
  const staticMaterial: AgentPromptStaticMaterial = Object.freeze({
    coreSections,
    roleSections,
    outcomeSections,
    clientAuthoring: input.clientAuthoring === true,
    protocolSections,
    unavailableTools: unavailable.sections,
  });
  const staticText = joinPromptFragments(
    [...coreSections, ...roleSections, ...protocolSections, ...unavailable.sections].map(
      (section) => section.text,
    ),
  );
  const staticBytes = Buffer.byteLength(staticText, "utf8");
  if (staticBytes >= STATIC_PROMPT_PREFLIGHT_MAX_BYTES) {
    refuse(
      "static-material-too-large",
      `static prompt material is ${staticBytes} bytes; static preflight limit is ${STATIC_PROMPT_PREFLIGHT_MAX_BYTES} bytes`,
    );
  }

  const referenceSources = joinPromptFragments(
    [...coreSections, ...roleSections, ...protocolSections, ...outcomeSections].map(
      (section) => section.text,
    ),
  );
  // load_tools is declared by the bridge whenever a grouped tool is granted, so the prompt may name it.
  const grouped = [...seenNames].some((name) => toolGroupOfV1(name) !== undefined);
  // update_plan is declared by the bridge to the project role.
  for (const name of collectToolReferences(referenceSources)) {
    if (
      !seenNames.has(name) &&
      !(grouped && name === LOAD_TOOLS_TOOL_NAME) &&
      !(planned && name === UPDATE_PLAN_TOOL_NAME)
    ) {
      refuse(
        "absent-tool-reference",
        `prompt refers to tool "${name}" which is not in the composed manifest`,
      );
    }
  }

  const tools = Object.freeze(advertised.map(ownToolSpec));
  const manifest: CanonicalAgentToolManifest = Object.freeze({ tools });
  let manifestDigest: `sha256:${string}` | undefined;
  return Object.freeze({
    protocolIds,
    instructionSet: instructions,
    manifest,
    get manifestDigest() {
      return (manifestDigest ??= workTimed("authoring-surface.agent-tool-manifest-digest", () =>
        digestAgentToolManifest(manifest),
      ));
    },
    staticMaterial,
    policy,
  });
}

export function compileAgentPrompt(
  composed: ComposedAgentPrompt,
  facts: AgentPromptAttachmentFacts,
): CompiledAgentPrompt {
  const snapshot = ownSnapshot(facts.snapshot);
  if (
    facts.project !== undefined &&
    (facts.acceptedHead === undefined ||
      canonicalJson(facts.project.acceptedHead) !== canonicalJson(facts.acceptedHead) ||
      facts.acceptedHead.sessionId !== snapshot.head.sessionId ||
      facts.acceptedHead.walEpoch !== snapshot.head.walEpoch ||
      facts.acceptedHead.seq !== snapshot.head.seq ||
      facts.acceptedHead.normalizedProjectId !== snapshot.head.projectId)
  ) {
    refuse("invalid-attachment", "project facts do not correspond to the attachment accepted head");
  }
  const instructions = composed.instructionSet;
  const material = composed.staticMaterial;
  const policy = composed.policy.prompt;
  const attachment = renderAttachmentFragment(
    instructions,
    facts.deployment,
    composed.manifest.tools,
  );
  const rendered: PromptSectionV1[] = [];
  const append = (sections: readonly PromptSectionV1[]): void => {
    rendered.push(...sections);
  };
  // The unheaded core rules come first; every later section opens with its own heading.
  append(material.coreSections);
  append(material.roleSections);
  if (composed.manifest.tools.some((tool) => tool.name === "get_guidance")) {
    append(
      renderGuidanceRetrieval(instructions, {
        topics: facts.deployment.topicNames,
        clientAuthoring: material.clientAuthoring,
        role: policy.role,
      }),
    );
  }
  if (facts.project !== undefined && policy.projectFacts) {
    append(renderProjectFacts(instructions, facts.project));
    append(renderProjectStyling(instructions, facts.project));
  }
  append(material.outcomeSections);
  append(material.protocolSections);
  if (facts.project !== undefined && policy.inlineSource) {
    append(renderInlineSource(instructions, facts.project));
  }
  append(attachment);
  append(material.unavailableTools);
  const applicationInstructions = composed.policy.instructions;
  if (applicationInstructions !== undefined) {
    append(applicationInstructionsPromptSectionsV1(instructions, applicationInstructions));
  }
  const prompt = joinPromptFragments(rendered.map((section) => section.text));
  const sections = Object.freeze(
    rendered.map((section, index) =>
      Object.freeze({
        id: section.id,
        byteLength:
          Buffer.byteLength(section.text, "utf8") +
          (index === 0 ? 0 : PROMPT_BLOCK_SEPARATOR.length),
      }),
    ),
  );
  return Object.freeze({
    prompt,
    digest: digestAgentPromptBytes(prompt),
    sections,
  });
}
