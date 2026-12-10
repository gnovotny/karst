import { patchProtocolDefinition } from "@karst/authoring-surface/agent-protocol-patch-definition";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createInstructionSetRegistry,
  createProtocolRegistry,
  type AgentProtocolDefinition,
  type InstructionSetDefinition,
} from "../../authoring-surface/src/agent-protocol-registry";
import {
  compileAgentPrompt,
  digestAgentPromptBytes,
  digestAgentToolManifest,
  type CanonicalAgentToolManifest,
  type ComposedAgentPrompt,
} from "@karst/authoring-surface/agent-prompt-compiler";
import { PATCH_TOOL_SPEC_V1 } from "@karst/authoring-surface/agent-protocol-patch";
import { SOURCE_EDIT_TOOL_SPECS_V1 } from "@karst/authoring-surface/agent-protocol-source-edit";
import { PROMPT_FRAGMENTS } from "../../authoring-surface/src/prompt-fragments.gen";
import { projectionFor, type ServingProjection } from "../../authoring-surface/src/serving";
import type { ProtocolHost } from "../../authoring-surface/src/final-protocol-host";
import {
  createProtocolToolSurfaceV1,
  type ToolSurface,
} from "../../authoring-surface/src/final-authoring-surface";
import { createCoreAuthoringSurfaceDefinition } from "../../authoring-surface/src/agent-protocol-core";
import type { ToolInvocationContextV1 } from "../../authoring-surface/src/tool-invocation-context-v1";

import { canonicalDigest } from "../src/atomic-store.js";
import { browserPGliteRegistry } from "../src/browser-pglite-infrastructure.js";
import { browserSqliteRegistry } from "../src/browser-sqlite-infrastructure.js";
import { inspectDatabaseKindChange } from "../src/database-kind-change.js";
import { browserDatabaseKindRetention } from "../src/database-retention.js";
import { FakeIndexedDB } from "./browser-store-fakes.js";
import {
  admissionConfigurationForConfiguration,
  attachmentHooksForConfiguration,
  runtimeTrackingForConfiguration,
  reactiveJournalForConfiguration,
  partialPreviewFenceForConfiguration,
  nodeBuiltinImportsForConfiguration,
  admissionConfirmationsForConfiguration,
  authoredSourceMapsForConfiguration,
  admittedTypeCheckerForConfiguration,
  autoRepairForConfiguration,
  autoReprintForConfiguration,
  candidateDiscoveryModeForConfiguration,
  defaultExecutorForConfiguration,
  entryModuleForConfiguration,
  authEnabledForConfiguration,
  authMailForConfiguration,
  authOidcForConfiguration,
  authRolesForConfiguration,
  authSignupForConfiguration,
  effectsAnalysisForConfiguration,
  warmUpForConfiguration,
  previewImpactForConfiguration,
  interpreterProfileForConfiguration,
  nativeFilesystemForConfiguration,
  previewsForConfiguration,
  partialComponentPreviewsForConfiguration,
  programChatProjectSourceForConfiguration,
  agentNetworkAllowForConfiguration,
  agentNetworkForConfiguration,
  agentNetworkRelayForConfiguration,
  ssrForConfiguration,
  typeCheckerForConfiguration,
  parseKarstConfiguration,
  validateKarstConfiguration,
  type KarstConfiguration,
} from "../src/definition.js";
import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import {
  KARST_CONFIGURATION_RESOLUTION_FAILURES,
  KarstConfigurationResolutionError,
  isKarstConfigurationResolutionError,
  resolveKarstConfiguration,
} from "../src/configuration-resolution.js";
import {
  PRODUCTION_AGENT_PROTOCOL_REGISTRY,
  PRODUCTION_INSTRUCTION_SET_REGISTRY,
  bindProjectAgentComposition,
  compileConversationGrant,
  conversationComposedPrompt,
  conversationTargetScope,
  type ConversationGrantBindingV1,
  createProjectAgentCompositionMaterial,
  createProjectAgentCompositionMaterialResolver,
  PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER,
  resolveProjectAgentConfiguration,
  type ProjectAgentCompositionMaterialResolver,
} from "../src/agent-composition.js";
import {
  FIXTURE_GUIDANCE,
  FIXTURE_INSTRUCTION_SET,
  FIXTURE_SECTION,
  FIXTURE_TEXT,
  TWO_INSTRUCTION_SETS,
} from "./fixtures/instruction-sets.js";
import { inspectProjectConfigurationDrift } from "../src/configuration-drift.js";
import {
  NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1,
  policyRefusesCommand,
  TERMINAL_CONVERSATION_POLICY_V1,
  conversationPolicyV1,
  conversationRowPolicy,
  policyLaunchesAlike,
} from "../src/conversation-policy.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { PROJECT_CATALOG_SERVING_POLICY } from "../src/catalog-components.js";
import { sourceTargetHostFixture } from "./source-target-host-fixture.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot } from "../src/project-root.js";
import { createProjectService } from "../src/project-service.js";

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

async function unexpectedHostCall(): Promise<never> {
  throw new Error("composition-only fixture must not invoke authoring capabilities");
}

const COMPOSITION_HOST: ProtocolHost = Object.freeze({
  sourceTargetHost: Object.freeze({
    observe: unexpectedHostCall,
    mutate: unexpectedHostCall,
    recover: unexpectedHostCall,
    preview: unexpectedHostCall,
  }),
  acceptedSource: unexpectedHostCall,
});

const SHARED_SOURCE_TOOL_NAMES = Object.freeze([
  "source_list",
  "source_read",
  "source_search",
  "application_read",
  "application_write",
  "accept_draft",
  "discard_draft",
  "set_program_profile",
  "recover_write",
  "template_search",
  "template_read",
  "template_instance_list",
  "template_instance_read",
  "assembly_list",
  "assembly_read",
]);
const SOURCE_EDIT_ONLY_TOOL_NAMES = Object.freeze([
  "accept_draft",
  "application_read",
  "application_write",
  "assembly_list",
  "assembly_read",
  "cleanup_database",
  "data_aggregate",
  "data_count",
  "data_create",
  "data_distinct",
  "data_find",
  "data_remove",
  "data_schema",
  "data_update",
  "dependency_add",
  "dependency_remove",
  "dependency_update",
  "discard_draft",
  "explain_diagnostic",
  "get_guidance",
  "read_history",
  "read_programs",
  "recover_write",
  "reprint",
  "restore_program",
  "restore_revision",
  "save_program",
  "set_program_profile",
  "source_edit",
  "source_list",
  "source_read",
  "source_search",
  "template_instance_list",
  "template_instance_read",
  "template_read",
  "template_search",
  "update_history",
  "view_revision",
]);
const PATCH_SOURCE_EDIT_TOOL_NAMES = Object.freeze([
  "accept_draft",
  "application_read",
  "application_write",
  "apply_patch",
  "assembly_list",
  "assembly_read",
  "cleanup_database",
  "data_aggregate",
  "data_count",
  "data_create",
  "data_distinct",
  "data_find",
  "data_remove",
  "data_schema",
  "data_update",
  "dependency_add",
  "dependency_remove",
  "dependency_update",
  "discard_draft",
  "explain_diagnostic",
  "get_guidance",
  "read_history",
  "read_programs",
  "recover_write",
  "reprint",
  "restore_program",
  "restore_revision",
  "save_program",
  "set_program_profile",
  "source_edit",
  "source_list",
  "source_read",
  "source_search",
  "template_instance_list",
  "template_instance_read",
  "template_read",
  "template_search",
  "update_history",
  "view_revision",
]);
const INVOCATION_CONTEXT = Object.freeze({
  revision: 1 as const,
  invocationId: "ati1_b3:0123456789abcdef0123456789abcdef" as const,
  transport: "mcp" as const,
});
function mcpJson(result: unknown): Record<string, unknown> {
  return (result as { readonly structuredContent: Record<string, unknown> }).structuredContent;
}

function expectPromptManifestCorrespondence(
  prompt: string,
  manifest: CanonicalAgentToolManifest,
): void {
  for (const spec of manifest.tools) {
    // Tools reach the model as declarations; the prompt lists none.
    expect(prompt).not.toMatch(new RegExp(`\\n- ${spec.name}(\\n|$)`));
    // The read-composition rules that teach these reads name them.
    if (spec.name === "read_history" || spec.name === "read_programs")
      expect(prompt).toContain(spec.name);
  }
}

function protocol(id: string, toolName = `${id}_tool`): AgentProtocolDefinition {
  return {
    id,
    toolSpecs: Object.freeze([
      Object.freeze({
        name: toolName,
        description: id,
        inputSchema: Object.freeze({ type: "object" }),
      }),
    ]),
    createSurface: () => {
      throw new Error(`T3B must not create a surface for ${id}`);
    },
  };
}

/** The selection of test option `id`; `default` selects none. */
const selectionOf = (id: string): readonly string[] => (id === "default" ? [] : [id]);

/** The default instruction set as option `id` alone, with each test protocol's `protocols:<id>` contract. */
function instruction(id: string): InstructionSetDefinition {
  const set = PRODUCTION_INSTRUCTION_SET_REGISTRY.resolve([]);
  const ids = ["alpha", "files", "zeta"].map((protocolId) => `protocols:${protocolId}`);
  return {
    ...set,
    selection: selectionOf(id),
    fragments: {
      ...set.fragments,
      ...Object.fromEntries(
        ids.map((section) => [section, [{ when: [], text: `${section.slice(10)}-rules` }]]),
      ),
    },
    sectionOrder: {
      ...set.sectionOrder,
      protocols: {
        ...set.sectionOrder.protocols,
        ...Object.fromEntries(ids.map((section) => [section, [section]])),
      },
    },
  };
}

/** The production rules of a protocol: the default instruction set's `protocols:<id>` section. */
const rulesOf = (protocolId: string): string =>
  PROMPT_FRAGMENTS[`protocols:${protocolId}` as keyof typeof PROMPT_FRAGMENTS]
    .map((paragraph) => paragraph.text)
    .join("\n\n");

function configuration(
  protocols: readonly string[],
  instructionSet: string | readonly string[],
  nfCandidateDiscovery?: boolean,
): KarstConfiguration {
  return validateKarstConfiguration({
    data: { database: { kind: "pglite" } },
    // Folder sourcing: the pinned digests below are the ones folder projects had
    // before history sourcing, so they double as the folder-digest-unchanged proof.
    authoring: { nativeFilesystem: true },
    ...(nfCandidateDiscovery === undefined ? {} : { style: { nfCandidateDiscovery } }),
    agent: {
      protocols,
      instructionSet: [
        ...(typeof instructionSet === "string" ? selectionOf(instructionSet) : instructionSet),
      ],
    },
  });
}

/** The registry of test options `ids` (`default` is the empty selection), each alone. */
function instructionRegistry(ids: readonly string[]) {
  return createInstructionSetRegistry({
    options: ids.filter((id) => id !== "default").map((id) => ({ id, description: id })),
    sets: [...ids].sort().map((id) => instruction(id)),
  });
}

function registries(
  protocolEntries: readonly AgentProtocolDefinition[],
  instructionIds: readonly string[] = ["brief"],
) {
  return {
    protocols: createProtocolRegistry(protocolEntries),
    instructionSets: instructionRegistry(instructionIds),
  };
}

describe("registered Karst Configuration resolution", () => {
  it("normalizes absent and explicit execution defaults independently of executor selection", () => {
    const base = configuration(["files"], "brief");
    const explicit = validateKarstConfiguration({
      ...base,
      execution: {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
        previews: true,
        partialComponentPreviews: true,
      },
      delivery: { ssr: false },
    });
    const interpreted = validateKarstConfiguration({
      ...base,
      execution: { defaultExecutor: "interpreter" },
    });
    const strict = validateKarstConfiguration({
      ...base,
      execution: { interpreterProfile: "strict" },
    });
    const registry = registries([protocol("files")]);

    expect(base.execution).toEqual({
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
      previews: true,
      partialComponentPreviews: true,
    });
    expect(defaultExecutorForConfiguration(interpreted)).toEqual({
      client: "interpreter",
      server: "interpreter",
    });
    expect(interpreterProfileForConfiguration(interpreted)).toBe("relaxed");
    expect(defaultExecutorForConfiguration(strict)).toEqual({
      client: "interpreter",
      server: "interpreter",
    });
    expect(interpreterProfileForConfiguration(strict)).toBe("strict");
    expect(previewsForConfiguration(base)).toBe(true);
    expect(resolveKarstConfiguration(explicit, registry, "native").digest).toBe(
      resolveKarstConfiguration(base, registry, "native").digest,
    );
    expect(admissionConfigurationForConfiguration(explicit, "native")).toEqual(
      admissionConfigurationForConfiguration(base, "native"),
    );
    expect(Object.isFrozen(base.execution)).toBe(true);
  });

  it.each([
    ["null object", null, "not-object"],
    ["array object", [], "not-object"],
    ["unknown key", { executor: "interpreter" }, "unknown-key"],
    ["unsupported executor", { defaultExecutor: "compiled" }, "not-object"],
    ["null executor", { defaultExecutor: null }, "not-object"],
    ["executor object without server", { defaultExecutor: { client: "esm" } }, "not-object"],
    [
      "executor object with another key",
      { defaultExecutor: { client: "esm", server: "esm", ssr: true } },
      "not-object",
    ],
    [
      "executor object with an unsupported executor",
      { defaultExecutor: { client: "compiled", server: "esm" } },
      "not-object",
    ],
    [
      "ESM client over an interpreted server",
      { defaultExecutor: { client: "esm", server: "interpreter" } },
      "unsupported-executor-pair",
    ],
    ["unsupported profile", { interpreterProfile: "bounded" }, "not-object"],
    ["null profile", { interpreterProfile: null }, "not-object"],
    ["non-boolean preview", { previews: "false" }, "not-object"],
    ["null preview", { previews: null }, "not-object"],
    ["non-boolean partial component preview", { partialComponentPreviews: "false" }, "not-object"],
    ["null partial component preview", { partialComponentPreviews: null }, "not-object"],
    ["numeric partial component preview", { partialComponentPreviews: 0 }, "not-object"],
    ["non-boolean node imports", { nodeBuiltinImports: "true" }, "not-object"],
    ["non-boolean attachment hooks", { attachmentHooks: "true" }, "not-object"],
    ["null attachment hooks", { attachmentHooks: null }, "not-object"],
    ["non-boolean runtime tracking", { runtimeTracking: "false" }, "not-object"],
    ["null runtime tracking", { runtimeTracking: null }, "not-object"],
    ["non-boolean reactive journal", { reactiveJournal: "true" }, "not-object"],
    ["null reactive journal", { reactiveJournal: null }, "not-object"],
    ["non-boolean partial preview fence", { partialPreviewFence: "true" }, "not-object"],
  ] as const)(
    "refuses execution %s with typed configuration repair",
    (_label, execution, reason) => {
      expect(() =>
        validateKarstConfiguration({ ...configuration(["files"], "brief"), execution }),
      ).toThrow(
        expect.objectContaining({
          code: "KST_CONFIGURATION_INVALID",
          repair: expect.objectContaining({
            id: "fix-karst-configuration",
            params: expect.objectContaining({ reason }),
          }),
        }),
      );
    },
  );

  it("normalizes a scalar executor to both hosts and keeps a split pair distinct", () => {
    const base = configuration(["files"], "brief");
    const registry = registries([protocol("files")]);
    const scalar = validateKarstConfiguration({
      ...base,
      execution: { defaultExecutor: "interpreter" },
    });
    const object = validateKarstConfiguration({
      ...base,
      execution: { defaultExecutor: { server: "interpreter", client: "interpreter" } },
    });
    const split = validateKarstConfiguration({
      ...base,
      execution: { defaultExecutor: { client: "interpreter", server: "esm" } },
    });
    const esm = validateKarstConfiguration({
      ...base,
      execution: { defaultExecutor: { client: "esm", server: "esm" } },
    });

    expect(object).toEqual(scalar);
    expect(scalar).toEqual(base);
    expect(split).not.toEqual(base);
    expect(esm).not.toEqual(base);
    expect(defaultExecutorForConfiguration(split)).toEqual({
      client: "interpreter",
      server: "esm",
    });
    expect(admissionConfigurationForConfiguration(split, "native").defaultExecutor).toEqual({
      client: "interpreter",
      server: "esm",
    });
    const digest = (config: KarstConfiguration) =>
      resolveKarstConfiguration(config, registry, "native").digest;
    expect(digest(object)).toBe(digest(scalar));
    expect(digest(split)).not.toBe(digest(scalar));
    expect(admissionConfigurationForConfiguration(split, "native")).not.toEqual(
      admissionConfigurationForConfiguration(scalar, "native"),
    );
  });

  it("names the admitted pairs when it refuses an ESM client over an interpreted server", () => {
    let refused: unknown;
    try {
      validateKarstConfiguration({
        ...configuration(["files"], "brief"),
        execution: { defaultExecutor: { client: "esm", server: "interpreter" } },
      });
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      code: "KST_CONFIGURATION_INVALID",
      fault: "user",
      repair: { id: "fix-karst-configuration", params: { reason: "unsupported-executor-pair" } },
    });
    const message = (refused as Error).message;
    expect(message).toContain('{ "client": "interpreter", "server": "esm" }');
    expect(message).toContain('{ "client": "interpreter", "server": "interpreter" }');
    expect(message).toContain('{ "client": "esm", "server": "esm" }');
    // The nominal guard also checks the typed repair against the closed reason set.
    expect(isProjectDiagnosticError(refused)).toBe(true);
  });

  it("binds removed-data deletion into the digest and an explicit retain equal to an absent key", () => {
    const base = configuration(["files"], "brief");
    const registry = registries([protocol("files")]);
    const withData = (removedData?: "retain" | "delete") =>
      validateKarstConfiguration({
        ...base,
        data: {
          database: { kind: "pglite", ...(removedData === undefined ? {} : { removedData }) },
        },
      });
    const digest = (config: KarstConfiguration) =>
      resolveKarstConfiguration(config, registry, "native").digest;
    expect(digest(withData("retain"))).toBe(digest(withData()));
    expect(digest(withData())).toBe(digest(base));
    expect(digest(withData("delete"))).not.toBe(digest(withData()));
  });

  it("binds the commit mode into the digest and into admission only when it is not the default", () => {
    const base = configuration(["files"], "brief");
    const registry = registries([protocol("files")]);
    const withCommit = (commit?: "transaction" | "autocommit") =>
      validateKarstConfiguration({
        ...base,
        data: { database: { kind: "pglite", ...(commit === undefined ? {} : { commit }) } },
      });
    const digest = (config: KarstConfiguration) =>
      resolveKarstConfiguration(config, registry, "native").digest;
    expect(digest(withCommit("transaction"))).toBe(digest(base));
    expect(digest(withCommit("autocommit"))).not.toBe(digest(base));
    expect(
      admissionConfigurationForConfiguration(withCommit("transaction"), "native"),
    ).not.toHaveProperty("commit");
    expect(admissionConfigurationForConfiguration(withCommit("autocommit"), "native").commit).toBe(
      "autocommit",
    );
    expect(() =>
      validateKarstConfiguration({
        ...base,
        data: { database: { kind: "pglite", commit: "savepoint" as never } },
      }),
    ).toThrow();
  });

  it("defaults partial-component previews on and retains complete-edit previews when only they are disabled", () => {
    const base = configuration(["files"], "brief");
    const registry = registries([protocol("files")]);
    const omitted = validateKarstConfiguration({ ...base, execution: {} });
    const enabled = validateKarstConfiguration({
      ...base,
      execution: { partialComponentPreviews: true },
    });
    const disabled = validateKarstConfiguration({
      ...base,
      execution: { partialComponentPreviews: false },
    });
    const masterDisabled = validateKarstConfiguration({
      ...base,
      execution: { previews: false, partialComponentPreviews: true },
    });

    expect(omitted.execution?.partialComponentPreviews).toBe(true);
    expect(enabled).toEqual(omitted);
    expect(partialComponentPreviewsForConfiguration(omitted)).toBe(true);
    expect(partialComponentPreviewsForConfiguration(enabled)).toBe(true);
    expect(partialComponentPreviewsForConfiguration(disabled)).toBe(false);
    expect(previewsForConfiguration(disabled)).toBe(true);
    expect(partialComponentPreviewsForConfiguration(masterDisabled)).toBe(false);
    expect(masterDisabled.execution?.partialComponentPreviews).toBe(true);
    const digest = (config: KarstConfiguration) =>
      resolveKarstConfiguration(config, registry, "native").digest;
    expect(digest(enabled)).toBe(digest(omitted));
    expect(digest(disabled)).not.toBe(digest(omitted));
    expect(
      resolveKarstConfiguration(disabled, registry, "native").configuration.execution,
    ).toMatchObject({ previews: true, partialComponentPreviews: false });
    for (const defaultExecutor of ["esm", "interpreter"] as const) {
      const configured = validateKarstConfiguration({ ...base, execution: { defaultExecutor } });
      expect(partialComponentPreviewsForConfiguration(configured)).toBe(true);
      for (const runtime of ["native", "browser-runtime"] as const) {
        const disabled = validateKarstConfiguration({
          ...configured,
          execution: { ...configured.execution, partialComponentPreviews: false },
        });
        expect(admissionConfigurationForConfiguration(disabled, runtime)).toEqual(
          admissionConfigurationForConfiguration(configured, runtime),
        );
      }
    }
  });

  it("binds execution, SSR, authored maps, and style artifact inputs to admission configuration", () => {
    const base = configuration(["files"], "brief");
    const identity = admissionConfigurationForConfiguration(base, "native");
    expect(identity).toEqual({
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "tailwind-scanner",
    });
    expect(Object.isFrozen(identity)).toBe(true);
    for (const changed of [
      { execution: { defaultExecutor: { client: "interpreter", server: "esm" } } },
      { execution: { defaultExecutor: "esm" } },
      { execution: { interpreterProfile: "strict" } },
      { delivery: { ssr: true } },
      { delivery: { authoredSourceMaps: true } },
      { execution: { nodeBuiltinImports: true } },
      { execution: { attachmentHooks: true } },
      { execution: { runtimeTracking: false } },
      { execution: { reactiveJournal: true } },
      { style: { nfCandidateDiscovery: true } },
    ]) {
      expect(
        admissionConfigurationForConfiguration(
          validateKarstConfiguration({ ...base, ...changed }),
          "native",
        ),
      ).not.toEqual(identity);
    }
    for (const excluded of [
      { execution: { previews: false } },
      { execution: { partialComponentPreviews: false } },
      { execution: { partialPreviewFence: true } },
      { admission: { confirmations: true } },
      { authoring: { autoReprint: true, nativeFilesystem: false } },
      { agent: { protocols: ["patch"] } },
      { data: { database: { kind: "postgres-managed" } } },
    ]) {
      expect(
        admissionConfigurationForConfiguration(
          validateKarstConfiguration({ ...base, ...excluded }),
          "native",
        ),
      ).toEqual(identity);
    }
    const registry = registries([protocol("files")]);
    const optedOut = validateKarstConfiguration({ ...base, execution: { previews: false } });
    expect(previewsForConfiguration(optedOut)).toBe(false);
    expect(resolveKarstConfiguration(optedOut, registry, "native").digest).not.toBe(
      resolveKarstConfiguration(base, registry, "native").digest,
    );
  });

  it("refuses a delivery ordering as an unknown key", () => {
    expect(configuration(["files"], "brief").delivery).toEqual({});
    expect(() =>
      validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        delivery: { ordering: "strict" },
        agent: { protocols: ["files"], instructionSet: ["brief"] },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_CONFIGURATION_INVALID",
        repair: expect.objectContaining({
          params: expect.objectContaining({ reason: "unknown-key" }),
        }),
      }),
    );
  });

  it("opts into UI preparation", () => {
    const base = {
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["files"], instructionSet: ["brief"] },
    };
    const omitted = validateKarstConfiguration(base);
    const disabled = validateKarstConfiguration({ ...base, delivery: { ssr: false } });
    const enabled = validateKarstConfiguration({ ...base, delivery: { ssr: true } });
    const registry = registries([protocol("files")]);

    expect(ssrForConfiguration(omitted)).toBe(false);
    expect(ssrForConfiguration(disabled)).toBe(false);
    expect(ssrForConfiguration(enabled)).toBe(true);
    expect(disabled.delivery).toEqual(omitted.delivery);
    expect(resolveKarstConfiguration(disabled, registry, "native").digest).toBe(
      resolveKarstConfiguration(omitted, registry, "native").digest,
    );
    expect(resolveKarstConfiguration(enabled, registry, "native").digest).not.toBe(
      resolveKarstConfiguration(omitted, registry, "native").digest,
    );
    expect(() => validateKarstConfiguration({ ...base, delivery: { ssr: "true" } })).toThrow(
      expect.objectContaining({ code: "KST_CONFIGURATION_INVALID" }),
    );
  });

  it("defaults authored maps off and binds an explicit opt-in to startup and admission", () => {
    const omitted = configuration(["files"], "brief");
    const disabled = validateKarstConfiguration({
      ...omitted,
      delivery: { authoredSourceMaps: false },
    });
    const enabled = validateKarstConfiguration({
      ...omitted,
      delivery: { authoredSourceMaps: true },
    });
    const registry = registries([protocol("files")]);

    expect(authoredSourceMapsForConfiguration(omitted)).toBe(false);
    expect(authoredSourceMapsForConfiguration(disabled)).toBe(false);
    expect(authoredSourceMapsForConfiguration(enabled)).toBe(true);
    expect(disabled).toEqual(omitted);
    expect(resolveKarstConfiguration(disabled, registry, "native").digest).toBe(
      resolveKarstConfiguration(omitted, registry, "native").digest,
    );
    const selected = resolveKarstConfiguration(enabled, registry, "native");
    expect(selected.configuration.delivery).toEqual({ authoredSourceMaps: true });
    expect(selected.digest).not.toBe(resolveKarstConfiguration(omitted, registry, "native").digest);
    expect(admissionConfigurationForConfiguration(enabled, "native")).toEqual({
      ...admissionConfigurationForConfiguration(omitted, "native"),
      authoredSourceMaps: true,
    });
    for (const authoredSourceMaps of ["true", null, 1]) {
      expect(() =>
        validateKarstConfiguration({ ...omitted, delivery: { authoredSourceMaps } }),
      ).toThrow(
        expect.objectContaining({
          code: "KST_CONFIGURATION_INVALID",
          repair: expect.objectContaining({
            id: "fix-karst-configuration",
            params: expect.objectContaining({ reason: "not-object" }),
          }),
        }),
      );
    }
  });

  it("refuses the deleted delivery.durableBeforeServing as an unknown key", () => {
    const omitted = configuration(["files"], "brief");
    for (const durableBeforeServing of [true, false]) {
      expect(() =>
        validateKarstConfiguration({ ...omitted, delivery: { durableBeforeServing } }),
      ).toThrow(
        expect.objectContaining({
          code: "KST_CONFIGURATION_INVALID",
          repair: expect.objectContaining({
            id: "fix-karst-configuration",
            params: expect.objectContaining({ reason: "unknown-key" }),
          }),
        }),
      );
    }
  });

  it("defaults attachment hooks off and binds an explicit opt-in to startup and admission", () => {
    const omitted = configuration(["files"], "brief");
    const disabled = validateKarstConfiguration({
      ...omitted,
      execution: { attachmentHooks: false },
    });
    const enabled = validateKarstConfiguration({
      ...omitted,
      execution: { attachmentHooks: true },
    });
    const registry = registries([protocol("files")]);

    expect(attachmentHooksForConfiguration(omitted)).toBe(false);
    expect(attachmentHooksForConfiguration(disabled)).toBe(false);
    expect(attachmentHooksForConfiguration(enabled)).toBe(true);
    expect(disabled).toEqual(omitted);
    expect(admissionConfigurationForConfiguration(disabled, "native")).toEqual(
      admissionConfigurationForConfiguration(omitted, "native"),
    );
    expect(resolveKarstConfiguration(disabled, registry, "native").digest).toBe(
      resolveKarstConfiguration(omitted, registry, "native").digest,
    );
    const selected = resolveKarstConfiguration(enabled, registry, "native");
    expect(selected.configuration.execution).toMatchObject({ attachmentHooks: true });
    expect(selected.digest).not.toBe(resolveKarstConfiguration(omitted, registry, "native").digest);
    for (const runtime of ["native", "browser-runtime"] as const) {
      expect(admissionConfigurationForConfiguration(enabled, runtime)).toEqual({
        ...admissionConfigurationForConfiguration(omitted, runtime),
        attachmentHooks: true,
      });
    }
  });

  it("defaults the reactive journal off and binds an explicit opt-in to startup and admission", () => {
    const omitted = configuration(["files"], "brief");
    const disabled = validateKarstConfiguration({
      ...omitted,
      execution: { reactiveJournal: false },
    });
    const enabled = validateKarstConfiguration({
      ...omitted,
      execution: { reactiveJournal: true },
    });
    const registry = registries([protocol("files")]);

    expect(reactiveJournalForConfiguration(omitted)).toBe(false);
    expect(reactiveJournalForConfiguration(disabled)).toBe(false);
    expect(reactiveJournalForConfiguration(enabled)).toBe(true);
    expect(disabled).toEqual(omitted);
    expect(resolveKarstConfiguration(disabled, registry, "native").digest).toBe(
      resolveKarstConfiguration(omitted, registry, "native").digest,
    );
    const selected = resolveKarstConfiguration(enabled, registry, "native");
    expect(selected.configuration.execution).toMatchObject({ reactiveJournal: true });
    expect(selected.digest).not.toBe(resolveKarstConfiguration(omitted, registry, "native").digest);
    for (const runtime of ["native", "browser-runtime"] as const) {
      const base = admissionConfigurationForConfiguration(omitted, runtime);
      expect(base.reactiveJournal).toBeUndefined();
      expect(admissionConfigurationForConfiguration(disabled, runtime)).toEqual(base);
      expect(admissionConfigurationForConfiguration(enabled, runtime)).toEqual({
        ...base,
        reactiveJournal: true,
      });
    }
  });

  it("defaults the partial preview fence off and binds an explicit opt-in to startup, not admission", () => {
    const omitted = configuration(["files"], "brief");
    const disabled = validateKarstConfiguration({
      ...omitted,
      execution: { partialPreviewFence: false },
    });
    const enabled = validateKarstConfiguration({
      ...omitted,
      execution: { partialPreviewFence: true },
    });
    const registry = registries([protocol("files")]);
    expect(partialPreviewFenceForConfiguration(omitted)).toBe(false);
    expect(partialPreviewFenceForConfiguration(disabled)).toBe(false);
    expect(partialPreviewFenceForConfiguration(enabled)).toBe(true);
    expect(disabled).toEqual(omitted);
    const selected = resolveKarstConfiguration(enabled, registry, "native");
    expect(selected.configuration.execution).toMatchObject({ partialPreviewFence: true });
    expect(selected.digest).not.toBe(resolveKarstConfiguration(omitted, registry, "native").digest);
    expect(admissionConfigurationForConfiguration(enabled, "native")).toEqual(
      admissionConfigurationForConfiguration(omitted, "native"),
    );
  });

  it("defaults runtime tracking on, independent of attachment hooks, and binds an explicit opt-out to startup and admission", () => {
    const omitted = configuration(["files"], "brief");
    const enabled = validateKarstConfiguration({
      ...omitted,
      execution: { runtimeTracking: true },
    });
    const disabled = validateKarstConfiguration({
      ...omitted,
      execution: { runtimeTracking: false },
    });
    const hooksOnly = validateKarstConfiguration({
      ...omitted,
      execution: { attachmentHooks: true },
    });
    const both = validateKarstConfiguration({
      ...omitted,
      execution: { attachmentHooks: true, runtimeTracking: false },
    });
    const registry = registries([protocol("files")]);

    expect(runtimeTrackingForConfiguration(omitted)).toBe(true);
    expect(runtimeTrackingForConfiguration(enabled)).toBe(true);
    expect(runtimeTrackingForConfiguration(disabled)).toBe(false);
    expect(enabled).toEqual(omitted);
    expect(resolveKarstConfiguration(enabled, registry, "native").digest).toBe(
      resolveKarstConfiguration(omitted, registry, "native").digest,
    );
    const selected = resolveKarstConfiguration(disabled, registry, "native");
    expect(selected.configuration.execution).toMatchObject({ runtimeTracking: false });
    expect(selected.digest).not.toBe(resolveKarstConfiguration(omitted, registry, "native").digest);
    for (const runtime of ["native", "browser-runtime"] as const) {
      const base = admissionConfigurationForConfiguration(omitted, runtime);
      expect(base.runtimeTracking).toBeUndefined();
      expect(admissionConfigurationForConfiguration(enabled, runtime)).toEqual(base);
      expect(admissionConfigurationForConfiguration(disabled, runtime)).toEqual({
        ...base,
        runtimeTracking: false,
      });
      // Neither setting reads the other.
      expect(admissionConfigurationForConfiguration(hooksOnly, runtime)).toEqual({
        ...base,
        attachmentHooks: true,
      });
      expect(admissionConfigurationForConfiguration(both, runtime)).toEqual({
        ...base,
        attachmentHooks: true,
        runtimeTracking: false,
      });
    }
  });

  it("binds a configured route directory to startup and admission, and refuses any other routing shape", () => {
    const omitted = configuration(["files"], "brief");
    const files = validateKarstConfiguration({
      ...omitted,
      routing: { directory: "src/routes", pages: "files" },
    });
    const explicit = validateKarstConfiguration({
      ...omitted,
      routing: { directory: "src/routes", pages: "explicit" },
    });
    const registry = registries([protocol("files")]);

    expect(files.routing).toEqual({ directory: "src/routes", pages: "files" });
    expect(admissionConfigurationForConfiguration(omitted, "native")).not.toHaveProperty("routing");
    expect(resolveKarstConfiguration(omitted, registry, "native").configuration).not.toHaveProperty(
      "routing",
    );
    const digests = new Set(
      [omitted, files, explicit].map(
        (value) => resolveKarstConfiguration(value, registry, "native").digest,
      ),
    );
    expect(digests.size).toBe(3);
    for (const runtime of ["native", "browser-runtime"] as const) {
      expect(admissionConfigurationForConfiguration(explicit, runtime)).toEqual({
        ...admissionConfigurationForConfiguration(omitted, runtime),
        routing: { directory: "src/routes", pages: "explicit" },
      });
    }
    for (const routing of [
      { directory: "src/routes" },
      { directory: "src/routes", pages: "files", extra: 1 },
      { directory: "src/routes/", pages: "files" },
      { directory: "../routes", pages: "files" },
      { directory: "src/routes", pages: "auto" },
      "src/routes",
    ]) {
      expect(
        () => validateKarstConfiguration({ ...omitted, routing }),
        JSON.stringify(routing),
      ).toThrow(/KST_CONFIGURATION_INVALID/);
    }
  });

  it("selects the configured entry module, defaulting to src/app.tsx, and refuses a non-module entry", () => {
    const omitted = configuration(["files"], "brief");
    const configured = validateKarstConfiguration({ ...omitted, entry: "src/Main.tsx" });
    const explicitDefault = validateKarstConfiguration({ ...omitted, entry: "src/app.tsx" });
    const registry = registries([protocol("files")]);

    expect(entryModuleForConfiguration(omitted)).toBe("src/app.tsx");
    expect(entryModuleForConfiguration(configured)).toBe("src/Main.tsx");
    const digest = (value: KarstConfiguration) =>
      resolveKarstConfiguration(value, registry, "native").digest;
    expect(digest(explicitDefault)).toBe(digest(omitted));
    expect(digest(configured)).not.toBe(digest(omitted));
    const refusal = (reason: string) =>
      expect.objectContaining({
        code: "KST_CONFIGURATION_INVALID",
        repair: expect.objectContaining({ params: expect.objectContaining({ reason }) }),
      });
    for (const entry of ["src/App.css", "src/App", "../App.tsx", "src/App.d.ts", 1]) {
      expect(
        () => validateKarstConfiguration({ ...omitted, entry }),
        JSON.stringify(entry),
      ).toThrowError(refusal("unsupported-entry-module"));
    }
    expect(() => validateKarstConfiguration({ ...omitted, entry: "app/main.tsx" })).toThrowError(
      refusal("entry-outside-source"),
    );
    const pages = (pagesMode: "files" | "explicit") => ({
      ...omitted,
      entry: "src/routes/index.tsx",
      routing: { directory: "src/routes", pages: pagesMode },
    });
    expect(() => validateKarstConfiguration(pages("files"))).toThrowError(
      refusal("entry-in-route-directory"),
    );
    expect(entryModuleForConfiguration(validateKarstConfiguration(pages("explicit")))).toBe(
      "src/routes/index.tsx",
    );
  });

  it("admits authored node: imports only for a native opt-in; karstbox always denies", () => {
    const omitted = configuration(["files"], "brief");
    const disabled = validateKarstConfiguration({
      ...omitted,
      execution: { nodeBuiltinImports: false },
    });
    const enabled = validateKarstConfiguration({
      ...omitted,
      execution: { nodeBuiltinImports: true },
    });
    const registry = registries([protocol("files")]);

    expect(nodeBuiltinImportsForConfiguration(omitted, "native")).toBe(false);
    expect(nodeBuiltinImportsForConfiguration(disabled, "native")).toBe(false);
    expect(nodeBuiltinImportsForConfiguration(enabled, "native")).toBe(true);
    expect(nodeBuiltinImportsForConfiguration(enabled, "browser-runtime")).toBe(false);
    expect(disabled).toEqual(omitted);
    expect(resolveKarstConfiguration(disabled, registry, "native").digest).toBe(
      resolveKarstConfiguration(omitted, registry, "native").digest,
    );
    expect(resolveKarstConfiguration(enabled, registry, "native").digest).not.toBe(
      resolveKarstConfiguration(omitted, registry, "native").digest,
    );
    expect(admissionConfigurationForConfiguration(enabled, "native")).toEqual({
      ...admissionConfigurationForConfiguration(omitted, "native"),
      nodeBuiltinImports: true,
    });
    expect(admissionConfigurationForConfiguration(enabled, "browser-runtime")).toEqual(
      admissionConfigurationForConfiguration(omitted, "native"),
    ); // The resolved configuration reports effective values: karstbox ignores the opt-in.
    expect(
      resolveKarstConfiguration(enabled, registry, "native").configuration.execution,
    ).toMatchObject({ nodeBuiltinImports: true });
    const browser = resolveKarstConfiguration(enabled, registry, "browser-runtime");
    expect(browser.configuration.execution).not.toHaveProperty("nodeBuiltinImports");
    expect(browser.digest).toBe(
      resolveKarstConfiguration(omitted, registry, "browser-runtime").digest,
    );
  });

  it("defaults to the Tailwind scanner and accepts explicit discovery booleans", () => {
    const omitted = configuration(["files"], "brief");
    const explicitFalse = configuration(["files"], "brief", false);
    const explicitTrue = configuration(["files"], "brief", true);

    expect(omitted.style).toEqual({ nfCandidateDiscovery: false });
    expect(explicitFalse.style).toEqual({ nfCandidateDiscovery: false });
    expect(explicitTrue.style).toEqual({ nfCandidateDiscovery: true });
    expect(candidateDiscoveryModeForConfiguration(omitted)).toBe("tailwind-scanner");
    expect(candidateDiscoveryModeForConfiguration(explicitFalse)).toBe("tailwind-scanner");
    expect(candidateDiscoveryModeForConfiguration(explicitTrue)).toBe("nf");
  });

  it.each(["authoredSourceMaps"] as const)(
    "refuses %s changed between root validation and service startup",
    async (setting) => {
      const root = await mkdtemp(join(tmpdir(), "karst-serving-config-startup-"));
      const path = join(root, "karst.config.json");
      const base = configuration(["patch"], "default");
      try {
        await writeFile(path, JSON.stringify(base));
        const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
        await writeFile(path, JSON.stringify({ ...base, delivery: { [setting]: true } }));
        let opened = false;
        const service = createProjectService({
          createMutableStateOpening() {
            opened = true;
            throw new Error("changed configuration must refuse before mutable state opens");
          },
        });
        await expect(service.start({ project })).rejects.toMatchObject({
          repair: { params: { reason: "root-canonicalization-failed" } },
        });
        expect(opened).toBe(false);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ["non-object style", true, "not-object"],
    ["non-boolean discovery flag", { nfCandidateDiscovery: "true" }, "not-object"],
    ["unknown style key", { nfCandidateDiscovery: false, mode: "nf" }, "unknown-key"],
  ] as const)("refuses %s", (_label, style, reason) => {
    expect(() =>
      validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        style,
        agent: { protocols: ["files"], instructionSet: ["brief"] },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_CONFIGURATION_INVALID",
        repair: expect.objectContaining({
          id: "fix-karst-configuration",
          params: expect.objectContaining({ reason }),
        }),
      }),
    );
  });

  it("accepts only the managed Postgres discriminator and no endpoint or credential fields", () => {
    const managed = validateKarstConfiguration({
      data: { database: { kind: "postgres-managed" } },
      agent: { protocols: ["patch"] },
    });
    expect(managed.data.database).toEqual({ kind: "postgres-managed" });

    for (const database of [
      { kind: "postgres-external" },
      { kind: "postgres-managed", endpoint: "postgres://foreign/db" },
      { kind: "postgres-managed", password: "not-admitted" },
      { kind: "postgres-managed", credentials: { secret: "not-admitted" } },
    ]) {
      expect(() =>
        validateKarstConfiguration({
          data: { database },
          agent: { protocols: ["patch"] },
        }),
      ).toThrow(expect.objectContaining({ code: "KST_CONFIGURATION_INVALID" }));
    }
  });

  it("defaults agent.programChatProjectSource to true; only an explicit false changes the startup digest", () => {
    const registry = registries([protocol("files")]);
    const at = (value?: unknown) =>
      validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        agent: {
          protocols: ["files"],
          instructionSet: ["brief"],
          ...(value === undefined ? {} : { programChatProjectSource: value }),
        },
      });
    const read = programChatProjectSourceForConfiguration;
    expect(read(at())).toBe(true);
    expect(read(at(true))).toBe(true);
    expect(read(at(false))).toBe(false);
    const digest = (configuration: KarstConfiguration) =>
      resolveKarstConfiguration(configuration, registry, "native").digest;
    // Existing projects keep their digests; turning the key off is a restart-required drift.
    expect(digest(at(true))).toBe(digest(at()));
    expect(digest(at(false))).not.toBe(digest(at()));
    expect(() => at("yes")).toThrow(
      expect.objectContaining({
        code: "KST_CONFIGURATION_INVALID",
        message: expect.stringContaining("agent.programChatProjectSource to be a boolean"),
      }),
    );
  });

  it("parses agent.network, networkAllow and networkRelay with defaults; only non-defaults change the digest", () => {
    const registry = registries([protocol("files")]);
    const at = (network: Record<string, unknown> = {}) =>
      validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["files"], instructionSet: ["brief"], ...network },
      });
    const absent = at();
    expect(agentNetworkForConfiguration(absent)).toBe("full");
    expect(agentNetworkAllowForConfiguration(absent)).toEqual([]);
    expect(agentNetworkRelayForConfiguration(absent)).toBe(false);

    const listed = at({
      network: "allowlist",
      networkAllow: ["https://example.com/docs", "http://localhost:8080/"],
      networkRelay: true,
    });
    expect(agentNetworkForConfiguration(listed)).toBe("allowlist");
    expect(agentNetworkAllowForConfiguration(listed)).toEqual([
      "https://example.com/docs",
      "http://localhost:8080/",
    ]);
    expect(agentNetworkRelayForConfiguration(listed)).toBe(true);
    // The list is kept under "full"; an empty list parses as [] (allowlist then permits nothing).
    expect(
      agentNetworkAllowForConfiguration(at({ network: "full", networkAllow: ["https://a.test/"] })),
    ).toEqual(["https://a.test/"]);
    expect(agentNetworkAllowForConfiguration(at({ networkAllow: [] }))).toEqual([]);
    // Canonical entries: an origin with or without its slash, a path, a non-default port.
    const canonical = [
      "https://a.test",
      "https://a.test/",
      "https://a.test/docs/v1",
      "http://localhost:8080/api/",
      "https://a.test/a%20b",
    ];
    expect(agentNetworkAllowForConfiguration(at({ networkAllow: canonical }))).toEqual(canonical);

    const digest = (value: KarstConfiguration) =>
      resolveKarstConfiguration(value, registry, "native").digest;
    expect(digest(at({ network: "full", networkAllow: [], networkRelay: false }))).toBe(
      digest(absent),
    );
    for (const changed of [{ network: "allowlist" }, { networkAllow: ["https://a.test/"] }]) {
      expect(digest(at(changed)), JSON.stringify(changed)).not.toBe(digest(absent));
    }
    // The relay exists only in karstbox: natively an edit is a no-op, not restart drift.
    const digestOn = (runtime: "native" | "browser-runtime", value: KarstConfiguration) =>
      resolveKarstConfiguration(value, registry, runtime).digest;
    expect(digestOn("native", at({ networkRelay: true }))).toBe(digestOn("native", absent));
    expect(digestOn("browser-runtime", at({ networkRelay: true }))).not.toBe(
      digestOn("browser-runtime", absent),
    );
  });

  it("refuses a malformed agent network setting with a distinct KST_CONFIGURATION_INVALID reason", () => {
    const at = (network: Record<string, unknown>) => () =>
      validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["files"], instructionSet: ["brief"], ...network },
      });
    const refusal = (reason: string) =>
      expect.objectContaining({
        code: "KST_CONFIGURATION_INVALID",
        repair: expect.objectContaining({ params: expect.objectContaining({ reason }) }),
      });
    for (const network of ["open", "", true, null]) {
      expect(at({ network }), JSON.stringify(network)).toThrowError(
        refusal("unsupported-agent-network"),
      );
    }
    for (const networkAllow of ["https://a.test/", { 0: "https://a.test/" }, null]) {
      expect(at({ networkAllow }), JSON.stringify(networkAllow)).toThrowError(
        refusal("malformed-network-allow"),
      );
    }
    for (const entry of [
      // Canonical form only: spelled differently from `new URL(entry).href`, or an origin with a slash-less form.
      " https://a.test/x",
      "https://a.test/x ",
      "https:a.test",
      "https:\\\\a.test/",
      "https://a.test/a\\b",
      "https://a.test/a\nb",
      "HTTPS://A.TEST:443/",
      "https://A.test/",
      "https://a.test:443/",
      "https://a.test/%2e%2e/admin",
      "https://a.test/a/../b",
      "https://a.test/a;b",
      "https://a.test/a%2Fb",
      "https://a.test/a%2fb",
      "https://a.test/a%5Cb",
      "https://a.test/a%5cb",
      "example.com",
      "ftp://a.test/",
      "file:///etc",
      "https://",
      "/docs",
      "https://a.test/x?q=1",
      "https://a.test/#top",
      "https://user:pw@a.test/",
      "https://user@a.test/",
      1,
      null,
      {},
    ]) {
      expect(at({ networkAllow: ["https://ok.test/", entry] }), JSON.stringify(entry)).toThrowError(
        refusal("malformed-network-prefix"),
      );
    }
    for (const networkRelay of ["true", 1, null]) {
      expect(at({ networkRelay }), JSON.stringify(networkRelay)).toThrowError(
        refusal("malformed-network-relay"),
      );
    }
  });

  it("refuses an unknown protocol identity without KST_PROJECT_ROOT_MISSING or KST_CONFIGURATION_INVALID", () => {
    const parsed = configuration(["files"], "brief");
    expect(parsed.agent.protocols).toEqual(["files"]);

    expect(KARST_CONFIGURATION_RESOLUTION_FAILURES).toContain("unknown-identity");
    expect(() =>
      resolveKarstConfiguration(parsed, registries([protocol("alpha")]), "native"),
    ).toThrow(
      expect.objectContaining({
        name: "KarstConfigurationResolutionError",
        code: "unknown-identity",
        params: { registry: "protocol", identity: "files" },
      }),
    );
    try {
      resolveKarstConfiguration(parsed, registries([protocol("alpha")]), "native");
      expect.unreachable("unknown protocol must refuse");
    } catch (error) {
      expect(error).toBeInstanceOf(KarstConfigurationResolutionError);
      expect(isKarstConfigurationResolutionError(error)).toBe(true);
      expect(isProjectDiagnosticError(error)).toBe(false);
    }
  });

  it("refuses an unknown, repeated or same-group instruction option without KST_CONFIGURATION_INVALID", () => {
    const refused = (selection: readonly string[], identity: string) =>
      expect(() =>
        resolveKarstConfiguration(
          configuration(["alpha"], selection),
          registries([protocol("alpha")], ["brief"]),
          "native",
        ),
      ).toThrow(
        expect.objectContaining({
          code: "unknown-identity",
          params: { registry: "instruction-set", identity },
        }),
      );
    refused(["withdrawn"], "withdrawn");
    refused(["brief", "brief"], "brief");
    // The production options: coder and assembler share group approach.
    for (const selection of [
      ["coder", "assembler"],
      ["probing", "assembler", "coder"],
    ])
      expect(() =>
        resolveKarstConfiguration(
          configuration(["patch"], selection),
          PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER.registries,
          "native",
        ),
      ).toThrow(
        expect.objectContaining({
          code: "unknown-identity",
          params: { registry: "instruction-set", identity: "coder" },
          message: expect.stringMatching(/both in group "approach"; select one/u),
        }),
      );
    // Any order of a valid selection resolves to the one sorted selection.
    const resolved = resolveKarstConfiguration(
      configuration(["patch"], ["probing", "prepared", "coder"]),
      PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER.registries,
      "native",
    );
    expect(resolved.configuration.agent.instructionSet).toEqual(["coder", "prepared", "probing"]);
    expect(resolved.instructionSet.selection).toEqual(["coder", "prepared", "probing"]);
  });

  it("does not fall through when a mixed population includes an unknown protocol", () => {
    const resolvedAlpha = resolveKarstConfiguration(
      configuration(["alpha"], "brief"),
      registries([protocol("alpha"), protocol("zeta")]),
      "native",
    );
    expect(resolvedAlpha.configuration.agent.protocols).toEqual(["alpha"]);
    expect(resolvedAlpha.protocols.ids).toEqual(["alpha"]);

    expect(() =>
      resolveKarstConfiguration(
        configuration(["alpha", "files"], "brief"),
        registries([protocol("alpha"), protocol("zeta")]),
        "native",
      ),
    ).toThrow(
      expect.objectContaining({
        code: "unknown-identity",
        params: { registry: "protocol", identity: "files" },
      }),
    );
    expect(() =>
      resolveKarstConfiguration(
        configuration(["files", "alpha"], "brief"),
        registries([protocol("alpha"), protocol("zeta")]),
        "native",
      ),
    ).toThrow(
      expect.objectContaining({
        params: { registry: "protocol", identity: "files" },
      }),
    );
  });

  it("canonicalizes protocol order so permutations share normalized config and digest", () => {
    const held = registries([protocol("zeta"), protocol("alpha")], ["brief"]);
    const expectedConfiguration = {
      data: { database: { kind: "pglite" as const } },
      style: { nfCandidateDiscovery: false },
      execution: {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
        previews: true,
        partialComponentPreviews: true,
      },
      delivery: {},
      admission: { confirmations: false },
      authoring: { autoRepair: false, autoReprint: false },
      agent: {
        protocols: ["alpha", "zeta"],
        instructionSet: ["brief"],
      },
    };
    const expectedDigest = canonicalDigest(expectedConfiguration);
    const zetaAlpha = resolveKarstConfiguration(
      configuration(["zeta", "alpha"], "brief"),
      held,
      "native",
    );
    const alphaZeta = resolveKarstConfiguration(
      configuration(["alpha", "zeta"], "brief"),
      held,
      "native",
    );

    expect(zetaAlpha.configuration).toEqual(expectedConfiguration);
    expect(alphaZeta.configuration).toEqual(expectedConfiguration);
    expect(zetaAlpha.configuration.data).toEqual({ database: { kind: "pglite" } });
    expect(zetaAlpha.digest).toBe(expectedDigest);
    expect(alphaZeta.digest).toBe(expectedDigest);
    expect(zetaAlpha.digest).toBe(canonicalDigest(zetaAlpha.configuration));
    expect(zetaAlpha.digest).toMatch(
      new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`, "u"),
    );
    expect(zetaAlpha.protocols.ids).toEqual(["alpha", "zeta"]);
    expect(zetaAlpha.protocols.definitions).toEqual([
      held.protocols.definition("alpha"),
      held.protocols.definition("zeta"),
    ]);
    expect(alphaZeta.protocols.definitions).toEqual(zetaAlpha.protocols.definitions);
    expect(zetaAlpha.instructionSet).toEqual(held.instructionSets.resolve(["brief"]));
    expect(alphaZeta.instructionSet).toEqual(zetaAlpha.instructionSet);
  });

  it("keeps normalized config and digest independent of registry insertion order", () => {
    const config = configuration(["zeta", "alpha"], "brief");
    const expectedConfiguration = {
      data: { database: { kind: "pglite" as const } },
      style: { nfCandidateDiscovery: false },
      execution: {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
        previews: true,
        partialComponentPreviews: true,
      },
      delivery: {},
      admission: { confirmations: false },
      authoring: { autoRepair: false, autoReprint: false },
      agent: {
        protocols: ["alpha", "zeta"],
        instructionSet: ["brief"],
      },
    };
    const expectedDigest = canonicalDigest(expectedConfiguration);
    const zetaFirst = resolveKarstConfiguration(
      config,
      registries([protocol("zeta"), protocol("alpha")]),
      "native",
    );
    const alphaFirst = resolveKarstConfiguration(
      config,
      registries([protocol("alpha"), protocol("zeta")]),
      "native",
    );
    expect(zetaFirst.configuration).toEqual(expectedConfiguration);
    expect(alphaFirst.configuration).toEqual(expectedConfiguration);
    expect(zetaFirst.digest).toBe(expectedDigest);
    expect(alphaFirst.digest).toBe(expectedDigest);
    expect(zetaFirst.protocols.definitions.map((entry) => entry.id)).toEqual(["alpha", "zeta"]);
    expect(
      zetaFirst.protocols.definitions.map((entry) => ({
        id: entry.id,
        toolSpecs: entry.toolSpecs,
      })),
    ).toEqual(
      alphaFirst.protocols.definitions.map((entry) => ({
        id: entry.id,
        toolSpecs: entry.toolSpecs,
      })),
    );
    expect(zetaFirst.instructionSet).toEqual(instruction("brief"));
    expect(alphaFirst.instructionSet).toEqual(zetaFirst.instructionSet);
  });

  it("refuses duplicate public tool names as invalid-composition, not KST_CONFIGURATION_INVALID", () => {
    expect(KARST_CONFIGURATION_RESOLUTION_FAILURES).toContain("invalid-composition");
    expect(() =>
      resolveKarstConfiguration(
        configuration(["alpha", "zeta"], "brief"),
        registries([protocol("alpha", "shared_tool"), protocol("zeta", "shared_tool")]),
        "native",
      ),
    ).toThrow(
      expect.objectContaining({
        name: "KarstConfigurationResolutionError",
        code: "invalid-composition",
        params: {
          reason: "duplicate-tool-name",
          toolName: "shared_tool",
          protocols: ["alpha", "zeta"],
        },
      }),
    );
    try {
      resolveKarstConfiguration(
        configuration(["alpha", "zeta"], "brief"),
        registries([protocol("alpha", "shared_tool"), protocol("zeta", "shared_tool")]),
        "native",
      );
      expect.unreachable("duplicate tool names must refuse");
    } catch (error) {
      expect(isKarstConfigurationResolutionError(error)).toBe(true);
      expect(isProjectDiagnosticError(error)).toBe(false);
    }
  });

  it("leaves T3A syntax refusals on KST_CONFIGURATION_INVALID and does not map them through resolution", () => {
    const refusals: Array<{ run: () => void; reason: string }> = [
      {
        run: () =>
          validateKarstConfiguration({
            data: { database: { kind: "pglite" } },
            agent: { protocols: ["Objects"], instructionSet: ["brief"] },
          }),
        reason: "malformed-identity",
      },
      { run: () => parseKarstConfiguration("{"), reason: "malformed-json" },
      {
        run: () =>
          validateKarstConfiguration({
            data: { database: { kind: "pglite" } },
            agent: { protocols: [], instructionSet: ["brief"] },
          }),
        reason: "empty-protocol-population",
      },
      {
        run: () =>
          validateKarstConfiguration({
            data: { database: { kind: "pglite" } },
            agent: { protocols: ["alpha", "alpha"], instructionSet: ["brief"] },
          }),
        reason: "duplicate-protocol",
      },
    ];
    for (const { run, reason } of refusals) {
      try {
        run();
        expect.unreachable(`expected KST_CONFIGURATION_INVALID ${reason}`);
      } catch (error) {
        expect(error).toMatchObject({
          code: "KST_CONFIGURATION_INVALID",
          repair: { id: "fix-karst-configuration", params: { reason } },
        });
        expect(isProjectDiagnosticError(error)).toBe(true);
        expect(isKarstConfigurationResolutionError(error)).toBe(false);
      }
    }

    const unknown = configuration(["files"], "brief");
    expect(unknown.agent.protocols).toEqual(["files"]);
    expect(() =>
      resolveKarstConfiguration(unknown, registries([protocol("alpha")]), "native"),
    ).toThrow(KarstConfigurationResolutionError);
  });

  it("changes the digest when the instruction set, protocol population, or discovery mode changes", () => {
    const held = {
      protocols: createProtocolRegistry([protocol("alpha"), protocol("zeta")]),
      instructionSets: instructionRegistry(["brief", "verbose"]),
    };
    const alphaBrief = resolveKarstConfiguration(configuration(["alpha"], "brief"), held, "native");
    const alphaVerbose = resolveKarstConfiguration(
      configuration(["alpha"], "verbose"),
      held,
      "native",
    );
    const bothBrief = resolveKarstConfiguration(
      configuration(["alpha", "zeta"], "brief"),
      held,
      "native",
    );
    const nfBrief = resolveKarstConfiguration(
      configuration(["alpha"], "brief", true),
      held,
      "native",
    );
    expect(alphaBrief.digest).not.toBe(alphaVerbose.digest);
    expect(alphaBrief.digest).not.toBe(bothBrief.digest);
    expect(alphaBrief.digest).not.toBe(nfBrief.digest);
    expect(alphaBrief.configuration.agent.instructionSet).toEqual(["brief"]);
    expect(alphaVerbose.configuration.agent.instructionSet).toEqual(["verbose"]);
  });
});

describe("production project agent composition", () => {
  const productionConfiguration = configuration(["patch"], "default");
  const patchConfiguration = acceptedSourceConfiguration(["patch"]);
  const servingProjection = projectionFor(undefined);
  const draftServingProjection = servingProjection;
  const host = COMPOSITION_HOST;
  it("compiles each preset's grant: the base roster minus its exclusions, its session tools and its target scope", async () => {
    // Attachment hooks on, so the program role's attach_program is in the roster.
    const material = draftMaterial(["patch"], true);
    const deployment = draftServingProjection;
    const program = (
      policy: ReturnType<typeof conversationPolicyV1>,
    ): ConversationGrantBindingV1 => ({ boundProgram: "orders", owner: "program", policy });
    const rows: readonly (readonly [string, ConversationGrantBindingV1])[] = [
      ["terminal", { policy: TERMINAL_CONVERSATION_POLICY_V1 }],
      ["helm", { owner: "helm", policy: conversationPolicyV1("standard") }],
      // An application row that stores no policy has the Helm chat's policy, not its grant.
      ["application standard", { owner: "application", policy: conversationPolicyV1("standard") }],
      [
        "application default",
        {
          owner: "application",
          policy: conversationPolicyV1("standard", { instructions: "Answer in English." }),
        },
      ],
      ["reduced", { owner: "application", policy: conversationPolicyV1("reduced") }],
      ["program", program(conversationPolicyV1("program"))],
      [
        "program without the project",
        program(conversationPolicyV1("program", { projectTarget: false })),
      ],
      ["member program", program(NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1)],
    ];
    const plain = bindProjectAgentComposition(material, host);
    const base = plain.manifest.tools.map((tool) => tool.name);
    for (const [row, binding] of rows) {
      const { policy } = binding;
      const owner = sourceTargetHostFixture("orders");
      const scope = conversationTargetScope(binding, async () => undefined);
      const bound =
        scope === undefined
          ? plain
          : bindProjectAgentComposition(
              material,
              { ...host, sourceTargetHost: owner.sourceTargetHost },
              { scope },
            );
      const asked: unknown[] = [];
      const appRequests: unknown[] = [];
      const saved: unknown[] = [];
      const observed = { outcome: "refused", diagnostics: [] } as never;
      const grant = compileConversationGrant(bound, binding, {
        appRequest: async (request) => {
          appRequests.push(request);
          return observed;
        },
        ask: async (args) => {
          asked.push(args);
          return { status: "cancelled", reason: "user" };
        },
        askQuestions: async () => ({ status: "skipped" }),
        readPage: async () => ({ outcome: "ok", page: {} }),
        readServerFailures: async () => ({ revision: 1, outcome: "ok", failures: [] }),
        saveAttachment: async (args) => {
          saved.push(args);
          return { revision: 1, status: "saved" };
        },
      });
      const names = grant.manifest.tools.map((tool) => tool.name);
      // Only Helm's own chat saves attachments (Agent asset writes ruling 6).
      const savesAttachments = binding.owner === "helm";
      expect(names, row).toEqual(
        [
          ...base.filter((name) => !policy.excludedTools.has(name)),
          ...(policy.questions
            ? ["await_program", "ask_questions", "read_page_context", "app_observe", "app_act"]
            : []),
          ...(policy.questions && policy.projectTarget ? ["read_server_failures"] : []),
          ...(savesAttachments ? ["attachment_save"] : []),
        ].sort(),
      );
      expect(grant.surface.specs).toBe(grant.manifest.tools);
      const save = { attachment: "8e1d44a0c2f9", path: "public/logo.png" };
      if (savesAttachments)
        expect(await grant.surface.call("attachment_save", save, INVOCATION_CONTEXT)).toEqual({
          revision: 1,
          status: "saved",
        });
      else
        await expect(
          (async () => grant.surface.call("attachment_save", save, INVOCATION_CONTEXT))(),
          row,
        ).rejects.toThrow(TypeError);
      expect(saved, row).toEqual(savesAttachments ? [save] : []);
      // A terminal attachment has neither question tool.
      expect(grant.surface.has("ask_questions"), row).toBe(policy.questions);
      for (const name of policy.excludedTools) {
        expect(grant.surface.has(name), `${row} ${name}`).toBe(false);
        await expect(
          grant.surface.call(name, {}, INVOCATION_CONTEXT),
          `${row} ${name}`,
        ).rejects.toThrow(TypeError);
      }
      if (policy.questions) {
        await grant.surface.call(
          "await_program",
          { programId: "form", result: "number" },
          INVOCATION_CONTEXT,
        );
        expect(asked, row).toEqual([{ programId: "form", result: "number" }]);
        expect(
          await grant.surface.call("ask_questions", { questions: [] }, INVOCATION_CONTEXT),
          row,
        ).toEqual({ status: "skipped" });
        // app_observe and app_act send their exact request to the sender's tab; malformed
        // arguments, a missing intent among them, refuse KST_APP_OBSERVATION_UNAVAILABLE without sending.
        const steps = [{ kind: "click", t: 0 }];
        expect(
          await grant.surface.call(
            "app_observe",
            { intent: "List orders", route: "/orders" },
            INVOCATION_CONTEXT,
          ),
          row,
        ).toBe(observed);
        expect(
          await grant.surface.call(
            "app_act",
            { intent: "Open the first order", snapshotId: "pc1", steps },
            INVOCATION_CONTEXT,
          ),
          row,
        ).toBe(observed);
        // A replayed act carries its recorded step results from the call's private metadata.
        const recordedSteps = [{ kind: "click", outcome: "target-covered", detail: "covered" }];
        await grant.surface.call(
          "app_act",
          { intent: "Open the first order", snapshotId: "pc1", steps },
          { ...INVOCATION_CONTEXT, replayStepOutcomes: recordedSteps as never },
        );
        expect(appRequests, row).toEqual([
          { kind: "observe", intent: "List orders", route: "/orders" },
          { kind: "act", intent: "Open the first order", snapshotId: "pc1", steps },
          { kind: "act", intent: "Open the first order", snapshotId: "pc1", steps, recordedSteps },
        ]);
        for (const [name, args, reason] of [
          ["app_observe", { intent: "List orders", route: "orders" }, "arguments"],
          ["app_observe", { intent: "List orders", tab: 2 }, "arguments"],
          ["app_observe", { route: "/orders" }, "arguments"],
          ["app_act", { intent: "Open", snapshotId: "pc1", steps: [] }, "arguments"],
          [
            "app_act",
            { intent: "Open", snapshotId: "pc1", steps: [{ kind: "tap", t: 0 }] },
            "arguments",
          ],
          ["app_act", { intent: "", snapshotId: "pc1", steps }, "arguments"],
        ] as const)
          expect(await grant.surface.call(name, args, INVOCATION_CONTEXT), row).toMatchObject({
            outcome: "refused",
            diagnostics: [
              {
                code: "KST_APP_OBSERVATION_UNAVAILABLE",
                repair: { id: "follow-app-refusal", params: { reason, tool: name } },
              },
            ],
          });
        expect(appRequests, row).toHaveLength(3);
      }
      // The prompt compiled for exactly this roster, with the policy's sections.
      expect(digestAgentToolManifest(grant.manifest)).toBe(grant.composedPrompt.manifestDigest);
      const compiled = compileAgentPrompt(grant.composedPrompt, { snapshot: SNAPSHOT, deployment });
      expectPromptManifestCorrespondence(compiled.prompt, grant.manifest);
      expect(
        grant.manifest.tools.some((tool) => tool.name === "read_page_context"),
        row,
      ).toBe(policy.questions);
      expect(compiled.prompt.includes("call ask_questions"), row).toBe(policy.questions);
      const ids = compiled.sections.map((section) => section.id);
      expect(ids.includes("conversation:application-instructions"), row).toBe(
        policy.instructions !== undefined,
      );
      expect(ids.includes("program:binding"), row).toBe(policy.prompt.role === "program");
      // attachment_save's guidance line comes with the tool.
      expect(ids.includes("core:attachments"), row).toBe(savesAttachments);
      if (policy.prompt.role === "project") continue;
      // The program role: its tools default to the bound program.
      expect(names.includes("application_read"), row).toBe(policy.projectTarget);
      expect(names.includes("application_write"), row).toBe(true);
      const context = {
        ...INVOCATION_CONTEXT,
        attachment: { revision: 1 as const, client: "pi" as const, key: "orders-chat" },
      };
      expect(mcpJson(await grant.surface.call("source_list", {}, context)), row).toMatchObject({
        outcome: "listed",
        rows: [],
      });
      expect(
        mcpJson(
          await grant.surface.call(
            "source_list",
            { target: { kind: "program", programId: "other" } },
            context,
          ),
        ),
      ).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_TARGET_OUTSIDE_PROGRAM_GRANT",
            repair: { params: { reason: "target-not-granted", programId: "orders" } },
          },
        ],
      });
      // attach_program places only an admitted program; repair-all reaches every attachment.
      if (policy.excludedTools.has("attach_program")) continue;
      for (const args of [
        { action: "attach", programId: "other", expectedSelectionId: `as1_b3:${"a".repeat(32)}` },
        { action: "repair-all", expectedSelectionId: `as1_b3:${"a".repeat(32)}` },
      ]) {
        expect(await grant.surface.call("attach_program", args, context)).toMatchObject({
          outcome: "refused",
          diagnostics: [
            {
              code: "KST_TARGET_OUTSIDE_PROGRAM_GRANT",
              repair: { params: { reason: "target-not-granted", tool: "attach_program" } },
            },
          ],
        });
      }
    }
    // A terminal grant adds and omits nothing: it is the base composition.
    expect(compileConversationGrant(plain, rows[0]![1])).toBe(plain);
  });

  it("defines the member program policy: its own program, no attachment selection, no private network", () => {
    const member = NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1;
    expect(member).toMatchObject({
      preset: "program",
      projectTarget: false,
      privateNetworkDenied: true,
    });
    for (const name of ["application_read", "attach_program", "set_program_attachment"])
      expect(member.excludedTools.has(name), name).toBe(true);
    // A held confirmation is the project's: from a member's chat it would commit application source.
    expect(policyRefusesCommand(member, "confirm_operation")).toBe(true);
    // Neither attachment tool is a protocol tool, on any source protocol.
    const binding = { boundProgram: "orders", policy: member };
    const grant = compileConversationGrant(
      bindProjectAgentComposition(
        draftMaterial(["bash", "patch", "source-edit"], true),
        { ...host, sourceTargetHost: sourceTargetHostFixture("orders").sourceTargetHost },
        { scope: conversationTargetScope(binding, async () => undefined)! },
      ),
      binding,
    );
    const roster = grant.manifest.tools.map((tool) => tool.name);
    expect(roster).toEqual(expect.arrayContaining(["bash", "apply_patch", "source_edit"]));
    expect(roster).not.toContain("attach_program");
    expect(roster).not.toContain("set_program_attachment");
    const { prompt } = compileAgentPrompt(grant.composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: draftServingProjection,
    });
    // prompts/conversation.md names the excluded attachment tools as unavailable.
    const unavailable = PROMPT_FRAGMENTS["conversation:unavailable-tools"].find((paragraph) =>
      paragraph.when.some(
        (condition) => "excluded" in condition && condition.excluded.includes("attach_program"),
      ),
    )!.text;
    expect(prompt.split("\n")).toContain(unavailable);
    expect(prompt).not.toMatch(/attach_program|set_program_attachment|application_read/u);
    // Author chats, the terminal's included, deny nothing.
    for (const policy of [
      TERMINAL_CONVERSATION_POLICY_V1,
      conversationPolicyV1("standard"),
      conversationPolicyV1("reduced"),
      conversationPolicyV1("program"),
      conversationPolicyV1("program", { projectTarget: false }),
    ])
      expect(policy.privateNetworkDenied).toBe(false);
    // Only a program conversation's scope carries the denial to its surface.
    for (const preset of ["standard", "reduced"] as const)
      expect(() => conversationPolicyV1(preset, { privateNetworkDenied: true })).toThrow(TypeError);
  });

  it("launches again when the network denial changes", () => {
    const author = conversationPolicyV1("program", { projectTarget: false });
    const denied = conversationPolicyV1("program", {
      projectTarget: false,
      privateNetworkDenied: true,
    });
    expect(policyLaunchesAlike(author, author)).toBe(true);
    expect(policyLaunchesAlike(author, denied)).toBe(false);
    expect(policyLaunchesAlike(denied, author)).toBe(false);
    expect(policyLaunchesAlike(author, NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1)).toBe(false);
    expect(policyLaunchesAlike(denied, NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1)).toBe(true);
  });

  describe("bash's curl under a conversation policy", () => {
    const hostFetch = () =>
      vi.fn<NonNullable<ProtocolHost["agentFetch"]>>(async (url) => ({
        status: 200,
        statusText: "OK",
        headers: {},
        body: new TextEncoder().encode("reached"),
        url,
      }));
    /** The surface a program conversation gets: its scope from its policy, as the runtime binds it. */
    const chat = (
      policy: ReturnType<typeof conversationPolicyV1>,
      agentFetch?: NonNullable<ProtocolHost["agentFetch"]>,
      networkAllow?: readonly string[],
    ) => {
      const binding = { boundProgram: "orders", policy };
      const composed = createProjectAgentCompositionMaterial({
        admissionRuntime: "native",
        configuration: {
          ...configuration(["bash"], "default"),
          ...(networkAllow === undefined
            ? {}
            : {
                agent: {
                  ...configuration(["bash"], "default").agent,
                  network: "allowlist" as const,
                  networkAllow: [...networkAllow],
                },
              }),
        },
        configurationPath: "/project/karst.config.json",
        clientEnabled: true,
        servingProjection: draftServingProjection,
      });
      const { surface } = bindProjectAgentComposition(
        composed,
        {
          ...host,
          sourceTargetHost: sourceTargetHostFixture("orders").sourceTargetHost,
          ...(agentFetch === undefined ? {} : { agentFetch }),
        },
        { scope: conversationTargetScope(binding, async () => undefined)! },
      );
      let invocation = 0;
      return async (script: string) => {
        invocation += 1;
        const result = mcpJson(
          await surface.call(
            "bash",
            { script },
            {
              ...INVOCATION_CONTEXT,
              invocationId: `ati1_b3:${invocation.toString(16).padStart(32, "f")}`,
              attachment: { revision: 1, client: "pi", key: "orders-chat" },
            },
          ),
        ) as { rows: readonly { exitCode: number; stdout: string; stderr: string }[] };
        return result.rows[0]!;
      };
    };
    const AUTHOR = conversationPolicyV1("program", { projectTarget: false });
    const MEMBER = NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1;
    const PRIVATE = ["http://127.0.0.1:9/", "http://10.0.0.1/", "http://[::ffff:192.168.0.1]/"];

    it("a member chat over a host fetch refuses private addresses; an author chat follows agent.network", async () => {
      const member = hostFetch();
      const run = chat(MEMBER, member);
      for (const url of PRIVATE)
        expect(await run(`curl -sS ${url}`), url).toMatchObject({
          exitCode: 7,
          stderr: expect.stringContaining("private/loopback IP address blocked"),
        });
      expect(member).not.toHaveBeenCalled();
      // A public address still goes out, not following.
      expect(await run("curl -sS https://example.com/")).toMatchObject({
        exitCode: 0,
        stdout: "reached",
      });
      expect(member.mock.calls.map(([url, options]) => [url, options?.followRedirects])).toEqual([
        ["https://example.com/", false],
      ]);

      const author = hostFetch();
      expect(await chat(AUTHOR, author)(`curl -sS ${PRIVATE[0]}`)).toMatchObject({
        exitCode: 0,
        stdout: "reached",
      });
      expect(author.mock.calls[0]![0]).toBe(PRIVATE[0]);
    });

    it("a member chat on the native network refuses a loopback server; an author chat reaches it", async () => {
      const requests: string[] = [];
      const server = createServer((request, response) => {
        requests.push(request.url!);
        response.end("served");
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      try {
        for (const policy of [MEMBER, AUTHOR]) {
          const refused = policy === MEMBER;
          const outcome = refused
            ? { exitCode: 7, stderr: expect.stringContaining("private/loopback IP address") }
            : { exitCode: 0, stdout: "served" };
          expect(await chat(policy)(`curl -sS ${url}/full`)).toMatchObject(outcome);
          expect(await chat(policy, undefined, [url])(`curl -sS ${url}/listed`)).toMatchObject(
            outcome,
          );
        }
        expect(requests).toEqual(["/full", "/listed"]);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });

  it("composes each conversation with its binding's instruction set; the fast path equals the full composition", () => {
    const resolver = createProjectAgentCompositionMaterialResolver({
      protocols: PRODUCTION_AGENT_PROTOCOL_REGISTRY,
      instructionSets: TWO_INSTRUCTION_SETS,
    });
    const materialOn = (instructionSet: string | readonly string[]) =>
      resolver({
        admissionRuntime: "native",
        configuration: configuration(["patch"], instructionSet),
        configurationPath: "/project/karst.config.json",
        clientEnabled: true,
        servingProjection: draftServingProjection,
      });
    const fixture = FIXTURE_INSTRUCTION_SET.selection;
    const standard = conversationPolicyV1("standard");
    // The policy that takes the fast path: the project role with no questions or exclusions.
    const plain = TERMINAL_CONVERSATION_POLICY_V1;
    const resolveTarget = (async () => {
      throw new Error("composition-only fixture resolves no target");
    }) as never;
    const compiled = (prompt: ComposedAgentPrompt) =>
      compileAgentPrompt(prompt, { snapshot: SNAPSHOT, deployment: draftServingProjection });
    // The plain kind and the classifier-helpers kind (resolve_target among the shared tools).
    for (const helpers of [false, true]) {
      const bind = (instructionSet: string | readonly string[]) =>
        bindProjectAgentComposition(
          materialOn(instructionSet),
          host,
          helpers ? { resolveTarget } : {},
        );
      const kind = `helpers ${String(helpers)}`;
      // A project on `default`: two Helm chats on different instruction sets.
      const project = bind("default");
      const onDefault = compileConversationGrant(project, {
        policy: standard,
        instructionSet: [],
      });
      const onFixture = compileConversationGrant(project, {
        policy: standard,
        instructionSet: fixture,
      });
      expect(onDefault.composedPrompt.instructionSet.selection, kind).toEqual([]);
      expect(onFixture.composedPrompt.instructionSet.selection, kind).toEqual(fixture);
      // The instruction set changes the prompt, never the tools.
      expect(onFixture.composedPrompt.manifestDigest, kind).toBe(
        onDefault.composedPrompt.manifestDigest,
      );
      expect(compiled(onFixture.composedPrompt).digest, kind).not.toBe(
        compiled(onDefault.composedPrompt).digest,
      );
      // The prompts differ only in the section the fixture set inserts.
      const sizes = (prompt: ComposedAgentPrompt) =>
        compiled(prompt).sections.map(({ id, byteLength }) => [id, byteLength] as const);
      expect(
        sizes(onFixture.composedPrompt).filter(([id]) => id !== FIXTURE_SECTION),
        kind,
      ).toEqual(sizes(onDefault.composedPrompt));
      expect(
        sizes(onFixture.composedPrompt).filter(([id]) => id === FIXTURE_SECTION),
        kind,
      ).toHaveLength(1);
      const fixturePrompt = compiled(onFixture.composedPrompt).prompt;
      expect(fixturePrompt.replace(`${FIXTURE_TEXT}\n\n`, ""), kind).not.toBe(fixturePrompt);
      expect(fixturePrompt.replace(`${FIXTURE_TEXT}\n\n`, ""), kind).toBe(
        compiled(onDefault.composedPrompt).prompt,
      );

      // Warm = cold for the fast path (`base` returned unchanged). On the project's own set it is
      // taken; on another set it is not, and the composed grant equals the one a project whose
      // own set that is serves from its fast path.
      expect(compileConversationGrant(project, { policy: plain }), kind).toBe(project);
      expect(compileConversationGrant(project, { policy: plain, instructionSet: [] }), kind).toBe(
        project,
      );
      const warm = compileConversationGrant(project, { policy: plain, instructionSet: fixture });
      expect(warm, kind).not.toBe(project);
      const cold = bind(fixture);
      const coldGrant = compileConversationGrant(cold, { policy: plain, instructionSet: fixture });
      expect(coldGrant, kind).toBe(cold);
      expect(warm.composedPrompt.instructionSet.selection, kind).toEqual(fixture);
      expect(compiled(warm.composedPrompt), kind).toEqual(compiled(coldGrant.composedPrompt));
      expect(warm.composedPrompt.manifestDigest, kind).toBe(
        coldGrant.composedPrompt.manifestDigest,
      );
      expect(warm.manifest, kind).toEqual(coldGrant.manifest);
      // Each fast path equals the full composition it skips.
      for (const [base, instructionSet] of [
        [project, []],
        [cold, fixture],
      ] as const) {
        expect(
          compiled(conversationComposedPrompt(base, { policy: plain, instructionSet })),
          kind,
        ).toEqual(compiled(base.composedPrompt));
      }
    }
  });

  it("digests the tool manifest only when a grant first reads it, once", () => {
    const spans: string[] = [];
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = global.__karstWorkSinkV1;
    global.__karstWorkSinkV1 = {
      count() {},
      mark() {},
      span: (name: string) => {
        spans.push(name);
      },
    };
    try {
      // Project open: material resolution and the session's surface binding.
      const material = productionMaterial(["patch"]);
      const bound = bindProjectAgentComposition(material, host);
      const helm = compileConversationGrant(bound, { policy: conversationPolicyV1("standard") });
      expect(spans).not.toContain("authoring-surface.agent-tool-manifest-digest");
      // An attachment grant reads it.
      expect(bound.composedPrompt.manifestDigest).toBe(digestAgentToolManifest(material.manifest));
      expect(material.composedPrompt.manifestDigest).toBe(bound.composedPrompt.manifestDigest);
      expect(
        spans.filter((name) => name === "authoring-surface.agent-tool-manifest-digest"),
      ).toHaveLength(1);
      expect(helm.composedPrompt!.manifestDigest).toBe(digestAgentToolManifest(helm.manifest));
      expect(
        spans.filter((name) => name === "authoring-surface.agent-tool-manifest-digest"),
      ).toHaveLength(2);
    } finally {
      global.__karstWorkSinkV1 = previous;
    }
  });

  it("composes the startup prompt on first read, once, and refuses a duplicate tool at start", () => {
    const composed: number[] = [];
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = global.__karstWorkSinkV1;
    global.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        if (name === "project-service.agent-composition.prompt-composed") composed.push(amount);
      },
      mark() {},
      span() {},
    };
    try {
      // Project open composes nothing.
      const material = productionMaterial(["patch"]);
      expect(composed).toEqual([]);
      // The first read composes, and the bind and every later read reuse that one result.
      const prompt = material.composedPrompt;
      expect(composed).toEqual([1]);
      const bound = bindProjectAgentComposition(material, host);
      expect(material.manifest).toBe(prompt.manifest);
      expect(bound.composedPrompt).toBe(prompt);
      expect(composed).toEqual([1]);
      // A bind that comes first composes it just the same.
      const first = productionMaterial(["patch"]);
      bindProjectAgentComposition(first, host);
      expect(composed).toEqual([1, 1]);

      // A tool that two owners contribute refuses when the material is created, composed or not.
      composed.length = 0;
      let refused: unknown;
      try {
        createProjectAgentCompositionMaterialResolver(
          registries([protocol("files", "read_history")]),
        )({
          admissionRuntime: "native",
          configuration: configuration(["files"], "brief"),
          configurationPath: "/project/karst.config.json",
          clientEnabled: true,
          servingProjection,
        });
      } catch (error) {
        refused = error;
      }
      expect(refused).toMatchObject({
        code: "KST_DUPLICATE_AGENT_TOOL_NAME",
        repair: { params: { reason: "duplicate-tool-name", toolName: "read_history" } },
      });
      expect(composed).toEqual([]);
    } finally {
      global.__karstWorkSinkV1 = previous;
    }
  });

  it("hashes no served projection at open, bind or a status read", async () => {
    // Hashing a projection iterates its registry rows (open reads them by code), so counting
    // iterations shows whether anything hashes it.
    let registryWalks = 0;
    const registry = new (class extends Map<string, unknown> {
      override [Symbol.iterator]() {
        registryWalks += 1;
        return super[Symbol.iterator]();
      }
    })(servingProjection.registry);
    const counted = Object.freeze({ ...servingProjection, registry }) as ServingProjection;
    const root = await mkdtemp(join(tmpdir(), "karst-composition-digest-"));
    await writeFile(
      join(root, "karst.config.json"),
      `${JSON.stringify(productionConfiguration)}\n`,
      "utf8",
    );
    try {
      const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
      const startup = createProjectAgentCompositionMaterial({
        admissionRuntime: "native",
        configuration: project.configuration,
        configurationPath: project.configurationPath,
        clientEnabled: true,
        servingProjection: counted,
      });
      bindProjectAgentComposition(startup, host);
      expect(await inspectProjectConfigurationDrift({ project, startup })).toEqual({
        status: { state: "current", activeDigest: startup.startup.digest },
      });
      expect(registryWalks).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  function acceptedSourceConfiguration(protocols: readonly string[]): KarstConfiguration {
    return validateKarstConfiguration({
      data: { database: { kind: "pglite" } },
      agent: { protocols },
    });
  }

  function productionMaterial(protocols: readonly string[]) {
    return createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: acceptedSourceConfiguration(protocols),
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection,
    });
  }

  /** The composition as production composes it. */
  function draftMaterial(protocols: readonly string[], attachmentHooks = false) {
    return createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: attachmentHooks
        ? { ...configuration(protocols, "default"), execution: { attachmentHooks: true } }
        : configuration(protocols, "default"),
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection: draftServingProjection,
    });
  }

  function expectAdvertisedImplementedCorrespondence(
    material: ReturnType<typeof createProjectAgentCompositionMaterial>,
    boundHost: ProtocolHost = host,
  ) {
    const bound = bindProjectAgentComposition(material, boundHost);
    const names = material.manifest.tools.map(({ name }) => name);
    expect(bound.surface.specs).toBe(material.manifest.tools);
    expect(bound.surface.specs).toEqual(material.manifest.tools);
    expect(new Set(names).size).toBe(names.length);
    expect(names.every((name) => bound.surface.has(name))).toBe(true);
    expect(bound.surface.has("not_a_registered_tool")).toBe(false);
    return bound;
  }

  it("registers bash, patch and source-edit without changing the default patch selection", () => {
    expect(PRODUCTION_AGENT_PROTOCOL_REGISTRY.ids).toEqual(["bash", "patch", "source-edit"]);
    expect(PRODUCTION_INSTRUCTION_SET_REGISTRY.options.map(({ id }) => id)).toEqual([
      "assembler",
      "coder",
      "prepared",
      "probing",
    ]);
    expect(PRODUCTION_AGENT_PROTOCOL_REGISTRY.definition("patch")).toMatchObject({
      id: "patch",
      toolSpecs: [PATCH_TOOL_SPEC_V1],
    });
    expect(
      PRODUCTION_AGENT_PROTOCOL_REGISTRY.definition("patch").toolSpecs.map(({ name }) => name),
    ).toEqual(["apply_patch"]);
    expect(PRODUCTION_AGENT_PROTOCOL_REGISTRY.definition("patch").sourceMutation?.toolName).toBe(
      "apply_patch",
    );
    expect(PRODUCTION_AGENT_PROTOCOL_REGISTRY.definition("source-edit")).toMatchObject({
      id: "source-edit",
      toolSpecs: SOURCE_EDIT_TOOL_SPECS_V1,
    });
    expect(
      PRODUCTION_AGENT_PROTOCOL_REGISTRY.definition("source-edit").toolSpecs.map(
        ({ name }) => name,
      ),
    ).toEqual(["source_edit"]);
    expect(
      PRODUCTION_AGENT_PROTOCOL_REGISTRY.definition("source-edit").sourceMutation?.toolName,
    ).toBe("source_edit");
    for (const id of PRODUCTION_AGENT_PROTOCOL_REGISTRY.ids) {
      const names = PRODUCTION_AGENT_PROTOCOL_REGISTRY.definition(id).toolSpecs.map(
        ({ name }) => name,
      );
      for (const shared of ["source_list", "source_read", "source_search"]) {
        expect(names).not.toContain(shared);
      }
    }
    const defaultPatch = draftMaterial(["patch"]);
    expect(defaultPatch.startup.configuration.agent).toEqual({
      protocols: ["patch"],
      instructionSet: [],
    });
    expect(defaultPatch.composedPrompt.protocolIds).toEqual(["patch"]);
    expect(defaultPatch.manifest.tools.map(({ name }) => name)).not.toContain("source_edit");
  });

  it("retains canonical snapshot-independent material without prompt bytes", () => {
    const material = createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: productionConfiguration,
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection,
    });
    expect(material.startup.configuration.agent).toEqual({
      protocols: ["patch"],
      instructionSet: [],
    });
    expect(material.composedPrompt.protocolIds).toEqual(["patch"]);
    expect(material.clientEnabled).toBe(true);
    expect(material.composedPrompt.manifestDigest).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(material).not.toHaveProperty("prompt");
    expect(material.composedPrompt).not.toHaveProperty("prompt");
    const serverOnly = createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: productionConfiguration,
      configurationPath: "/project/karst.config.json",
      clientEnabled: false,
      servingProjection,
    });
    expect(serverOnly.clientEnabled).toBe(false);
  });

  it("serves the exact sorted target patch manifest with prompt correspondence", () => {
    const material = createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: patchConfiguration,
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection,
    });
    const names = material.manifest.tools.map(({ name }) => name);
    expect(names).toEqual([
      "accept_draft",
      "application_read",
      "application_write",
      "apply_patch",
      "assembly_list",
      "assembly_read",
      "cleanup_database",
      "data_aggregate",
      "data_count",
      "data_create",
      "data_distinct",
      "data_find",
      "data_remove",
      "data_schema",
      "data_update",
      "dependency_add",
      "dependency_remove",
      "dependency_update",
      "discard_draft",
      "explain_diagnostic",
      "get_guidance",
      "read_history",
      "read_programs",
      "recover_write",
      "reprint",
      "restore_program",
      "restore_revision",
      "save_program",
      "set_program_profile",
      "source_list",
      "source_read",
      "source_search",
      "template_instance_list",
      "template_instance_read",
      "template_read",
      "template_search",
      "update_history",
      "view_revision",
    ]);
    expect(new Set(names).size).toBe(names.length);
    expect(material.sourceTarget).toBe(true);
    expect(material.sharedToolSpecs.map(({ name }) => name)).toEqual([...SHARED_SOURCE_TOOL_NAMES]);
    expect(
      material.sharedToolSpecs
        .slice(0, 3)
        .every((spec) => (spec.inputSchema as { required: string[] }).required.includes("target")),
    ).toBe(false);
    const bound = expectAdvertisedImplementedCorrespondence(material);
    expect(bound.surface.has("source_edit")).toBe(false);

    const compiled = compileAgentPrompt(material.composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: servingProjection,
    });
    expectPromptManifestCorrespondence(compiled.prompt, material.manifest);
    expect(compiled.prompt).toContain(rulesOf("patch"));
    expect(compiled.prompt).not.toContain("apply_revision");
    expect(compiled.prompt).not.toContain("source_edit");
    expect(compiled.prompt).not.toContain("retryRequest");
  });

  it("serves the exact sorted target Source Edit roster with prompt correspondence", () => {
    const material = productionMaterial(["source-edit"]);
    const names = material.manifest.tools.map(({ name }) => name);
    expect(names).toEqual([...SOURCE_EDIT_ONLY_TOOL_NAMES]);
    expect(new Set(names).size).toBe(38);
    expect(material.startup.protocols.ids).toEqual(["source-edit"]);
    expect(material.sourceTarget).toBe(true);
    expect(material.sharedToolSpecs.map(({ name }) => name)).toEqual([...SHARED_SOURCE_TOOL_NAMES]);
    expect(
      material.sharedToolSpecs
        .slice(0, 3)
        .every((spec) => (spec.inputSchema as { required: string[] }).required.includes("target")),
    ).toBe(false);
    const bound = expectAdvertisedImplementedCorrespondence(material);
    expect(bound.surface.has("apply_patch")).toBe(false);
    expect(bound.surface.has("apply_revision")).toBe(false);

    const compiled = compileAgentPrompt(material.composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: servingProjection,
    });
    expectPromptManifestCorrespondence(compiled.prompt, material.manifest);
    expect(compiled.prompt).toContain(rulesOf("source-edit"));
    expect(compiled.prompt).not.toContain("apply_patch");
    expect(compiled.prompt).not.toContain("apply_revision");
  });

  it("requires the actual target source owner for every selected standard grammar", () => {
    const { sourceTargetHost: _target, ...withoutOwner } = COMPOSITION_HOST;
    for (const protocols of [["patch"], ["source-edit"], ["patch", "source-edit"]]) {
      expect(() =>
        bindProjectAgentComposition(productionMaterial(protocols), withoutOwner),
      ).toThrow("Standard source target host is unavailable");
    }
  });

  it("serves Patch and Source Edit through one sorted target composition", () => {
    const material = productionMaterial(["source-edit", "patch"]);
    const names = material.manifest.tools.map(({ name }) => name);
    expect(material.startup.protocols.ids).toEqual(["patch", "source-edit"]);
    expect(names).toEqual([...PATCH_SOURCE_EDIT_TOOL_NAMES]);
    expect(new Set(names).size).toBe(39);
    expect(material.sourceTarget).toBe(true);
    expect(material.sharedToolSpecs.map(({ name }) => name)).toEqual([...SHARED_SOURCE_TOOL_NAMES]);
    const bound = expectAdvertisedImplementedCorrespondence(material);
    expect(names.every((name) => bound.surface.has(name))).toBe(true);

    const compiled = compileAgentPrompt(material.composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: servingProjection,
    });
    expectPromptManifestCorrespondence(compiled.prompt, material.manifest);
    expect(compiled.prompt).toContain(rulesOf("patch"));
    expect(compiled.prompt).toContain(rulesOf("source-edit"));

    const reversed = productionMaterial(["patch", "source-edit"]);
    expect(reversed.manifest).toEqual(material.manifest);
    expect(reversed.composedPrompt.manifestDigest).toBe(material.composedPrompt.manifestDigest);
  });

  it("dispatches observations and both source grammars through one genuine target coordinator", async () => {
    const owner = sourceTargetHostFixture();
    const composition = expectAdvertisedImplementedCorrespondence(
      productionMaterial(["patch", "source-edit"]),
      { ...COMPOSITION_HOST, sourceTargetHost: owner.sourceTargetHost },
    );
    let index = 0;
    const call = async (name: string, args: Record<string, unknown>) =>
      mcpJson(
        await composition.surface.call(
          name,
          { target: owner.target, ...args },
          {
            revision: 1,
            transport: "mcp",
            invocationId: `ati1_b3:${(++index).toString(16).padStart(32, "0")}`,
            attachment: { revision: 1, client: "other", key: "composition" },
          },
        ),
      );
    const empty = await call("source_list", {});
    expect(empty).toMatchObject({ revision: 1, outcome: "listed", basis: owner.basis, rows: [] });
    const saved = await call("apply_patch", {
      basis: owner.basis,
      patch: `*** Begin Patch\n*** Add File: ${owner.path}\n+export function Card() { return <b>Ready</b>; }\n*** End Patch\n`,
    });
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    expect(await call("source_read", { selections: [{ path: owner.path }] })).toMatchObject({
      outcome: "read",
      rows: [{ text: expect.stringContaining("Ready") }],
    });
    expect(await call("source_search", { query: "Ready" })).toMatchObject({
      outcome: "searched",
      rows: [{ path: owner.path }],
    });
    const proposal = {
      files: [
        {
          kind: "replace",
          path: owner.path,
          replacements: [{ oldText: "Ready", newText: "Next" }],
        },
      ],
    };
    const before = await owner.backing.read();
    expect(
      await call("source_edit", {
        dryRun: true,
        basis: saved.savedBasis,
        ...proposal,
      }),
    ).toMatchObject({ outcome: "previewed", assessment: { outcome: "qualified" } });
    expect(await owner.backing.read()).toEqual(before);
    expect(await owner.service.history(owner.target.programId)).toHaveLength(1);
    const next = await call("source_edit", { basis: saved.savedBasis, ...proposal });
    expect(next.status, JSON.stringify(next)).toBe("saved");
    expect(await owner.service.history(owner.target.programId)).toHaveLength(2);
    expect(
      (await owner.service.open(owner.target.programId))!.head.material.modules[0]!.source,
    ).toContain("Next");
  });

  it("passes exact invocation context through the protocol helper and composition", async () => {
    const toolSpec = Object.freeze({
      name: "alpha_tool",
      description: "alpha",
      inputSchema: Object.freeze({ type: "object" }),
    });
    let observed: unknown;
    const alpha: AgentProtocolDefinition = Object.freeze({
      id: "alpha",
      toolSpecs: Object.freeze([toolSpec]),
      createSurface: () =>
        createProtocolToolSurfaceV1(
          {
            async alpha_tool(_args: Record<string, unknown>, context: ToolInvocationContextV1) {
              observed = context;
              return { ok: true };
            },
          },
          Object.freeze([toolSpec]),
          Object.freeze(["alpha_tool"]),
          Object.freeze({ alpha_tool: Object.freeze([toolSpec.inputSchema]) }),
        ),
    });
    const resolve = createProjectAgentCompositionMaterialResolver(registries([alpha]));
    const composition = bindProjectAgentComposition(
      resolve({
        admissionRuntime: "native",
        configuration: configuration(["alpha"], "brief"),
        configurationPath: "/project/karst.config.json",
        clientEnabled: true,
        servingProjection,
      }),
      host,
    );
    const context = Object.freeze({
      revision: 1 as const,
      invocationId: "ati1_b3:0123456789abcdef0123456789abcdef" as const,
      transport: "mcp" as const,
    });
    await composition.surface.call("alpha_tool", {}, context);
    expect(observed).toBe(context);
  });

  it("derives current manifest and prompt identities at the production seam", () => {
    const material = createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: productionConfiguration,
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection,
    });
    expect(material.manifest).toBe(material.composedPrompt.manifest);
    expect(material.composedPrompt.manifestDigest).toBe(digestAgentToolManifest(material.manifest));

    const snapshot = SNAPSHOT;
    const compiled = compileAgentPrompt(material.composedPrompt, {
      snapshot,
      deployment: servingProjection,
    });
    expect(compiled.digest).toBe(digestAgentPromptBytes(compiled.prompt));
    expect(compiled.sections.reduce((total, section) => total + section.byteLength, 0)).toBe(
      Buffer.byteLength(compiled.prompt, "utf8"),
    );
    expectPromptManifestCorrespondence(compiled.prompt, material.manifest);
  });

  it("reports current, valid future restart-required, and invalid drift without changing startup authority", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-composition-drift-"));
    const path = join(root, "karst.config.json");
    await writeFile(path, `${JSON.stringify(productionConfiguration)}\n`, "utf8");
    try {
      const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
      const startup = createProjectAgentCompositionMaterial({
        admissionRuntime: "native",
        configuration: project.configuration,
        configurationPath: project.configurationPath,
        clientEnabled: true,
        servingProjection,
      });
      const current = await inspectProjectConfigurationDrift({
        project,
        startup,
      });
      expect(current.status).toEqual({ state: "current", activeDigest: startup.startup.digest });

      const futureConfiguration = configuration(["patch", "files"], "default");
      await writeFile(path, `${JSON.stringify(futureConfiguration)}\n`, "utf8");
      const resolveFutureMaterial = createProjectAgentCompositionMaterialResolver({
        protocols: createProtocolRegistry([patchProtocolDefinition, protocol("files")]),
        instructionSets: createInstructionSetRegistry({
          options: [],
          sets: [PRODUCTION_INSTRUCTION_SET_REGISTRY.resolve([])],
        }),
      });
      const changed = await inspectProjectConfigurationDrift({
        project,
        startup,
        resolveMaterial: resolveFutureMaterial,
      });
      expect(changed.status).toEqual({
        state: "restart-required",
        activeDigest: startup.startup.digest,
        observedDigest: resolveFutureMaterial({
          admissionRuntime: "native",
          configuration: futureConfiguration,
          configurationPath: project.configurationPath,
          clientEnabled: true,
          servingProjection,
        }).startup.digest,
      });
      expect(
        resolveProjectAgentConfiguration(
          futureConfiguration,
          project.configurationPath,
          resolveFutureMaterial.registries,
          "native",
        ).digest,
      ).toBe(
        canonicalDigest({
          data: { database: { kind: "pglite" } },
          style: { nfCandidateDiscovery: false },
          execution: {
            defaultExecutor: { client: "interpreter", server: "interpreter" },
            interpreterProfile: "relaxed",
            previews: true,
            partialComponentPreviews: true,
          },
          delivery: {},
          admission: { confirmations: false },
          authoring: { autoRepair: false, autoReprint: false },
          agent: {
            protocols: ["files", "patch"],
            instructionSet: [],
          },
        }),
      );

      await unlink(path);
      const invalid = await inspectProjectConfigurationDrift({
        project,
        startup,
      });
      expect(invalid.status).toEqual({ state: "invalid", activeDigest: startup.startup.digest });
      expect("diagnostic" in invalid && invalid.diagnostic.code).toBe("KST_PROJECT_ROOT_MISSING");
      expect(startup.startup.configuration).toEqual({
        ...productionConfiguration,
        authoring: { autoRepair: false, autoReprint: false },
        agent: productionConfiguration.agent,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("compares an unchanged configuration without composing and composes a changed one once", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-composition-drift-work-"));
    const path = join(root, "karst.config.json");
    await writeFile(path, `${JSON.stringify(productionConfiguration)}\n`, "utf8");
    try {
      const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
      const composed: unknown[] = [];
      const counting: ProjectAgentCompositionMaterialResolver = Object.assign(
        (input: Parameters<ProjectAgentCompositionMaterialResolver>[0]) => {
          composed.push(input);
          return createProjectAgentCompositionMaterial(input);
        },
        { registries: PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER.registries },
      );
      const startup = createProjectAgentCompositionMaterial({
        admissionRuntime: "native",
        configuration: project.configuration,
        configurationPath: project.configurationPath,
        clientEnabled: true,
        servingProjection,
      });
      expect(
        await inspectProjectConfigurationDrift({
          project,
          startup,
          resolveMaterial: counting,
        }),
      ).toEqual({ status: { state: "current", activeDigest: startup.startup.digest } });
      expect(composed).toHaveLength(0);

      await writeFile(
        path,
        `${JSON.stringify(configuration(["patch", "source-edit"], "default"))}\n`,
        "utf8",
      );
      const changed = await inspectProjectConfigurationDrift({
        project,
        startup,
        resolveMaterial: counting,
      });
      expect(composed).toHaveLength(1);
      expect(changed.status).toEqual({
        state: "restart-required",
        activeDigest: startup.startup.digest,
        observedDigest: createProjectAgentCompositionMaterial({
          admissionRuntime: "native",
          configuration: configuration(["patch", "source-edit"], "default"),
          configurationPath: project.configurationPath,
          clientEnabled: true,
          servingProjection,
        }).startup.digest,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("projects live invalid drift diagnostics with full typed repair, including KST_DUPLICATE_AGENT_TOOL_NAME protocols", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-invalid-drift-"));
    const path = join(root, "karst.config.json");
    await writeFile(path, `${JSON.stringify(productionConfiguration)}\n`, "utf8");
    try {
      const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
      const startup = createProjectAgentCompositionMaterial({
        admissionRuntime: "native",
        configuration: project.configuration,
        configurationPath: project.configurationPath,
        clientEnabled: true,
        servingProjection,
      });
      const resolveColliding = createProjectAgentCompositionMaterialResolver({
        protocols: createProtocolRegistry([
          patchProtocolDefinition,
          protocol("files", "apply_patch"),
        ]),
        instructionSets: createInstructionSetRegistry({
          options: [],
          sets: [PRODUCTION_INSTRUCTION_SET_REGISTRY.resolve([])],
        }),
      });

      await writeFile(path, `${JSON.stringify(configuration(["files"], "default"))}\n`, "utf8");
      const unknownProtocol = await inspectProjectConfigurationDrift({
        project,
        startup,
      });
      expect(unknownProtocol.status).toEqual({
        state: "invalid",
        activeDigest: startup.startup.digest,
      });
      expect(unknownProtocol).toMatchObject({
        diagnostic: {
          code: "KST_UNKNOWN_AGENT_CONFIGURATION",
          fault: "user",
          repair: {
            id: "select-registered-agent-configuration",
            params: { path, registry: "protocol", identity: "files" },
          },
        },
      });

      await writeFile(path, `${JSON.stringify(configuration(["patch"], "concise"))}\n`, "utf8");
      const unknownInstruction = await inspectProjectConfigurationDrift({
        project,
        startup,
      });
      expect(unknownInstruction).toMatchObject({
        diagnostic: {
          code: "KST_UNKNOWN_AGENT_CONFIGURATION",
          repair: {
            params: { path, registry: "instruction-set", identity: "concise" },
          },
        },
      });

      await writeFile(path, "{", "utf8");
      const malformed = await inspectProjectConfigurationDrift({
        project,
        startup,
      });
      expect(malformed).toMatchObject({
        diagnostic: {
          code: "KST_CONFIGURATION_INVALID",
          fault: "user",
          repair: {
            id: "fix-karst-configuration",
            params: { path, reason: "malformed-json" },
          },
        },
      });

      await writeFile(
        path,
        `${JSON.stringify(configuration(["files", "patch"], "default"))}\n`,
        "utf8",
      );
      const colliding = await inspectProjectConfigurationDrift({
        project,
        startup,
        resolveMaterial: resolveColliding,
      });
      expect(colliding.status).toEqual({
        state: "invalid",
        activeDigest: startup.startup.digest,
      });
      expect(colliding).toMatchObject({
        diagnostic: {
          code: "KST_DUPLICATE_AGENT_TOOL_NAME",
          fault: "user",
          repair: {
            id: "select-compatible-agent-protocols",
            params: {
              path,
              reason: "duplicate-tool-name",
              toolName: "apply_patch",
              protocols: ["files", "patch"],
            },
          },
        },
      });
      if (!("diagnostic" in colliding) || colliding.diagnostic.repair === undefined) {
        throw new Error("expected KST_DUPLICATE_AGENT_TOOL_NAME inspect repair");
      }
      expect(Object.isFrozen(colliding.diagnostic.repair.params.protocols)).toBe(true);
      expect(startup.startup.configuration).toEqual({
        ...productionConfiguration,
        authoring: { autoRepair: false, autoReprint: false },
        agent: productionConfiguration.agent,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("production catalog serving composition", () => {
  const productionConfiguration = configuration(["patch"], "default");
  const host = COMPOSITION_HOST;
  const snapshot = SNAPSHOT;

  it.each(["patch", "source-edit"] as const)(
    "keeps get_guidance and catalog retrieval on the %s protocol",
    async (protocol) => {
      const catalogServing = createProjectCatalogServing();
      const material = createProjectAgentCompositionMaterial({
        admissionRuntime: "native",
        configuration: configuration([protocol], "default"),
        configurationPath: "/project/karst.config.json",
        clientEnabled: true,
        servingProjection: catalogServing.servingProjection,
        guidanceServing: catalogServing.guidanceServing,
        guidanceFor: catalogServing.forGuidance,
      });
      expect(material.manifest.tools.map((tool) => tool.name)).toContain("get_guidance");
      const surface = bindProjectAgentComposition(material, host).surface;
      await expect(
        surface.call(
          "get_guidance",
          { topic: "catalog", section: "component/dialog" },
          {} as ToolInvocationContextV1,
        ),
      ).resolves.toMatchObject({
        outcome: "served",
        value: { text: expect.stringContaining("component/dialog/full") },
      });
      await expect(
        surface.call(
          "get_guidance",
          { topic: "catalog", section: "component/dialog/full" },
          {} as ToolInvocationContextV1,
        ),
      ).resolves.toMatchObject({
        outcome: "served",
        value: { text: expect.stringContaining("DialogPublicProps") },
      });
    },
  );

  it("advertises catalog exactly once and dispatches from the same immutable composition", async () => {
    const catalogServing = createProjectCatalogServing();
    expect(
      catalogServing.servingProjection.topicNames.filter((topic) => topic === "catalog"),
    ).toEqual(["catalog"]);
    expect(
      catalogServing.guidanceServing.topicNames.filter((topic) => topic === "catalog"),
    ).toEqual(["catalog"]);
    expect(catalogServing.servingProjection.catalog).toEqual({
      knowledgeId: catalogServing.catalogSurface.knowledgeId,
      membershipId: catalogServing.catalogSurface.membershipId,
      policyId: catalogServing.servingProjection.catalog?.policyId,
    });
    expect(catalogServing.catalogSurface.componentNames.length).toBeGreaterThan(0);
    expect(catalogServing.catalogSurface.utilityNames).toContain("cn");
    expect(PROJECT_CATALOG_SERVING_POLICY).toEqual({
      prompt: { mode: "omitted" },
      retrieval: { enabled: true },
    });

    const material = createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: productionConfiguration,
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection: catalogServing.servingProjection,
      guidanceServing: catalogServing.guidanceServing,
      guidanceFor: catalogServing.forGuidance,
    });
    const guidance = material.manifest.tools.find((tool) => tool.name === "get_guidance");
    expect(guidance?.description).toContain("catalog — ");
    expect(guidance?.description.match(/\bcatalog\b/g)?.length).toBe(1);

    const bound = bindProjectAgentComposition(material, host);
    const index = await bound.surface.call(
      "get_guidance",
      { topic: "catalog" },
      {} as ToolInvocationContextV1,
    );
    expect(index).toMatchObject({
      outcome: "served",
      value: {
        text: expect.stringContaining("family/dialog"),
        version: catalogServing.servingProjection.catalog?.policyId,
      },
    });
    const dialog = await bound.surface.call(
      "get_guidance",
      { topic: "catalog", section: "component/dialog" },
      {} as ToolInvocationContextV1,
    );
    expect(dialog).toMatchObject({
      outcome: "served",
      value: {
        text: expect.stringContaining("component/dialog/full"),
        version: catalogServing.servingProjection.catalog?.policyId,
      },
    });
    const alias = await bound.surface.call(
      "get_guidance",
      { topic: "catalog", section: "Button" },
      {} as ToolInvocationContextV1,
    );
    expect(alias).toMatchObject({
      outcome: "served",
      value: {
        text: expect.stringContaining("component/button/full"),
        version: catalogServing.servingProjection.catalog?.policyId,
      },
    });
    const family = await bound.surface.call(
      "get_guidance",
      { topic: "catalog", section: "family/dialog" },
      {} as ToolInvocationContextV1,
    );
    expect(family).toMatchObject({
      outcome: "served",
      value: {
        text: expect.stringContaining("Dialog"),
        version: catalogServing.servingProjection.catalog?.policyId,
      },
    });
    const full = await bound.surface.call(
      "get_guidance",
      { topic: "catalog", section: "family/dialog/full" },
      {} as ToolInvocationContextV1,
    );
    expect(full).toMatchObject({
      outcome: "served",
      value: {
        text: expect.stringContaining("Dialog"),
        version: catalogServing.servingProjection.catalog?.policyId,
      },
    });
    const unknown = await bound.surface.call(
      "get_guidance",
      { topic: "catalog", section: "missing-section" },
      {} as ToolInvocationContextV1,
    );
    expect(unknown).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { code: "KST_GUIDANCE_TOPIC_NOT_FOUND", repair: { id: "choose-available-topic" } },
      ],
    });
    const prefix = await bound.surface.call(
      "get_guidance",
      { topic: "catalog", section: "component/dia" },
      {} as ToolInvocationContextV1,
    );
    expect(prefix).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { code: "KST_GUIDANCE_TOPIC_NOT_FOUND", repair: { id: "choose-available-topic" } },
      ],
    });
    const ambiguous = await bound.surface.call(
      "get_guidance",
      { topic: "catalog", section: "dialog" },
      {} as ToolInvocationContextV1,
    );
    expect(ambiguous).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { code: "KST_GUIDANCE_TOPIC_NOT_FOUND", repair: { id: "choose-available-topic" } },
      ],
    });
  });

  it("leaves the catalog directory to retrieval and requires reading it", () => {
    const catalogServing = createProjectCatalogServing();
    const material = createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: productionConfiguration,
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection: catalogServing.servingProjection,
      guidanceServing: catalogServing.guidanceServing,
      guidanceFor: catalogServing.forGuidance,
    });
    const compiled = compileAgentPrompt(material.composedPrompt, {
      snapshot,
      deployment: catalogServing.servingProjection,
    });
    expect(compiled.prompt).not.toContain("# karst/catalog");
    expect(compiled.prompt).not.toContain("Catalog usage:");
    // It points at the directory instead: the topic and the quoted section name.
    expect(compiled.prompt).toMatch(/\btopic catalog\b/u);
    expect(compiled.prompt).toContain('"directory"');
    expect(catalogServing.servingProjection.catalog).not.toBeNull();
  });

  it("selects a catalog identity for the project's serving projection", () => {
    const identity = createProjectCatalogServing().servingProjection.catalog;
    if (identity === null) throw new Error("expected selected catalog identity");
    expect(identity.knowledgeId).toMatch(/^b3:/u);
    expect(identity.membershipId).toMatch(/^b3:/u);
    expect(identity.policyId).toMatch(/^b3:/u);
  });

  describe("each conversation's get_guidance serves its instruction set's guidance", () => {
    const catalogServing = createProjectCatalogServing();
    const resolver = createProjectAgentCompositionMaterialResolver({
      protocols: PRODUCTION_AGENT_PROTOCOL_REGISTRY,
      instructionSets: TWO_INSTRUCTION_SETS,
    });
    const materialOn = (instructionSet: string | readonly string[]) =>
      resolver({
        admissionRuntime: "native",
        configuration: configuration(["patch"], instructionSet),
        configurationPath: "/project/karst.config.json",
        clientEnabled: true,
        servingProjection: catalogServing.servingProjection,
        guidanceServing: catalogServing.guidanceServing,
        guidanceFor: catalogServing.forGuidance,
      });
    const fixture = FIXTURE_INSTRUCTION_SET.selection;
    const { topic, replaced, replacedText, removed, inserted, insertedText } = FIXTURE_GUIDANCE;
    // A Helm conversation's policy: the standard preset with the question tools.
    const helm = conversationRowPolicy(undefined);
    const ask = (grant: { surface: ToolSurface }, args: Record<string, unknown>) =>
      grant.surface.call("get_guidance", args, INVOCATION_CONTEXT);
    /** Every request a conversation might make: each topic, each of its sections, and misses. */
    const requests = (sections: (topic: string) => readonly string[]) => [
      ...catalogServing.servingProjection.topicNames.flatMap((name) => [
        { topic: name },
        ...sections(name).map((section) => ({ topic: name, section })),
      ]),
      { topic: "catalog", section: "component/dialog" },
      { topic: topic, section: "no such section" },
      { topic: "no-such-topic" },
    ];
    const defaultSections = (name: string) =>
      catalogServing.servingProjection.topics.get(name)?.sections.map((s) => s.heading) ?? [];

    it("a Helm conversation on a fixture set in a project on default gets the set's guidance", async () => {
      const project = bindProjectAgentComposition(materialOn("default"), host);
      const onFixture = compileConversationGrant(project, {
        policy: helm,
        instructionSet: fixture,
      });
      const onDefault = compileConversationGrant(project, {
        policy: helm,
        instructionSet: [],
      });
      const served = async (grant: { surface: ToolSurface }, section?: string) =>
        (await ask(grant, section === undefined ? { topic } : { topic, section })) as {
          readonly outcome: string;
          readonly value: { readonly text: string; readonly version: string };
        };

      // A changed section is the variant's text; a removed one is a miss; an inserted one serves.
      expect((await served(onFixture, replaced)).value.text).toBe(
        `## ${replaced}\n\n${replacedText}\n`,
      );
      expect(await served(onFixture, removed)).toMatchObject({ outcome: "refused" });
      expect((await served(onDefault, removed)).outcome).toBe("served");
      expect((await served(onFixture, inserted)).value.text).toBe(
        `## ${inserted}\n\n${insertedText}\n`,
      );
      // The long topic's outline lists the variant's sections.
      const outline = (await served(onFixture)).value.text;
      expect(outline).toContain(`- ${inserted}\n`);
      expect(outline).not.toContain(`- ${removed}\n`);
      expect((await served(onDefault)).value.text).not.toContain(`- ${inserted}\n`);
      // An untouched section is the default text, under the set's own version.
      const async = await served(onFixture, "Async");
      expect(async.value.text).toBe((await served(onDefault, "Async")).value.text);
      expect(async.value.version).toBe(FIXTURE_INSTRUCTION_SET.guidance!.version);
      expect(async.value.version).not.toBe((await served(onDefault, "Async")).value.version);
      // The catalog is the project's.
      expect(await ask(onFixture, { topic: "catalog", section: "component/dialog" })).toEqual(
        await ask(onDefault, { topic: "catalog", section: "component/dialog" }),
      );
    });

    it("refuses a composed guidance serving without the way to compose another set's", () => {
      expect(() =>
        resolver({
          admissionRuntime: "native",
          configuration: configuration(["patch"], "default"),
          configurationPath: "/project/karst.config.json",
          clientEnabled: true,
          servingProjection: catalogServing.servingProjection,
          guidanceServing: catalogServing.guidanceServing,
        } as never),
      ).toThrow(/needs guidanceFor/u);
    });

    it("bash's /guidance mount serves the conversation's set too", async () => {
      const owner = sourceTargetHostFixture();
      const material = resolver({
        admissionRuntime: "native",
        configuration: configuration(["bash", "patch", "source-edit"], "default"),
        configurationPath: "/project/karst.config.json",
        clientEnabled: true,
        servingProjection: catalogServing.servingProjection,
        guidanceServing: catalogServing.guidanceServing,
        guidanceFor: catalogServing.forGuidance,
      });
      const project = bindProjectAgentComposition(material, {
        ...host,
        sourceTargetHost: owner.sourceTargetHost,
      });
      let invocation = 0;
      const bash = async (grant: { surface: ToolSurface }, script: string) =>
        (
          mcpJson(
            await grant.surface.call(
              "bash",
              { target: owner.target, script },
              {
                ...INVOCATION_CONTEXT,
                invocationId: `ati1_b3:${(++invocation).toString(16).padStart(32, "e")}`,
                attachment: { revision: 1, client: "pi", key: "helm-chat" },
              },
            ),
          ) as { rows: readonly { exitCode: number; stdout: string; stderr: string }[] }
        ).rows[0]!;
      // Each section file of the topic, by its heading line, then the replaced and inserted text.
      const script = `cat /guidance/${topic}/*.md | grep '^## '; grep -rhF "${replacedText}" /guidance/${topic}; grep -rhF "${insertedText}" /guidance/${topic}; true`;
      const onFixture = await bash(
        compileConversationGrant(project, { policy: helm, instructionSet: fixture }),
        script,
      );
      expect(onFixture.stdout, onFixture.stderr).toContain(replacedText);
      expect(onFixture.stdout).toContain(insertedText);
      const onDefault = await bash(
        compileConversationGrant(project, { policy: helm, instructionSet: [] }),
        script,
      );
      expect(onDefault.stdout, onDefault.stderr).not.toContain(replacedText);
      expect(onDefault.stdout).not.toContain(insertedText);
      // The section files are the set's: the removed one is gone, the inserted one is there.
      expect(onFixture.stdout).not.toContain(`## ${removed}\n`);
      expect(onDefault.stdout).toContain(`## ${removed}\n`);
      expect(onFixture.stdout).toContain(`## ${inserted}\n`);
    });

    it("bash's /attachments mount reads the calling conversation's files through its own port", async () => {
      const owner = sourceTargetHostFixture();
      const material = resolver({
        admissionRuntime: "native",
        configuration: configuration(["bash", "patch", "source-edit"], "default"),
        configurationPath: "/project/karst.config.json",
        clientEnabled: true,
        servingProjection: catalogServing.servingProjection,
        guidanceServing: catalogServing.guidanceServing,
        guidanceFor: catalogServing.forGuidance,
      });
      const project = bindProjectAgentComposition(material, {
        ...host,
        sourceTargetHost: owner.sourceTargetHost,
      });
      const unused = async (): Promise<never> => {
        throw new TypeError("unused");
      };
      const chat = (id: string, text: string) =>
        compileConversationGrant(
          project,
          { policy: helm },
          {
            ask: unused,
            askQuestions: unused,
            readPage: unused,
            readServerFailures: unused,
            appRequest: unused,
            attachments: async () => ({ kind: "read", files: [{ id, name: "notes.md", text }] }),
          },
        );
      let invocation = 0;
      const bash = async (grant: { surface: ToolSurface }, script: string) =>
        (
          mcpJson(
            await grant.surface.call(
              "bash",
              { target: owner.target, script },
              {
                ...INVOCATION_CONTEXT,
                invocationId: `ati1_b3:${(++invocation).toString(16).padStart(32, "a")}`,
                attachment: { revision: 1, client: "pi", key: "helm-chat" },
              },
            ),
          ) as { rows: readonly { exitCode: number; stdout: string; stderr: string }[] }
        ).rows[0]!;
      const script = "find /attachments -type f; cat /attachments/*/notes.md";
      expect(await bash(chat("8e1d44a0c2f9", "first chat\n"), script)).toMatchObject({
        exitCode: 0,
        stdout: "/attachments/8e1d44a0c2f9/notes.md\nfirst chat\n",
      });
      expect(await bash(chat("0a1b2c3d4e5f", "second chat\n"), script)).toMatchObject({
        stdout: "/attachments/0a1b2c3d4e5f/notes.md\nsecond chat\n",
      });
      // A terminal attachment has no conversation port: the mount is empty.
      expect(await bash(project, "find /attachments -type f | wc -l")).toMatchObject({
        exitCode: 0,
        stdout: "0\n",
      });
    });

    it("a default conversation gets the answers of the core surface over the project's catalog serving", async () => {
      // The surface main bound: the core definition over the default serving, called directly.
      const before = createCoreAuthoringSurfaceDefinition(
        catalogServing.servingProjection,
        catalogServing.guidanceServing,
      ).createSurface(host);
      const project = bindProjectAgentComposition(materialOn("default"), host);
      const grants = [
        project,
        compileConversationGrant(project, { policy: helm }),
        compileConversationGrant(project, { policy: helm, instructionSet: [] }),
      ];
      for (const args of requests(defaultSections)) {
        const expected = await before.call("get_guidance", args, INVOCATION_CONTEXT);
        for (const grant of grants)
          expect(await ask(grant, args), JSON.stringify(args)).toEqual(expected);
      }
    });

    it("composes a set's serving once and holds it: warm answers equal a cold composition's", async () => {
      const material = materialOn("default");
      // The default set's serving is the material's own, composed by the catalog serving.
      expect(material.guidanceServingFor(material.instructionSet).guidanceServing).toBe(
        catalogServing.guidanceServing,
      );
      const project = bindProjectAgentComposition(material, host);
      const first = compileConversationGrant(project, { policy: helm, instructionSet: fixture });
      const held = material.guidanceServingFor(TWO_INSTRUCTION_SETS.resolve(fixture));
      const warm = compileConversationGrant(project, { policy: helm, instructionSet: fixture });
      expect(material.guidanceServingFor(TWO_INSTRUCTION_SETS.resolve(fixture))).toBe(held);
      // Cold: a fresh material whose project set is the fixture set serves it from its own surface.
      const cold = bindProjectAgentComposition(materialOn(fixture), host);
      const sections = (name: string) =>
        Object.hasOwn(FIXTURE_INSTRUCTION_SET.guidance!.topics, name)
          ? FIXTURE_INSTRUCTION_SET.guidance!.topics[name]!.sections.map((s) => s.heading)
          : [];
      for (const args of [...requests(sections), { topic, section: removed }]) {
        const expected = await ask(cold, args);
        expect(await ask(first, args), JSON.stringify(args)).toEqual(expected);
        expect(await ask(warm, args), JSON.stringify(args)).toEqual(expected);
      }
      // In that project a Helm conversation on default gets the default guidance.
      const back = compileConversationGrant(cold, { policy: helm, instructionSet: [] });
      for (const args of requests(defaultSections))
        expect(await ask(back, args), JSON.stringify(args)).toEqual(await ask(project, args));
    });
  });
});

describe("working-draft and admission-confirmation settings", () => {
  const settingProjection = projectionFor(undefined);
  const draftSettingProjection = projectionFor(undefined);

  function parsed(agent: Record<string, unknown>, root: Record<string, unknown> = {}) {
    return validateKarstConfiguration({
      data: { database: { kind: "pglite" } },
      ...root,
      agent: { protocols: ["patch"], ...agent },
    });
  }

  function resolvedProduction(
    config: KarstConfiguration,
    runtime: "native" | "browser-runtime" = "native",
  ) {
    return resolveKarstConfiguration(
      config,
      {
        protocols: PRODUCTION_AGENT_PROTOCOL_REGISTRY,
        instructionSets: PRODUCTION_INSTRUCTION_SET_REGISTRY,
      },
      runtime,
    );
  }

  it("refuses a semantic protocol alone or beside patch as an unregistered identity (KST_UNKNOWN_AGENT_CONFIGURATION)", () => {
    for (const protocols of [["semantic"], ["patch", "semantic"]]) {
      expect(() =>
        createProjectAgentCompositionMaterial({
          admissionRuntime: "native",
          configuration: parsed({ protocols }),
          configurationPath: "/project/karst.config.json",
          clientEnabled: true,
          servingProjection: settingProjection,
        }),
      ).toThrow(
        expect.objectContaining({
          code: "KST_UNKNOWN_AGENT_CONFIGURATION",
          fault: "user",
          repair: {
            id: "select-registered-agent-configuration",
            params: {
              path: "/project/karst.config.json",
              registry: "protocol",
              identity: "semantic",
            },
          },
        }),
      );
    }
  });

  it("defaults admission confirmations off and carries an explicit value", () => {
    expect(parsed({}).admission).toEqual({ confirmations: false });
    expect(admissionConfirmationsForConfiguration(parsed({}))).toBe(false);
    expect(admissionConfirmationsForConfiguration(parsed({}, { admission: {} }))).toBe(false);
    expect(
      admissionConfirmationsForConfiguration(parsed({}, { admission: { confirmations: true } })),
    ).toBe(true);
    const on = resolvedProduction(parsed({}, { admission: { confirmations: true } }));
    const off = resolvedProduction(parsed({}, { admission: { confirmations: false } }));
    expect(on.admissionConfirmations).toBe(true);
    expect(off.admissionConfirmations).toBe(false);
    expect(on.configuration.admission).toEqual({ confirmations: true });
    expect(on.digest).not.toBe(off.digest);
    expect(off.digest).toBe(resolvedProduction(parsed({})).digest);
    const extended = parsed(
      {},
      {
        admission: {
          confirmations: {
            enabled: true,
            removals: true,
            blastRadius: true,
          },
        },
      },
    );
    expect(admissionConfirmationsForConfiguration(extended)).toEqual({
      enabled: true,
      removals: true,
      blastRadius: true,
    });
    const extendedResolved = resolvedProduction(extended);
    expect(extendedResolved.admissionConfirmations).toBe(true);
    expect(extendedResolved.configuration.admission).toEqual({
      confirmations: {
        enabled: true,
        removals: true,
        blastRadius: true,
      },
    });
    expect(extendedResolved.digest).not.toBe(on.digest);
    expect(
      resolvedProduction(
        parsed(
          {},
          {
            admission: {
              confirmations: { enabled: true, removals: false, blastRadius: false },
            },
          },
        ),
      ).digest,
    ).toBe(on.digest);
  });

  it("resolves admission.typeChecker per profile outside the admission configuration", () => {
    const omitted = parsed({});
    const strada = parsed({}, { admission: { typeChecker: "strada" } });
    const tsrs = parsed({}, { admission: { confirmations: true, typeChecker: "tsrs" } });
    expect(strada.admission).toEqual({ confirmations: false, typeChecker: "strada" });
    expect(tsrs.admission).toEqual({ confirmations: true, typeChecker: "tsrs" });
    // Tsrs is the default on non-browser profiles.
    expect(typeCheckerForConfiguration(omitted, "native")).toBe("tsrs");
    expect(typeCheckerForConfiguration(omitted, "browser-runtime")).toBe("strada");
    expect(typeCheckerForConfiguration(strada, "native")).toBe("strada");
    expect(typeCheckerForConfiguration(tsrs, "browser-runtime")).toBe("tsrs");
    // The checker is carried by the checker authority only.
    for (const runtime of ["native", "browser-runtime"] as const) {
      expect(admissionConfigurationForConfiguration(strada, runtime)).toEqual(
        admissionConfigurationForConfiguration(omitted, runtime),
      );
    }
    expect(admissionConfigurationForConfiguration(tsrs, "native")).toEqual(
      admissionConfigurationForConfiguration(
        parsed({}, { admission: { confirmations: true } }),
        "native",
      ),
    );
    // Startup-bound: the digest moves exactly when the effective checker moves.
    const digest = (config: KarstConfiguration, runtime: "native" | "browser-runtime") =>
      resolveKarstConfiguration(
        config,
        {
          protocols: PRODUCTION_AGENT_PROTOCOL_REGISTRY,
          instructionSets: PRODUCTION_INSTRUCTION_SET_REGISTRY,
        },
        runtime,
      ).digest;
    expect(digest(parsed({}, { admission: { typeChecker: "tsrs" } }), "native")).toBe(
      digest(omitted, "native"),
    );
    expect(digest(strada, "native")).not.toBe(digest(omitted, "native"));
    expect(digest(strada, "browser-runtime")).toBe(digest(omitted, "browser-runtime"));
    // Corsa is removed; "corsa" is refused like any unknown value.
    for (const typeChecker of ["corsa", "tsgo", "", null, true]) {
      expect(() => parsed({}, { admission: { typeChecker } })).toThrow(
        expect.objectContaining({
          code: "KST_CONFIGURATION_INVALID",
          repair: expect.objectContaining({
            id: "fix-karst-configuration",
            params: expect.objectContaining({ reason: "not-object" }),
          }),
        }),
      );
    }
  });

  it("refuses an explicit non-Strada checker on the browser-runtime profile with KST_CONFIGURATION_INVALID", () => {
    const tsrs = parsed({}, { admission: { typeChecker: "tsrs" } });
    expect(() => resolvedProduction(tsrs, "browser-runtime")).toThrow(
      expect.objectContaining({
        name: "KarstConfigurationResolutionError",
        code: "invalid-composition",
        params: { reason: "unsupported-type-checker", typeChecker: "tsrs" },
      }),
    );
    expect(() =>
      createProjectAgentCompositionMaterial({
        admissionRuntime: "browser-runtime",
        configuration: tsrs,
        configurationPath: "/project/karst.config.json",
        clientEnabled: true,
        servingProjection: settingProjection,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_CONFIGURATION_INVALID",
        fault: "user",
        repair: {
          id: "fix-karst-configuration",
          params: { path: "/project/karst.config.json", reason: "unsupported-type-checker" },
        },
      }),
    );
    // The same selection resolves on the native profile.
    expect(() => resolvedProduction(tsrs, "native")).not.toThrow();
    // Paths that skip resolution (starter producer, upgrade) refuse the same way.
    expect(() =>
      admittedTypeCheckerForConfiguration(tsrs, "browser-runtime", "/project/karst.config.json"),
    ).toThrow(
      expect.objectContaining({
        code: "KST_CONFIGURATION_INVALID",
        repair: {
          id: "fix-karst-configuration",
          params: { path: "/project/karst.config.json", reason: "unsupported-type-checker" },
        },
      }),
    );
    expect(admittedTypeCheckerForConfiguration(tsrs, "native", "/project/karst.config.json")).toBe(
      "tsrs",
    );
    expect(
      admittedTypeCheckerForConfiguration(
        parsed({}),
        "browser-runtime",
        "/project/karst.config.json",
      ),
    ).toBe("strada");
  });

  it("defaults authoring repair and reprint off, and reprint implies repair", () => {
    const omitted = parsed({});
    expect(omitted.authoring).toBeUndefined();
    expect(autoRepairForConfiguration(omitted)).toBe(false);
    expect(autoReprintForConfiguration(omitted)).toBe(false);

    const repairOnly = parsed({}, { authoring: { autoRepair: true } });
    expect(repairOnly.authoring).toEqual({ autoRepair: true });
    expect(autoRepairForConfiguration(repairOnly)).toBe(true);
    expect(autoReprintForConfiguration(repairOnly)).toBe(false);

    const reprintOnly = parsed({}, { authoring: { autoReprint: true } });
    expect(reprintOnly.authoring).toEqual({ autoReprint: true });
    expect(autoRepairForConfiguration(reprintOnly)).toBe(true);
    expect(autoReprintForConfiguration(reprintOnly)).toBe(true);

    const both = parsed({}, { authoring: { autoRepair: true, autoReprint: true } });
    expect(autoRepairForConfiguration(both)).toBe(true);
    expect(autoReprintForConfiguration(both)).toBe(true);

    const explicitOff = parsed({}, { authoring: { autoRepair: false, autoReprint: false } });
    expect(explicitOff.authoring).toEqual({});
    expect(autoRepairForConfiguration(explicitOff)).toBe(false);
    expect(autoReprintForConfiguration(explicitOff)).toBe(false);

    const off = resolvedProduction(omitted);
    const repair = resolvedProduction(repairOnly);
    const reprint = resolvedProduction(reprintOnly);
    expect(repair.digest).not.toBe(off.digest);
    expect(reprint.digest).not.toBe(off.digest);
    expect(reprint.digest).not.toBe(repair.digest);
    expect(resolvedProduction(explicitOff).digest).toBe(off.digest);
  });

  it("nativeFilesystem true selects folder sourcing; absent means history", () => {
    const omitted = parsed({});
    expect(nativeFilesystemForConfiguration(omitted)).toBe(false);

    const folder = parsed({}, { authoring: { nativeFilesystem: true } });
    expect(folder.authoring).toEqual({ nativeFilesystem: true });
    expect(nativeFilesystemForConfiguration(folder)).toBe(true);

    const history = parsed({}, { authoring: { nativeFilesystem: false } });
    expect(history.authoring).toEqual({ nativeFilesystem: false });
    expect(nativeFilesystemForConfiguration(history)).toBe(false);

    // Folder sourcing keeps the digest every existing folder project already has.
    const selectedFolder = resolvedProduction(folder);
    expect(selectedFolder.configuration.authoring).toEqual({
      autoRepair: false,
      autoReprint: false,
    });
    // A keyless configuration and an explicit false are the same effective configuration.
    const off = resolvedProduction(omitted);
    expect(off.configuration.authoring).toEqual({
      autoRepair: false,
      autoReprint: false,
      nativeFilesystem: false,
    });
    expect(resolvedProduction(history).digest).toBe(off.digest);
    expect(off.digest).not.toBe(selectedFolder.digest);
  });

  it("defaults warm-up to background, moves the digest only for first-use, and leaves admission", () => {
    const omitted = parsed({});
    const background = parsed({}, { authoring: { warmUp: "background" } });
    const firstUse = parsed({}, { authoring: { warmUp: "first-use" } });
    expect(warmUpForConfiguration(omitted)).toBe("background");
    expect(warmUpForConfiguration(background)).toBe("background");
    expect(warmUpForConfiguration(firstUse)).toBe("first-use");
    for (const runtime of ["native", "browser-runtime"] as const) {
      expect(admissionConfigurationForConfiguration(firstUse, runtime)).toEqual(
        admissionConfigurationForConfiguration(omitted, runtime),
      );
    }
    const absent = resolvedProduction(omitted);
    expect(resolvedProduction(background).digest).toBe(absent.digest);
    expect(resolvedProduction(firstUse).digest).not.toBe(absent.digest);
  });

  it("defaults a dry run's project impact off, moves the digest only when on, and leaves admission", () => {
    const omitted = parsed({});
    const off = parsed({}, { authoring: { previewImpact: false } });
    const on = parsed({}, { authoring: { previewImpact: true } });
    expect(previewImpactForConfiguration(omitted)).toBe(false);
    expect(previewImpactForConfiguration(off)).toBe(false);
    expect(previewImpactForConfiguration(on)).toBe(true);
    for (const runtime of ["native", "browser-runtime"] as const) {
      expect(admissionConfigurationForConfiguration(on, runtime)).toEqual(
        admissionConfigurationForConfiguration(omitted, runtime),
      );
    }
    const absent = resolvedProduction(omitted);
    expect(resolvedProduction(off).digest).toBe(absent.digest);
    expect(resolvedProduction(on).digest).not.toBe(absent.digest);
  });

  it.each([
    ["string", "on"],
    ["null", null],
  ])("refuses a %s authoring.previewImpact with KST_CONFIGURATION_INVALID", (_, value) => {
    expect(() => parsed({}, { authoring: { previewImpact: value } })).toThrow(
      expect.objectContaining({
        code: "KST_CONFIGURATION_INVALID",
        repair: expect.objectContaining({ id: "fix-karst-configuration" }),
      }),
    );
  });

  it.each([
    ["unknown string", "eager"],
    ["boolean", true],
    ["null", null],
  ])("refuses a %s authoring.warmUp with KST_CONFIGURATION_INVALID", (_, value) => {
    expect(() => parsed({}, { authoring: { warmUp: value } })).toThrow(
      expect.objectContaining({
        code: "KST_CONFIGURATION_INVALID",
        repair: expect.objectContaining({ id: "fix-karst-configuration" }),
      }),
    );
  });

  describe("auth", () => {
    const refusal = (reason: string) =>
      expect.objectContaining({
        code: "KST_CONFIGURATION_INVALID",
        repair: expect.objectContaining({
          id: "fix-karst-configuration",
          params: expect.objectContaining({ reason }),
        }),
      });
    const oidcEntry = {
      id: "corp-sso",
      discoveryUrl: "https://idp.example.com/.well-known/openid-configuration",
      clientId: "karst",
    };

    it("applies defaults: auth disabled, invite signup, no providers, no mail", () => {
      for (const config of [parsed({}), parsed({}, { auth: {} })]) {
        expect(authEnabledForConfiguration(config)).toBe(false);
        expect(authSignupForConfiguration(config)).toBe("invite");
        expect(authOidcForConfiguration(config)).toEqual([]);
        expect(authMailForConfiguration(config)).toBeUndefined();
        expect(authRolesForConfiguration(config)).toEqual([]);
      }
      expect(parsed({}).auth).toBeUndefined();
    });

    it("accepts each value", () => {
      const smtp = { host: "smtp.example.com", port: 587, from: "Karst <no-reply@example.com>" };
      const config = parsed(
        {},
        { auth: { enabled: true, signup: "open", oidc: [oidcEntry], mail: smtp } },
      );
      expect(authEnabledForConfiguration(config)).toBe(true);
      expect(authSignupForConfiguration(config)).toBe("open");
      expect(authOidcForConfiguration(config)).toEqual([oidcEntry]);
      expect(authMailForConfiguration(config)).toEqual(smtp);
      expect(authMailForConfiguration(parsed({}, { auth: { mail: "console" } }))).toBe("console");
      expect(authSignupForConfiguration(parsed({}, { auth: { signup: "invite" } }))).toBe("invite");
      expect(authEnabledForConfiguration(parsed({}, { auth: { enabled: false } }))).toBe(false);
      for (const port of [1, 65_535]) {
        expect(() => parsed({}, { auth: { mail: { ...smtp, port } } })).not.toThrow();
      }
      for (const discoveryUrl of ["http://localhost:8080/realm", "https://a.example/x"]) {
        expect(() =>
          parsed({}, { auth: { oidc: [{ ...oidcEntry, discoveryUrl }] } }),
        ).not.toThrow();
      }
      expect(authOidcForConfiguration(parsed({}, { auth: { oidc: [] } }))).toEqual([]);
      expect(authRolesForConfiguration(parsed({}, { auth: { roles: [] } }))).toEqual([]);
      expect(
        authRolesForConfiguration(parsed({}, { auth: { roles: ["staff", "team-lead"] } })),
      ).toEqual(["staff", "team-lead"]);
      expect(
        authRolesForConfiguration(
          parsed({}, { auth: { roles: Array.from({ length: 64 }, (_, n) => `r${n}`) } }),
        ),
      ).toHaveLength(64);
    });

    const refusedAuth: readonly (readonly [string, Record<string, unknown>, string])[] = [
      ["enabled as a string", { enabled: "true" }, "not-object"],
      ["enabled as null", { enabled: null }, "not-object"],
      ["signup outside the closed set", { signup: "closed" }, "not-object"],
      ["signup as a boolean", { signup: true }, "not-object"],
      ["auth.appRoles", { appRoles: { admin: [] } }, "unknown-key"],
      ["roles that is not a list", { roles: "staff" }, "not-object"],
      ["too many roles", { roles: Array.from({ length: 65 }, (_, n) => `r${n}`) }, "not-object"],
      ...["Staff", "1staff", "team_lead", "a b", "", 1, null, "r".repeat(65)].map(
        (role): [string, Record<string, unknown>, string] => [
          `role ${JSON.stringify(role)}`,
          { roles: [role] },
          "malformed-identity",
        ],
      ),
      ["the reserved role author", { roles: ["staff", "author"] }, "reserved-role-name"],
      ["the reserved role admin", { roles: ["admin"] }, "reserved-role-name"],
      ["a repeated role", { roles: ["staff", "staff"] }, "duplicate-role"],
      ["auth.programs", { programs: {} }, "unknown-key"],
      ["an unknown auth key", { password: "x" }, "unknown-key"],
      ["oidc that is not a list", { oidc: oidcEntry }, "not-object"],
      ["an oidc entry that is not an object", { oidc: ["corp-sso"] }, "not-object"],
      ["an oidc client secret key", { oidc: [{ ...oidcEntry, clientSecret: "s" }] }, "unknown-key"],
      [
        "an oidc entry without clientId",
        { oidc: [{ id: oidcEntry.id, discoveryUrl: oidcEntry.discoveryUrl }] },
        "missing-key",
      ],
      ["an empty oidc clientId", { oidc: [{ ...oidcEntry, clientId: "" }] }, "not-object"],
      ...["Corp", "1corp", "corp_sso", "corp sso", ""].map(
        (id): [string, Record<string, unknown>, string] => [
          `oidc id ${JSON.stringify(id)}`,
          { oidc: [{ ...oidcEntry, id }] },
          "malformed-identity",
        ],
      ),
      [
        "a repeated oidc id",
        { oidc: [oidcEntry, { ...oidcEntry, clientId: "other" }] },
        "duplicate-oidc-provider",
      ],
      ...[
        "idp.example.com/.well-known",
        "file:///etc/passwd",
        "ftp://idp.example.com",
        "https://user:pass@idp.example.com/",
        "https://user@idp.example.com/",
        "",
      ].map((discoveryUrl): [string, Record<string, unknown>, string] => [
        `oidc discoveryUrl ${JSON.stringify(discoveryUrl)}`,
        { oidc: [{ ...oidcEntry, discoveryUrl }] },
        "not-object",
      ]),
      ["a mail that is not console or an object", { mail: "smtp" }, "not-object"],
      [
        "a mail with a password key",
        { mail: { host: "h", port: 25, from: "a@b.c", password: "p" } },
        "unknown-key",
      ],
      ["a mail without from", { mail: { host: "h", port: 25 } }, "missing-key"],
      ...[0, 65_536, 25.5, "25", null].map((port): [string, Record<string, unknown>, string] => [
        `mail port ${JSON.stringify(port)}`,
        { mail: { host: "h", port, from: "a@b.c" } },
        "not-object",
      ]),
      ["an empty mail host", { mail: { host: "", port: 25, from: "a@b.c" } }, "not-object"],
      ["an empty mail from", { mail: { host: "h", port: 25, from: "" } }, "not-object"],
      [
        "whitespace in the mail host",
        { mail: { host: "smtp host", port: 25, from: "a@b.c" } },
        "not-object",
      ],
      [
        "a control character in mail from",
        { mail: { host: "h", port: 25, from: "a@b.c\nBcc: x@y.z" } },
        "not-object",
      ],
    ];
    it.each(refusedAuth)("refuses %s with KST_CONFIGURATION_INVALID", (_, auth, reason) => {
      expect(() => parsed({}, { auth })).toThrow(refusal(reason));
    });

    it("refuses a non-object auth with KST_CONFIGURATION_INVALID", () => {
      expect(() => parsed({}, { auth: true })).toThrow(refusal("not-object"));
    });

    it("reports a changed auth block as restart-required drift", async () => {
      const raw = (auth?: Record<string, unknown>) => ({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
        ...(auth === undefined ? {} : { auth }),
      });
      const material = createProjectAgentCompositionMaterial({
        admissionRuntime: "native",
        configuration: validateKarstConfiguration(raw()),
        configurationPath: "/project/karst.config.json",
        clientEnabled: true,
        servingProjection: settingProjection,
      });
      const root = await mkdtemp(join(tmpdir(), "karst-auth-drift-"));
      try {
        await writeFile(join(root, "package.json"), "{}\n");
        await writeFile(join(root, "karst.config.json"), JSON.stringify(raw()));
        const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
        const state = async (auth?: Record<string, unknown>) => {
          await writeFile(join(root, "karst.config.json"), JSON.stringify(raw(auth)));
          return (
            await inspectProjectConfigurationDrift({
              project,
              startup: material,
            })
          ).status.state;
        };
        expect(await state()).toBe("current");
        expect(await state({ enabled: false, signup: "open" })).toBe("current");
        expect(await state({ enabled: true })).toBe("restart-required");
        expect(await state({ enabled: true, signup: "open" })).toBe("restart-required");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it("accepts password sign-in on the browser-runtime profile and refuses SMTP and OIDC there", () => {
      const smtp = { host: "smtp.example.com", port: 587, from: "Karst <no-reply@example.com>" };
      const refusals = [
        {
          auth: { enabled: true, mail: smtp },
          reason: "unsupported-auth-mail",
          code: "KST_BROWSER_RUNTIME_SMTP_UNSUPPORTED",
        },
        {
          auth: { enabled: true, oidc: [oidcEntry] },
          reason: "unsupported-auth-oidc",
          code: "KST_BROWSER_RUNTIME_OIDC_UNSUPPORTED",
        },
      ] as const;
      for (const { auth, reason, code } of refusals) {
        const config = parsed({}, { auth });
        // The parser has no runtime, so it accepts.
        expect(authEnabledForConfiguration(config)).toBe(true);
        expect(() => resolvedProduction(config, "native")).not.toThrow();
        expect(() => resolvedProduction(config, "browser-runtime")).toThrow(
          expect.objectContaining({
            name: "KarstConfigurationResolutionError",
            code: "invalid-composition",
            params: { reason },
          }),
        );
        expect(() =>
          createProjectAgentCompositionMaterial({
            admissionRuntime: "browser-runtime",
            configuration: config,
            configurationPath: "/project/karst.config.json",
            clientEnabled: true,
            servingProjection: settingProjection,
          }),
        ).toThrow(
          expect.objectContaining({
            code,
            fault: "user",
            repair: {
              id: "fix-karst-configuration-file",
              params: { path: "/project/karst.config.json" },
            },
          }),
        );
      }
      for (const config of [
        parsed({}),
        parsed({}, { auth: { enabled: true } }),
        parsed({}, { auth: { enabled: true, signup: "open", mail: "console", oidc: [] } }),
        parsed({}, { auth: { enabled: false, mail: smtp, oidc: [oidcEntry] } }),
      ]) {
        expect(() => resolvedProduction(config, "browser-runtime")).not.toThrow();
      }
    });

    it("moves the digest while auth is enabled or roles are listed, and leaves admission", () => {
      const absent = parsed({});
      const off = parsed({}, { auth: { enabled: false, signup: "open" } });
      const on = parsed({}, { auth: { enabled: true } });
      const open = parsed({}, { auth: { enabled: true, signup: "open" } });
      const mail = parsed({}, { auth: { enabled: true, mail: "console" } });
      const oidc = parsed({}, { auth: { enabled: true, oidc: [oidcEntry] } });
      const digest = (config: KarstConfiguration) => resolvedProduction(config).digest;
      // Admission reads `roles` with auth enabled and disabled, so it moves the digest in both.
      const roles = parsed({}, { auth: { roles: ["staff"] } });
      const rolesOn = parsed({}, { auth: { enabled: true, roles: ["staff"] } });
      expect(digest(roles)).not.toBe(digest(parsed({})));
      expect(digest(rolesOn)).not.toBe(digest(on));
      expect(digest(rolesOn)).not.toBe(digest(roles));
      expect(digest(parsed({}, { auth: { roles: [] } }))).toBe(digest(parsed({})));
      // With auth disabled the block is inert; an explicit default equals an absent key.
      expect(digest(off)).toBe(digest(absent));
      expect(digest(parsed({}, { auth: { enabled: true, signup: "invite" } }))).toBe(digest(on));
      const digests = [absent, on, open, mail, oidc].map(digest);
      expect(new Set(digests).size).toBe(digests.length);
      for (const runtime of ["native", "browser-runtime"] as const) {
        for (const config of [off, open, mail, oidc, parsed({}, { auth: { roles: ["staff"] } })]) {
          expect(admissionConfigurationForConfiguration(config, runtime)).toEqual(
            admissionConfigurationForConfiguration(absent, runtime),
          );
        }
      }
    });
  });

  it("defaults effects analysis on, records only an explicit false, and binds it to startup", () => {
    const omitted = parsed({});
    const enabled = parsed({}, { admission: { effectsAnalysis: true } });
    const disabled = parsed({}, { admission: { effectsAnalysis: false } });
    expect(effectsAnalysisForConfiguration(omitted)).toBe(true);
    expect(effectsAnalysisForConfiguration(enabled)).toBe(true);
    expect(effectsAnalysisForConfiguration(disabled)).toBe(false);
    expect(disabled.admission).toEqual({ confirmations: false, effectsAnalysis: false });

    for (const runtime of ["native", "browser-runtime"] as const) {
      const base = admissionConfigurationForConfiguration(omitted, runtime);
      expect(base.effectsAnalysis).toBeUndefined();
      expect(admissionConfigurationForConfiguration(enabled, runtime)).toEqual(base);
      expect(admissionConfigurationForConfiguration(disabled, runtime)).toEqual({
        ...base,
        effectsAnalysis: false,
      });
    }

    // Explicit true equals an absent key; false moves the restart-required digest.
    const absent = resolvedProduction(omitted);
    expect(resolvedProduction(enabled).digest).toBe(absent.digest);
    expect(resolvedProduction(disabled).digest).not.toBe(absent.digest);
  });

  it.each([
    ["string", "false"],
    ["null", null],
    ["number", 0],
  ])("refuses a %s admission.effectsAnalysis with KST_CONFIGURATION_INVALID", (_, value) => {
    expect(() => parsed({}, { admission: { effectsAnalysis: value } })).toThrow(
      expect.objectContaining({
        code: "KST_CONFIGURATION_INVALID",
        repair: expect.objectContaining({
          id: "fix-karst-configuration",
          params: expect.objectContaining({ reason: "not-object" }),
        }),
      }),
    );
  });

  it("refuses autoRepair:false together with autoReprint:true", () => {
    expect(() => parsed({}, { authoring: { autoRepair: false, autoReprint: true } })).toThrow(
      expect.objectContaining({
        code: "KST_CONFIGURATION_INVALID",
        repair: expect.objectContaining({
          id: "fix-karst-configuration",
          params: expect.objectContaining({ reason: "conflicting-authoring-settings" }),
        }),
      }),
    );
  });

  it.each([
    ["unknown agent key", { draft: true }, {}, "unknown-key"],
    ["non-object admission", {}, { admission: true }, "not-object"],
    ["non-boolean confirmations", {}, { admission: { confirmations: "yes" } }, "not-object"],
    [
      "disabled confirmation object",
      {},
      { admission: { confirmations: { enabled: false, removals: true } } },
      "not-object",
    ],
    [
      "missing confirmation enable",
      {},
      { admission: { confirmations: { removals: true } } },
      "not-object",
    ],
    [
      "non-boolean removals",
      {},
      { admission: { confirmations: { enabled: true, removals: "yes" } } },
      "not-object",
    ],
    [
      "non-boolean blast radius",
      {},
      { admission: { confirmations: { enabled: true, blastRadius: "yes" } } },
      "not-object",
    ],
    [
      "unknown confirmation key",
      {},
      { admission: { confirmations: { enabled: true, removal: true } } },
      "unknown-key",
    ],
    ["unknown admission key", {}, { admission: { confirm: true } }, "unknown-key"],
    ["unknown root key", {}, { confirmations: true }, "unknown-key"],
    ["non-object authoring", {}, { authoring: true }, "not-object"],
    ["null authoring", {}, { authoring: null }, "not-object"],
    ["null autoRepair", {}, { authoring: { autoRepair: null } }, "not-object"],
    ["non-boolean autoRepair", {}, { authoring: { autoRepair: "yes" } }, "not-object"],
    ["non-boolean autoReprint", {}, { authoring: { autoReprint: "yes" } }, "not-object"],
    [
      "non-boolean nativeFilesystem",
      {},
      { authoring: { nativeFilesystem: "false" } },
      "not-object",
    ],
    ["null nativeFilesystem", {}, { authoring: { nativeFilesystem: null } }, "not-object"],
    ["unknown authoring key", {}, { authoring: { autoRepairs: true } }, "unknown-key"],
  ] as const)("refuses %s", (_label, agent, root, reason) => {
    expect(() => parsed(agent as Record<string, unknown>, root as Record<string, unknown>)).toThrow(
      expect.objectContaining({
        code: "KST_CONFIGURATION_INVALID",
        repair: expect.objectContaining({
          id: "fix-karst-configuration",
          params: expect.objectContaining({ reason }),
        }),
      }),
    );
  });

  it("binds admission and authoring settings at startup and reports a change as restart-required", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-settings-drift-"));
    const path = join(root, "karst.config.json");
    const write = async (value: unknown) => writeFile(path, `${JSON.stringify(value)}\n`, "utf8");
    const base = {
      data: { database: { kind: "pglite" } },
      authoring: { nativeFilesystem: true },
      agent: { protocols: ["patch"] },
    };
    try {
      await write(base);
      const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
      const startup = createProjectAgentCompositionMaterial({
        admissionRuntime: "native",
        configuration: project.configuration,
        configurationPath: project.configurationPath,
        clientEnabled: true,
        servingProjection: draftSettingProjection,
      });
      expect(startup.startup.admissionConfirmations).toBe(false);
      expect(
        await inspectProjectConfigurationDrift({
          project,
          startup,
        }),
      ).toMatchObject({ status: { state: "current" } });

      for (const changedFile of [
        { ...base, execution: { defaultExecutor: { client: "interpreter", server: "esm" } } },
        { ...base, execution: { interpreterProfile: "strict" } },
        { ...base, execution: { previews: false } },
        { ...base, execution: { partialComponentPreviews: false } },
        { ...base, delivery: { authoredSourceMaps: true } },
        { ...base, admission: { confirmations: true } },
        { ...base, admission: { confirmations: { enabled: true, removals: true } } },
        { ...base, authoring: { nativeFilesystem: true, autoRepair: true } },
        { ...base, authoring: { nativeFilesystem: true, autoReprint: true } },
        { ...base, authoring: { nativeFilesystem: false } },
      ]) {
        await write(changedFile);
        const drift = await inspectProjectConfigurationDrift({
          project,
          startup,
        });
        expect(drift.status).toEqual({
          state: "restart-required",
          activeDigest: startup.startup.digest,
          observedDigest: expect.stringMatching(/^b3:/u),
        });
        expect(drift.status.state === "restart-required" && drift.status.observedDigest).not.toBe(
          startup.startup.digest,
        );
      }

      // Writing the default explicitly is the same effective configuration.
      await write({
        ...base,
        execution: {
          defaultExecutor: { client: "interpreter", server: "interpreter" },
          interpreterProfile: "relaxed",
          previews: true,
          partialComponentPreviews: true,
        },
        agent: base.agent,
        delivery: { authoredSourceMaps: false },
        admission: { confirmations: false },
        authoring: { autoRepair: false, autoReprint: false, nativeFilesystem: true },
      });
      expect(
        await inspectProjectConfigurationDrift({
          project,
          startup,
        }),
      ).toMatchObject({
        status: { state: "current", activeDigest: startup.startup.digest },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("advertises the two draft operations once when patch and replace are both selected", () => {
    const material = createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: parsed({ protocols: ["patch", "source-edit"] }),
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection: draftSettingProjection,
    });
    const names = material.manifest.tools.map(({ name }) => name);
    expect(names.filter((name) => name === "accept_draft")).toEqual(["accept_draft"]);
    expect(names.filter((name) => name === "discard_draft")).toEqual(["discard_draft"]);
    expect(new Set(names).size).toBe(names.length);
    // The two source grammars, shared draft operations, and four history controls;
    // this is the created default since the scaffold selected both grammars.
    expect(names).toHaveLength(39);
    // Source grammars own their write tool; target composition owns drafts.
    const owner = material.protocolDefinitions.find((definition) => definition.id === "patch");
    expect(owner?.toolSpecs.map(({ name }) => name)).toEqual(["apply_patch"]);
    const other = material.protocolDefinitions.find(
      (definition) => definition.id === "source-edit",
    );
    expect(other?.toolSpecs.map(({ name }) => name)).toEqual(["source_edit"]);
    const bound = bindProjectAgentComposition(material, COMPOSITION_HOST);
    expect(bound.surface.has("accept_draft")).toBe(true);
    expect(bound.surface.has("discard_draft")).toBe(true);
  });
});

describe("the database kind in the admission configuration", () => {
  const configured = (kind: "pglite" | "postgres-managed" | "sqlite") =>
    admissionConfigurationForConfiguration(
      validateKarstConfiguration({
        data: { database: { kind } },
        agent: { protocols: ["source-edit"] },
      }),
      "native",
    );

  it("moves identity only on SQLite", () => {
    expect(configured("pglite")).toEqual(configured("postgres-managed"));
    expect(configured("pglite")).not.toHaveProperty("databaseEngine");
    expect(configured("sqlite")).toEqual({ ...configured("pglite"), databaseEngine: "sqlite" });
  });

  it("a browser host resolves sqlite", () => {
    const browser = (kind: "pglite" | "sqlite") =>
      admissionConfigurationForConfiguration(
        validateKarstConfiguration({
          data: { database: { kind } },
          agent: { protocols: ["source-edit"] },
        }),
        "browser-runtime",
      );
    expect(browser("pglite")).not.toHaveProperty("databaseEngine");
    expect(browser("sqlite")).toEqual({ ...browser("pglite"), databaseEngine: "sqlite" });
  });
});

describe("a database kind change on a browser host", () => {
  const root = "/workspace";
  const projectInstanceId = "local-app:0123456789abcdef0123456789abcdef";
  const hex = "0123456789abcdef0123456789abcdef";
  const sqliteRecord = (retained: boolean) =>
    ({
      revision: 1,
      projectRoot: ".",
      projectInstanceId,
      storeName: `.karst-sqlite-${hex}`,
      retained,
    }) as const;

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** One fake database per registry name, as the browser keeps them; both hold the key `project:<root>`. */
  function browser(): { readonly records: Map<string, Uint8Array> } {
    const registries = { sqlite: new FakeIndexedDB(), pglite: new FakeIndexedDB() };
    vi.stubGlobal("self", {
      indexedDB: {
        open: (name: string) => registries[name.includes("sqlite") ? "sqlite" : "pglite"].open(),
      },
    });
    return {
      get records() {
        return new Map([
          ...[...registries.sqlite.records].map(
            ([key, value]) => [`sqlite ${key}`, value] as const,
          ),
          ...[...registries.pglite.records].map(
            ([key, value]) => [`pglite ${key}`, value] as const,
          ),
        ]);
      },
    };
  }

  const notice = (configured: "pglite" | "sqlite") =>
    inspectDatabaseKindChange(browserDatabaseKindRetention(root), configured);

  async function retainPGlite(): Promise<void> {
    await browserPGliteRegistry(root).createNew({
      revision: 1,
      generation: 1,
      projectRoot: ".",
      projectInstanceId: projectInstanceId as never,
      storeName: `opfs-ahp://.karst-pglite-${hex}`,
      incarnation: 0,
      phase: { kind: "stopped" },
    });
  }

  it("reports KST_DATABASE_KIND_CHANGED for pglite beside a retained sqlite store, and keeps the store", async () => {
    const indexedDB = browser();
    await browserSqliteRegistry(root).createNew(sqliteRecord(true) as never);
    const before = new Map(indexedDB.records);
    expect(await notice("pglite")).toMatchObject({
      code: "KST_DATABASE_KIND_CHANGED",
      repair: {
        id: "restore-database-kind",
        params: { configured: "pglite", retained: ["sqlite"] },
      },
    });
    expect(await notice("sqlite")).toBeUndefined();
    expect(indexedDB.records).toEqual(before);
  });

  it("reports KST_DATABASE_KIND_CHANGED for sqlite beside a retained pglite store, and keeps the store", async () => {
    const indexedDB = browser();
    await retainPGlite();
    const before = new Map(indexedDB.records);
    expect(await notice("sqlite")).toMatchObject({
      code: "KST_DATABASE_KIND_CHANGED",
      repair: {
        id: "restore-database-kind",
        params: { configured: "sqlite", retained: ["pglite"] },
      },
    });
    expect(await notice("pglite")).toBeUndefined();
    expect(indexedDB.records).toEqual(before);
  });

  it("reports nothing when no store is retained, even beside a sqlite record that never served", async () => {
    browser();
    expect(await notice("pglite")).toBeUndefined();
    await browserSqliteRegistry(root).createNew(sqliteRecord(false) as never);
    expect(await notice("pglite")).toBeUndefined();
  });
});
