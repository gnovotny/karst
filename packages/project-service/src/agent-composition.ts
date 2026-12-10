import {
  createCoreAuthoringSurfaceDefinition,
  getGuidanceV1,
  APP_ACT_TOOL_SPEC,
  APP_OBSERVE_TOOL_SPEC,
  ASK_QUESTIONS_TOOL_SPEC,
  AWAIT_PROGRAM_TOOL_SPEC,
  READ_PAGE_CONTEXT_TOOL_SPEC,
  READ_SERVER_FAILURES_TOOL_SPEC,
} from "@karst/authoring-surface/agent-protocol-core";
import {
  ownAppRequestV1,
  type AppRequestResultV1,
  type AppRequestV1,
} from "@karst/authoring-surface/app-tools-contract";
import { patchProtocolDefinition } from "@karst/authoring-surface/agent-protocol-patch-definition";
import { sourceEditProtocolDefinition } from "@karst/authoring-surface/agent-protocol-source-edit-definition";
import { bashProtocolDefinition } from "@karst/authoring-surface/agent-protocol-bash-definition";
import type { AgentBashNetworkV1 } from "@karst/authoring-surface/agent-bash-runner";
import { workCount } from "@karst/crypto/work";
import {
  createInstructionSetRegistry,
  createProtocolRegistry,
  photoToolsInstructionSet,
  type AgentProtocolDefinition,
  type InstructionSetDefinition,
  type InstructionSetRegistry,
} from "@karst/authoring-surface/agent-protocol-registry";
import {
  composeAgentPrompt,
  INSTRUCTION_OPTION_GROUPS,
  INSTRUCTION_OPTIONS,
  INSTRUCTION_SETS,
  type ComposedAgentPrompt,
  type CanonicalAgentToolManifest,
} from "@karst/authoring-surface/agent-prompt-compiler";
import type { GuidanceServing } from "@karst/authoring-surface/guidance-serving";
import {
  createProtocolToolSurfaceV1,
  DEFAULT_GUIDANCE_SET,
  registeredGuidanceSet,
  serveRegisteredDiagnosticV1,
  withGuidanceSet,
  type AdvertisedToolSpecV1,
  type GuidanceSet,
  type ServingProjection,
  type ToolSurface,
} from "@karst/authoring-surface/final-authoring-surface";
import type { ProtocolHost } from "@karst/authoring-surface/final-protocol-host";
import { PHOTO_TOOL_SPECS_V1 } from "@karst/authoring-surface/photo-tools";
import {
  ATTACHMENT_SAVE_TOOL_SPEC_V1,
  createSourceTargetToolSurfaceV1,
  framedSourceTargetWriteResultV1,
  recoveredWriteConformsV1,
  sourceTargetToolSpecsV1,
  type SourceTargetProtocolV1,
  type SourceTargetResolveTargetPortV1,
  type SourceTargetScopeV1,
} from "@karst/authoring-surface/source-target-tools";
import type { ToolInvocationContextV1 } from "@karst/authoring-surface/tool-invocation-context-v1";
import type { DataCreatedResultV1 } from "@karst/authoring-surface/data-tools-contract";
import type { DatabaseCleanupResultV1 } from "@karst/authoring-surface/database-cleanup-contract";
import type { AgentBashAttachmentsV1 } from "@karst/authoring-surface/agent-bash-runner";
import {
  PROGRAM_CONVERSATION_REFUSED,
  programTargetNotGrantedV1,
} from "@karst/authoring-surface/program-conversation";
import type {
  SourceTargetRenderedV1,
  SourceTargetRequestV1,
  SourceTargetServerFailureV1,
} from "@karst/authoring-surface/source-target-contract";
import {
  TERMINAL_CONVERSATION_POLICY_V1,
  type ConversationBindingV1,
} from "./conversation-policy.js";
import { absentProgramDiagnostic } from "./program-reach.js";
import { appRequestRefusedV1, withAppServerFailuresV1 } from "./app-request-result.js";
import type { ServerFunctionFailures } from "./server-function-failures.js";
import {
  savedProjectRequestOf,
  withObserve,
  withServerFailures,
  type RenderEvidenceRequestV1,
} from "./render-evidence.js";
import {
  createProjectCatalogServing,
  type InstructionSetGuidanceServing,
  type ProjectCatalogServing,
} from "./catalog-serving.js";
import { localProjectDeployment } from "./local-deployment.js";
import type { ValidatedProjectRoot } from "./project-root.js";

import {
  isKarstConfigurationResolutionError,
  resolveKarstConfiguration,
  type ResolvedKarstConfiguration,
  type KarstConfigurationRegistries,
} from "./configuration-resolution.js";
import {
  agentNetworkAllowForConfiguration,
  agentNetworkForConfiguration,
  attachmentHooksForConfiguration,
  type KarstAdmissionRuntime,
  type KarstConfiguration,
} from "./definition.js";
import {
  authMethodUnsupportedOnBrowserRuntime,
  invalidAgentProtocolComposition,
  karstConfigurationInvalid,
  unknownAgentConfigurationIdentity,
} from "./diagnostics.js";

/**
 * The production protocol population: `bash` and the two source grammars. A composition of any of
 * them serves the source-target surface, whose tools replace each definition's own roster and
 * surface (`targetSourceDefinition`).
 */
const PRODUCTION_AGENT_PROTOCOL_DEFINITIONS = Object.freeze([
  bashProtocolDefinition,
  patchProtocolDefinition,
  sourceEditProtocolDefinition,
]);

export const PRODUCTION_AGENT_PROTOCOL_REGISTRY = createProtocolRegistry(
  PRODUCTION_AGENT_PROTOCOL_DEFINITIONS,
);

/**
 * Every instruction option of `prompts/variants/<id>/` and every valid combination of them, composed
 * with its prompt (`prompt.md`) and its guidance (`guidance/`); `[]` is the default prompt.
 */
export const PRODUCTION_INSTRUCTION_SET_REGISTRY = createInstructionSetRegistry({
  options: INSTRUCTION_OPTIONS,
  groups: INSTRUCTION_OPTION_GROUPS,
  sets: Object.entries(INSTRUCTION_SETS).map(([key, set]) => ({
    ...set,
    guidance: registeredGuidanceSet(key),
  })),
});

/** Names the photo tools in a duplicate-tool refusal. */
const PHOTO_TOOLS_OWNER = "photo-tools";

/** An instruction set's guidance; a definition without one has the default corpus. */
const guidanceOf = (set: InstructionSetDefinition): GuidanceSet =>
  set.guidance ?? DEFAULT_GUIDANCE_SET;

export interface ProjectAgentCompositionMaterial {
  readonly configurationPath: string;
  /** Client authoring capability selected by this project composition. */
  readonly clientEnabled: boolean;
  readonly admissionRuntime: KarstAdmissionRuntime;
  readonly startup: ResolvedKarstConfiguration;
  readonly protocolDefinitions: readonly AgentProtocolDefinition[];
  /** Whether a source-target protocol is selected, so the composition serves the source-target surface. */
  readonly sourceTarget: boolean;
  /** `agent.network` and `agent.networkAllow`, enforced on `bash`'s `curl`. */
  readonly agentNetwork: AgentBashNetworkV1;
  /** The project's instruction set (`agent.instructionSet`): the startup prompt's. */
  readonly instructionSet: InstructionSetDefinition;
  /** Every registered instruction set; a conversation's binding selects one of them by its options. */
  readonly instructionSets: InstructionSetRegistry;
  readonly manifest: CanonicalAgentToolManifest;
  /**
   * Composed on the first read of it or of `manifest` and held, not at project open; its
   * `manifestDigest` is computed when an agent grant first reads that.
   */
  readonly composedPrompt: ComposedAgentPrompt;
  /** Composition-owned shared tools selected by the protocol population. */
  readonly sharedToolSpecs: readonly AdvertisedToolSpecV1[];
  /** Whether the `dependency_*` tools are advertised: the service runs dependency transactions. */
  readonly dependencyChanges: boolean;
  /** `photo_search` and `photo_use`, or none without the host's photo search or under `agent.network` `"allowlist"`. */
  readonly photoToolSpecs: readonly AdvertisedToolSpecV1[];
  /** The default instruction set's guidance serving: posture, catalog and diagnostic registry. */
  readonly servingProjection: ServingProjection;
  readonly guidanceServing?: GuidanceServing;
  /**
   * What serves registered instruction set `set`'s guidance: `servingProjection` and
   * `guidanceServing` for the default corpus, else composed for that guidance on first use and held
   * for the project's life. The project's set serves the bound surface; a conversation on another
   * set's guidance serves its `get_guidance` (`compileConversationGrant`). It is the set's
   * `photoTools` guidance when a conversation of `ownerUserId` holds those tools (`holdsPhotoTools`).
   */
  readonly guidanceServingFor: (
    set: InstructionSetDefinition,
    ownerUserId?: string,
  ) => InstructionSetGuidanceServing;
  /**
   * The same composition with the resolve_target helper among its shared tools, for an
   * attachment granted while classifier helpers are enabled. Composed on first use, so a project that
   * never enables helpers does no extra work. Absent without the standard target surface.
   */
  readonly helpers?: () => ProjectAgentCompositionHelpersV1;
}

interface ProjectAgentCompositionHelpersV1 {
  readonly manifest: CanonicalAgentToolManifest;
  readonly composedPrompt: ComposedAgentPrompt;
  readonly sharedToolSpecs: readonly AdvertisedToolSpecV1[];
}

/**
 * What a program conversation's binding narrows on its surface: its source targets and its network.
 * A policy's denial reaches `bash` only through here, so only a program conversation can carry one.
 */
export interface ConversationScopeV1 extends SourceTargetScopeV1 {
  readonly privateNetworkDenied: boolean;
}

export interface ProjectAgentComposition extends ProjectAgentCompositionMaterial {
  readonly surface: ToolSurface;
  /** The program conversation's target scope the surface was bound with ({@link conversationTargetScope}). */
  readonly scope?: SourceTargetScopeV1;
}

/**
 * A session-owned tool handler (await_program, ask_questions, read_page_context,
 * read_server_failures, attachment_save); app_observe and app_act go through `ConversationGrantPortsV1.appRequest`.
 */
export type HelmToolHandler = (
  args: Record<string, unknown>,
  context: ToolInvocationContextV1,
  signal?: AbortSignal,
) => Promise<unknown>;

function duplicateTool(path: string, toolName: string, owners: readonly string[]): never {
  throw invalidAgentProtocolComposition(path, "duplicate-tool-name", toolName, owners);
}

/** The tool each source-target protocol contributes: `bash` and the two source grammars. */
const TARGET_SOURCE_TOOLS: Readonly<Record<SourceTargetProtocolV1, string>> = Object.freeze({
  bash: "bash",
  patch: "apply_patch",
  "source-edit": "source_edit",
});
const isTargetSourceProtocol = (id: string): id is SourceTargetProtocolV1 =>
  Object.hasOwn(TARGET_SOURCE_TOOLS, id);
/**
 * The selected source-target protocols; every source protocol is one of the surface's two
 * grammars, and `bash`, which declares no source mutation, is the surface's too.
 */
export function targetSourceProtocols(
  definitions: readonly AgentProtocolDefinition[],
): readonly SourceTargetProtocolV1[] | undefined {
  for (const definition of definitions) {
    if (definition.sourceMutation !== undefined && !isTargetSourceProtocol(definition.id)) {
      throw new TypeError(`source protocol "${definition.id}" is not a source-target grammar`);
    }
  }
  const source = definitions.map((definition) => definition.id).filter(isTargetSourceProtocol);
  return source.length === 0 ? undefined : source;
}
function selectTools(surface: ToolSurface, names: ReadonlySet<string>): ToolSurface {
  const selected: ToolSurface = {
    specs: Object.freeze(surface.specs.filter((spec) => names.has(spec.name))),
    has: (name: string) => names.has(name) && surface.has(name),
    call(name, args, context, signal) {
      if (!names.has(name)) throw new TypeError(`Source tool is not selected: ${name}`);
      return surface.call(name, args, context, signal);
    },
  };
  return Object.freeze(selected);
}
function targetSourceDefinition(
  definition: AgentProtocolDefinition & { readonly id: SourceTargetProtocolV1 },
  specs: readonly AdvertisedToolSpecV1[],
): AgentProtocolDefinition {
  const name = TARGET_SOURCE_TOOLS[definition.id];
  const toolSpecs = Object.freeze(specs.filter((spec) => spec.name === name));
  return Object.freeze({
    ...definition,
    toolSpecs,
    // bindProjectAgentComposition serves the tool from the composition's one target surface.
    createSurface(): never {
      throw new TypeError(`${name} is served by the composition's target surface`);
    },
  });
}

function mapResolutionFailure(path: string, error: unknown): never {
  if (!isKarstConfigurationResolutionError(error)) throw error;
  if (error.code === "unknown-identity" && !("reason" in error.params)) {
    throw unknownAgentConfigurationIdentity(path, error.params.registry, error.params.identity);
  }
  if ("reason" in error.params) {
    if (error.params.reason === "unsupported-type-checker") {
      throw karstConfigurationInvalid(
        path,
        "unsupported-type-checker",
        `admission.typeChecker ${JSON.stringify(error.params.typeChecker)} is not supported on the ` +
          'browser-runtime profile; it checks with "strada" only',
        error,
      );
    }
    if (error.params.reason === "unsupported-auth-mail") {
      throw authMethodUnsupportedOnBrowserRuntime("mail", path, error);
    }
    if (error.params.reason === "unsupported-auth-oidc") {
      throw authMethodUnsupportedOnBrowserRuntime("oidc", path, error);
    }
    duplicateTool(path, error.params.toolName, error.params.protocols);
  }
  throw error;
}

/**
 * The default instruction set's guidance serving and how to serve another set's. With a composed
 * `guidanceServing` (the catalog serving's), `guidanceFor` composes another set's from the same
 * catalog adapter (`ProjectCatalogServing.forGuidance`), so no routed set loses the catalog. Without
 * one, another set's is `servingProjection` recomposed for it.
 */
export type ProjectAgentGuidanceInput =
  | { readonly guidanceServing?: undefined; readonly guidanceFor?: undefined }
  | {
      readonly guidanceServing: GuidanceServing;
      readonly guidanceFor: (guidance: GuidanceSet) => InstructionSetGuidanceServing;
    };

export type ProjectAgentCompositionMaterialInput = ProjectAgentCompositionMaterialSettings &
  ProjectAgentGuidanceInput;

interface ProjectAgentCompositionMaterialSettings {
  readonly configuration: KarstConfiguration;
  readonly configurationPath: string;
  readonly clientEnabled: boolean;
  /** The runtime profile whose effective settings the startup configuration reports. */
  readonly admissionRuntime: KarstAdmissionRuntime;
  /** The default instruction set's projection. */
  readonly servingProjection: ServingProjection;
  /**
   * Whether the service runs dependency transactions, which the
   * `dependency_*` tools need. Default: a native project (the service passes whether it does).
   */
  readonly dependencyChanges?: boolean;
  /** Whether the host has photo search (`hostPhotoService`). Default: none. */
  readonly photoSearch?: boolean;
}

export interface ProjectAgentCompositionMaterialResolver {
  (input: ProjectAgentCompositionMaterialInput): ProjectAgentCompositionMaterial;
  /** The population it composes from; configuration drift resolves against it without composing. */
  readonly registries: KarstConfigurationRegistries;
}

/** Build a resolver for an explicit static registry population. Tests use this for future populations. */
export function createProjectAgentCompositionMaterialResolver(
  registries: KarstConfigurationRegistries,
): ProjectAgentCompositionMaterialResolver {
  return Object.freeze(
    Object.assign(
      (input: ProjectAgentCompositionMaterialInput) =>
        createProjectAgentCompositionMaterialFromRegistries(input, registries),
      { registries },
    ),
  );
}

/** Resolve a configuration against registries, refusing with the composition's own diagnostics. */
export function resolveProjectAgentConfiguration(
  configuration: KarstConfiguration,
  configurationPath: string,
  registries: KarstConfigurationRegistries,
  admissionRuntime: KarstAdmissionRuntime,
): ResolvedKarstConfiguration {
  try {
    return resolveKarstConfiguration(configuration, registries, admissionRuntime);
  } catch (error) {
    return mapResolutionFailure(configurationPath, error);
  }
}

function createProjectAgentCompositionMaterialFromRegistries(
  input: ProjectAgentCompositionMaterialInput,
  registries: KarstConfigurationRegistries,
): ProjectAgentCompositionMaterial {
  const startup = resolveProjectAgentConfiguration(
    input.configuration,
    input.configurationPath,
    registries,
    input.admissionRuntime,
  );

  const targetProtocols = targetSourceProtocols(startup.protocols.definitions);
  // set_program_attachment is offered exactly when the project compiles attachment hooks, whatever the source protocol.
  const attachmentHooks = attachmentHooksForConfiguration(input.configuration);
  const targetSpecs =
    targetProtocols === undefined
      ? undefined
      : sourceTargetToolSpecsV1({ protocols: targetProtocols, attachmentHooks });
  const protocolDefinitions =
    targetSpecs === undefined
      ? startup.protocols.definitions
      : Object.freeze(
          startup.protocols.definitions.map((definition) =>
            isTargetSourceProtocol(definition.id)
              ? targetSourceDefinition(
                  definition as AgentProtocolDefinition & { readonly id: SourceTargetProtocolV1 },
                  targetSpecs,
                )
              : definition,
          ),
        );
  const sharedToolSpecs: readonly AdvertisedToolSpecV1[] =
    targetSpecs === undefined
      ? Object.freeze([])
      : Object.freeze(
          targetSpecs.filter(
            (spec) =>
              !targetProtocols!.some((protocol) => TARGET_SOURCE_TOOLS[protocol] === spec.name),
          ),
        );
  // attach_program places only what set_program_attachment declares: advertised together.
  const dependencyChanges = input.dependencyChanges ?? input.admissionRuntime === "native";
  const core = createCoreAuthoringSurfaceDefinition(
    input.servingProjection,
    input.guidanceServing,
    {
      attachedPrograms: sharedToolSpecs.some((spec) => spec.name === "set_program_attachment"),
      dependencyChanges,
    },
  );
  const networkMode = agentNetworkForConfiguration(input.configuration);
  const photoToolSpecs =
    input.photoSearch === true && networkMode === "full" ? PHOTO_TOOL_SPECS_V1 : Object.freeze([]);
  const owners = new Map<string, string>();
  for (const spec of core.toolSpecs) owners.set(spec.name, core.id);
  for (const spec of photoToolSpecs) owners.set(spec.name, PHOTO_TOOLS_OWNER);
  // Karst defines both the core and the shared tools; a collision between them is its own defect.
  for (const spec of sharedToolSpecs) {
    if (owners.has(spec.name))
      throw new TypeError(`shared tool "${spec.name}" collides with a core authoring tool`);
    owners.set(spec.name, "shared-source");
  }
  for (const definition of protocolDefinitions) {
    for (const spec of definition.toolSpecs) {
      const owner = owners.get(spec.name);
      if (owner !== undefined)
        duplicateTool(input.configurationPath, spec.name, [owner, definition.id]);
      owners.set(spec.name, definition.id);
    }
  }

  const composePrompt = (shared: readonly AdvertisedToolSpecV1[]) =>
    composeAgentPrompt({
      coreToolSpecs: Object.freeze([...core.toolSpecs, ...photoToolSpecs, ...shared]),
      protocols: protocolDefinitions,
      instructionSet:
        photoToolSpecs.length === 0
          ? startup.instructionSet
          : photoToolsInstructionSet(startup.instructionSet),
      clientAuthoring: input.clientEnabled,
    });
  let helperMaterial: ProjectAgentCompositionHelpersV1 | undefined;
  const helpers =
    targetProtocols === undefined
      ? undefined
      : (): ProjectAgentCompositionHelpersV1 => {
          if (helperMaterial !== undefined) return helperMaterial;
          const helperShared = Object.freeze(
            sourceTargetToolSpecsV1({
              protocols: targetProtocols,
              resolveTarget: true,
              attachmentHooks,
            }).filter(
              (spec) =>
                !targetProtocols.some((protocol) => TARGET_SOURCE_TOOLS[protocol] === spec.name),
            ),
          );
          const helperPrompt = composePrompt(helperShared);
          helperMaterial = Object.freeze({
            manifest: helperPrompt.manifest,
            composedPrompt: helperPrompt,
            sharedToolSpecs: helperShared,
          });
          return helperMaterial;
        };
  // The duplicate-tool refusal above is the start's; the prompt is composed on first read (the warm
  // item, else the first attachment bind) and held.
  let startupPrompt: ComposedAgentPrompt | undefined;
  const composeStartupPrompt = (): ComposedAgentPrompt => {
    if (startupPrompt === undefined) {
      workCount("project-service.agent-composition.prompt-composed");
      startupPrompt = composePrompt(sharedToolSpecs);
    }
    return startupPrompt;
  };

  // Each instruction set's guidance serving, composed on first use and held: the number of
  // registered guidance sets, twice that with the photo tools, bounds it. The default's is the input's.
  const servings = new Map<GuidanceSet, InstructionSetGuidanceServing>([
    [
      DEFAULT_GUIDANCE_SET,
      Object.freeze({
        servingProjection: input.servingProjection,
        ...(input.guidanceServing === undefined ? {} : { guidanceServing: input.guidanceServing }),
      }),
    ],
  ]);
  if (input.guidanceServing !== undefined && typeof input.guidanceFor !== "function")
    throw new TypeError(
      "a composed guidanceServing needs guidanceFor to serve another set's guidance",
    );
  const composeGuidance =
    input.guidanceFor ??
    ((guidance: GuidanceSet): InstructionSetGuidanceServing =>
      Object.freeze({ servingProjection: withGuidanceSet(input.servingProjection, guidance) }));
  const guidanceServingFor = (
    set: InstructionSetDefinition,
    ownerUserId?: string,
  ): InstructionSetGuidanceServing => {
    const plain = guidanceOf(set);
    const guidance = holdsPhotoTools({ photoToolSpecs }, ownerUserId)
      ? (plain.photoTools ?? plain)
      : plain;
    let serving = servings.get(guidance);
    if (serving === undefined) {
      workCount("project-service.agent-composition.guidance-composed");
      serving = composeGuidance(guidance);
      servings.set(guidance, serving);
    }
    return serving;
  };

  const agentNetwork: AgentBashNetworkV1 =
    networkMode === "full"
      ? Object.freeze({ mode: "full" })
      : Object.freeze({
          mode: "allowlist",
          prefixes: Object.freeze([...agentNetworkAllowForConfiguration(input.configuration)]),
        });
  return Object.freeze({
    configurationPath: input.configurationPath,
    clientEnabled: input.clientEnabled,
    admissionRuntime: input.admissionRuntime,
    startup,
    protocolDefinitions,
    sourceTarget: targetProtocols !== undefined,
    agentNetwork,
    instructionSet: startup.instructionSet,
    instructionSets: registries.instructionSets,
    get manifest() {
      return composeStartupPrompt().manifest;
    },
    get composedPrompt() {
      return composeStartupPrompt();
    },
    sharedToolSpecs,
    dependencyChanges,
    photoToolSpecs,
    servingProjection: input.servingProjection,
    ...(input.guidanceServing === undefined ? {} : { guidanceServing: input.guidanceServing }),
    guidanceServingFor,
    ...(helpers === undefined ? {} : { helpers }),
  });
}

/** The static production population: the default for startup composition and drift. */
export const PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER =
  createProjectAgentCompositionMaterialResolver({
    protocols: PRODUCTION_AGENT_PROTOCOL_REGISTRY,
    instructionSets: PRODUCTION_INSTRUCTION_SET_REGISTRY,
  });

/** Resolve the static production registries and retain snapshot-independent startup material. */
export function createProjectAgentCompositionMaterial(
  input: ProjectAgentCompositionMaterialInput,
): ProjectAgentCompositionMaterial {
  return PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER(input);
}

/** A start's composition material and the catalog serving it is built from. */
export function startupCompositionMaterial(
  project: ValidatedProjectRoot,
  options: {
    readonly browserRuntime: boolean;
    /** The `dependency_*` tools run: the service has a dependency transaction. */
    readonly dependencyChanges: boolean;
    /** The host has photo search. */
    readonly photoSearch: boolean;
    readonly resolver?: ProjectAgentCompositionMaterialResolver;
  },
): { readonly material: ProjectAgentCompositionMaterial; readonly catalog: ProjectCatalogServing } {
  const catalog = createProjectCatalogServing({
    deployment: localProjectDeployment(project.configuration),
  });
  const material = (options.resolver ?? createProjectAgentCompositionMaterial)({
    configuration: project.configuration,
    configurationPath: project.configurationPath,
    clientEnabled: true,
    admissionRuntime: options.browserRuntime ? "browser-runtime" : "native",
    servingProjection: catalog.servingProjection,
    guidanceServing: catalog.guidanceServing,
    guidanceFor: catalog.forGuidance,
    dependencyChanges: options.dependencyChanges,
    photoSearch: options.photoSearch,
  });
  return { material, catalog };
}

function assertSurfaceClosure(
  owner: string,
  surface: ToolSurface,
  expectedNames: readonly string[],
): void {
  const advertised = surface.specs.map((spec) => spec.name).sort();
  const expected = [...expectedNames].sort();
  if (
    advertised.length !== expected.length ||
    advertised.some((name, index) => name !== expected[index]) ||
    expected.some((name) => !surface.has(name))
  ) {
    throw new TypeError(`agent surface ${owner} does not match its registered tool population`);
  }
}

/**
 * Bind one host to retained startup material and compose one canonical surface. With
 * `resolveTarget` and helper material, the surface and manifest include resolve_target. `scope`
 * (a program conversation's, {@link conversationTargetScope}) sets every target-bearing tool's
 * default target and admission, and adds its private-network denial to `bash`'s `agent.network`.
 */
export function bindProjectAgentComposition(
  retained: ProjectAgentCompositionMaterial,
  host: ProtocolHost,
  options: {
    readonly resolveTarget?: SourceTargetResolveTargetPortV1;
    readonly scope?: ConversationScopeV1;
  } = {},
): ProjectAgentComposition {
  const resolveTarget = retained.helpers === undefined ? undefined : options.resolveTarget;
  const material: ProjectAgentCompositionMaterial =
    resolveTarget === undefined ? retained : withMembers(retained, retained.helpers!());
  // The surface serves the project's instruction set's guidance.
  const guidance = material.guidanceServingFor(material.instructionSet);
  const core = createCoreAuthoringSurfaceDefinition(
    guidance.servingProjection,
    guidance.guidanceServing,
    {
      attachedPrograms: material.sharedToolSpecs.some(
        (spec) => spec.name === "set_program_attachment",
      ),
      dependencyChanges: material.dependencyChanges,
    },
  );
  const sharedToolNames = material.sharedToolSpecs.map((spec) => spec.name);
  const targetProtocols = targetSourceProtocols(material.protocolDefinitions);
  if (options.scope !== undefined && targetProtocols === undefined)
    throw new TypeError("A target scope requires the standard source target surface");
  const targetSurface =
    targetProtocols === undefined
      ? undefined
      : (() => {
          if (host.sourceTargetHost === undefined)
            throw new TypeError("Standard source target host is unavailable");
          return createSourceTargetToolSurfaceV1({
            host: host.sourceTargetHost,
            protocols: targetProtocols,
            ...(guidance.guidanceServing === undefined
              ? {}
              : { guidance: guidance.guidanceServing }),
            bashNetwork: {
              network:
                options.scope?.privateNetworkDenied === true
                  ? Object.freeze({ ...material.agentNetwork, denyPrivateRanges: true })
                  : material.agentNetwork,
              ...(host.agentFetch === undefined ? {} : { fetch: host.agentFetch }),
            },
            attachmentHooks: sharedToolNames.includes("set_program_attachment"),
            ...(resolveTarget === undefined ? {} : { resolveTarget }),
            ...(options.scope === undefined ? {} : { scope: options.scope }),
          });
        })();
  const photoToolNames = material.photoToolSpecs.map((spec) => spec.name);
  if (photoToolNames.length > 0 && host.photoTools === undefined)
    throw new TypeError("The photo tools' host is unavailable");
  const parts = [
    { owner: core.id, definition: core, surface: core.createSurface(host) },
    ...(photoToolNames.length === 0
      ? []
      : [
          {
            owner: PHOTO_TOOLS_OWNER,
            definition: { toolSpecs: material.photoToolSpecs },
            surface: createProtocolToolSurfaceV1(
              host.photoTools!,
              material.photoToolSpecs,
              photoToolNames,
              Object.fromEntries(
                material.photoToolSpecs.map((spec) => [spec.name, [spec.inputSchema]]),
              ),
              { forwardCallSignal: true },
            ),
          },
        ]),
    ...(material.sharedToolSpecs.length === 0
      ? []
      : [
          {
            owner: "shared-source",
            definition: { toolSpecs: material.sharedToolSpecs },
            // Shared tools exist only beside a source protocol, so the target surface is bound.
            surface: selectTools(targetSurface!, new Set(sharedToolNames)),
          },
        ]),
    // A target source mutation shares the one target surface, and with it the scope.
    ...material.protocolDefinitions.map((definition) => ({
      owner: definition.id,
      definition,
      surface:
        targetSurface !== undefined && isTargetSourceProtocol(definition.id)
          ? selectTools(targetSurface, new Set(definition.toolSpecs.map((spec) => spec.name)))
          : definition.createSurface(host),
    })),
  ];
  const dispatch = new Map<string, ToolSurface>();
  for (const part of parts) {
    assertSurfaceClosure(
      part.owner,
      part.surface,
      part.definition.toolSpecs.map((spec) => spec.name),
    );
    for (const spec of part.definition.toolSpecs) {
      // Composing the material already refused a configured collision.
      if (dispatch.has(spec.name))
        throw new TypeError(`composed agent surface binds tool "${spec.name}" twice`);
      dispatch.set(spec.name, part.surface);
    }
  }
  const manifestNames = material.manifest.tools.map((spec) => spec.name);
  if (manifestNames.length !== dispatch.size || manifestNames.some((name) => !dispatch.has(name))) {
    throw new TypeError("composed agent surface does not correspond to its retained manifest");
  }

  const surface: ToolSurface = Object.freeze({
    specs: material.manifest.tools,
    has: (name: string) => dispatch.has(name),
    call(
      name: string,
      args: Record<string, unknown>,
      context: ToolInvocationContextV1,
      signal?: AbortSignal,
    ): Promise<unknown> {
      const selected = dispatch.get(name);
      if (selected === undefined)
        throw new TypeError(`composed agent surface does not serve ${JSON.stringify(name)}`);
      return selected.call(name, args, context, signal);
    },
  });
  return withMembers(material, {
    surface,
    ...(options.scope === undefined ? {} : { scope: options.scope }),
  });
}

/** A frozen copy of `base` with `extra` over it. Copies getters as getters, so the prompt stays lazy. */
function withMembers<B extends object, E extends object>(base: B, extra: E): Readonly<B & E> {
  return Object.freeze(
    Object.defineProperties(
      {},
      { ...Object.getOwnPropertyDescriptors(base), ...Object.getOwnPropertyDescriptors(extra) },
    ),
  ) as Readonly<B & E>;
}

/**
 * The targets a program conversation may use: its own
 * program, programs whose creating conversation is this one, new unnamed ephemeral programs (forms;
 * a named create would fill a development target), and the project when `projectSource`. Anything
 * else throws KST_TARGET_OUTSIDE_PROGRAM_GRANT `target-not-granted`. A create basis on an unnamed target arrives here named
 * by its root slug (`namedDurableCreate`) and refuses, so a program chat never makes a durable
 * program: that path has no mint and no owner marker.
 */
export function programTargetAdmission(input: {
  readonly programId: string;
  readonly projectSource: boolean;
  /** The attachment key of the conversation that created `programId`, if any. */
  readonly creatingConversation: (programId: string) => Promise<string | undefined>;
  /** With auth enabled: whether the chat's caller writes this program (`writesProgram`). */
  readonly writes?: (programId: string) => boolean;
}) {
  return async (
    target: SourceTargetRequestV1,
    context: ToolInvocationContextV1,
    tool: string,
  ): Promise<void> => {
    const refuse = (): never => {
      throw programTargetNotGrantedV1(input.programId, tool, target);
    };
    if (target.kind === "project") return input.projectSource ? undefined : refuse();
    if (target.programId === undefined) return target.name === undefined ? undefined : refuse();
    if (target.programId === input.programId) return undefined;
    const key = context.attachment?.key;
    if (
      key === undefined ||
      input.writes?.(target.programId) === false ||
      (await input.creatingConversation(target.programId)) !== key
    )
      refuse();
  };
}

/**
 * A program conversation's target scope: source tools default to its bound program
 * and admit only the targets {@link programTargetAdmission} grants. Undefined for every other
 * binding, which admits any target with the project as default.
 */
export function conversationTargetScope(
  binding: ConversationGrantBindingV1,
  creatingConversation: (programId: string) => Promise<string | undefined>,
  writes?: (programId: string) => boolean,
): ConversationScopeV1 | undefined {
  if (binding.boundProgram === undefined) return undefined;
  return Object.freeze({
    defaultTarget: Object.freeze({
      kind: "program" as const,
      programId: binding.boundProgram,
    }),
    projectTarget: binding.policy.projectTarget,
    privateNetworkDenied: binding.policy.privateNetworkDenied,
    admit: programTargetAdmission({
      programId: binding.boundProgram,
      projectSource: binding.policy.projectTarget,
      creatingConversation,
      ...(writes === undefined ? {} : { writes }),
    }),
  });
}

/**
 * With auth enabled, the scope of every chat with no bound program: any target, as with auth disabled, but a
 * user's program answers as an absent one. Its client code would run under the author's session
 * (`docs/specs/accounts.md`, Program reach).
 */
export function projectChatTargetScope(
  ownerOf: (programId: string) => string | null,
): ConversationScopeV1 {
  return Object.freeze({
    defaultTarget: Object.freeze({ kind: "project" as const }),
    projectTarget: true,
    privateNetworkDenied: false,
    async admit(target: SourceTargetRequestV1): Promise<void> {
      if (target.kind !== "program" || target.programId === undefined) return;
      if (ownerOf(target.programId) === null) return;
      const absent = absentProgramDiagnostic(target.programId);
      throw Object.assign(new Error(absent.message), absent);
    },
  });
}

/**
 * What a grant reads from a conversation's binding. The conversation id selects nothing in it, and
 * the owner is row data that scopes only the application API. No `instructionSet` (a terminal
 * attachment) is the project's.
 */
export type ConversationGrantBindingV1 = Pick<
  ConversationBindingV1,
  "boundProgram" | "ownerUserId" | "policy"
> &
  Partial<Pick<ConversationBindingV1, "instructionSet" | "owner">> & {
    /**
     * `false`: the conversation's client has no `update_plan` (a non-Pi terminal client), so the
     * prompt omits its guidance. Absent: the role's grant.
     */
    readonly planTool?: false;
  };

const TERMINAL_BINDINGS = {
  pi: Object.freeze({ policy: TERMINAL_CONVERSATION_POLICY_V1 }),
  claude: Object.freeze({ policy: TERMINAL_CONVERSATION_POLICY_V1, planTool: false as const }),
} satisfies Record<string, ConversationGrantBindingV1>;

/**
 * A `karst agent` attachment's binding for the client it declared: a Claude client declares no
 * `update_plan`, so its prompt leaves that guidance out; no declaration is Pi.
 */
export function terminalAttachmentBinding(
  harness: "claude" | undefined,
): ConversationGrantBindingV1 {
  return TERMINAL_BINDINGS[harness ?? "pi"];
}

/** The session-owned tools an attachment's surface binds. */
export interface ConversationGrantPortsV1 {
  readonly ask: HelmToolHandler;
  readonly askQuestions: HelmToolHandler;
  readonly readPage: HelmToolHandler;
  readonly readServerFailures: HelmToolHandler;
  /**
   * `bash`'s `/attachments`: the text files of the conversation whose child holds this grant's
   * attachment (`ServingPortsV1.attachmentFiles`). Absent, the mount is empty.
   */
  readonly attachments?: AgentBashAttachmentsV1;
  /**
   * `attachment_save` over the conversation whose child holds this grant's attachment
   * (`attachmentSaveToolV1`); a grant that serves it without this port throws on the call.
   */
  readonly saveAttachment?: HelmToolHandler;
  /**
   * One `app_observe` or `app_act` request of the tab that sent the conversation's turn
   * (`ServingPortsV1.appRequest`): the finished result, a coded refusal included.
   */
  readonly appRequest: (request: AppRequestV1, signal?: AbortSignal) => Promise<AppRequestResultV1>;
  /**
   * A `data_update` or `data_remove` call: `call` runs after the conversation's earlier data change
   * calls, and its result is held open until the person answers its hold (`conversationRowHold`);
   * absent, the call runs and its result returns as it is.
   */
  readonly holdRows?: (
    call: () => Promise<unknown>,
    context: ToolInvocationContextV1,
    signal?: AbortSignal,
  ) => Promise<unknown>;
  /**
   * The chat's record of the rows its `data_create` calls created, by collection, kept by the service
   * process for the conversation across its attachments: each `created` result adds its ids, and
   * each `data_update` and `data_remove` call carries it (`ToolInvocationContextV1.createdRows`), so a
   * change to those rows alone writes at once. Absent, no row is the chat's own.
   */
  readonly createdRows?: Map<string, Set<string>>;
  /**
   * A saved project write's render evidence, from the pages subscribed to this conversation;
   * undefined when no conversation child holds the attachment. Absent, no result carries it.
   */
  readonly renderEvidence?: (
    request: RenderEvidenceRequestV1,
    signal?: AbortSignal,
  ) => Promise<SourceTargetRenderedV1 | undefined>;
  /**
   * The routes a `rendered.observe` names for the saved record `acceptedRecordId`'s `notShown`
   * `paths` (`observeRoutesV1`): a lookup in what authoring already holds at that record, which
   * derives nothing. Absent, `observe.routes` stays empty.
   */
  readonly observeRoutes?: (
    acceptedRecordId: string,
    paths: readonly string[],
  ) => readonly string[];
  /** The server failure ring: `mark` at a write call's start, `since` the rows recorded after it. */
  readonly serverFailures?: Pick<ServerFunctionFailures, "mark" | "since">;
}

/** The write tools whose saved project result carries `rendered` (Render evidence, `helm.md`). */
const RENDERED_TOOLS: ReadonlySet<string> = new Set([
  "apply_patch",
  "source_edit",
  "application_write",
  "accept_draft",
  "bash",
  "recover_write",
]);

/**
 * `result` with `rendered` on its saved project mutation, with the server failures `failed` reads
 * when given and the routes `routes` names for an answer serving marked `observe`, framed again
 * through its tool's fit. Any other result, one no conversation child answers for, and one the fit
 * cannot frame again (the save stands), or a recovery it would leave nonconforming, return as they are.
 */
async function withRenderEvidence(
  tool: string,
  result: unknown,
  ask: NonNullable<ConversationGrantPortsV1["renderEvidence"]>,
  failed: (() => readonly SourceTargetServerFailureV1[]) | undefined,
  routes: ConversationGrantPortsV1["observeRoutes"],
  signal?: AbortSignal,
): Promise<unknown> {
  const saved = savedProjectRequestOf(result);
  if (saved === undefined) return result;
  let rendered: SourceTargetRenderedV1 | undefined;
  try {
    rendered = await ask(saved.request, signal);
  } catch {
    // A failed port answers as a wait that saw no report.
    rendered = { outcome: "not-observed", reason: "timeout" };
  }
  if (rendered === undefined) return result;
  if (failed !== undefined) rendered = withServerFailures(rendered, failed());
  if (rendered.observe !== undefined && routes !== undefined && rendered.notShown !== undefined) {
    let named: readonly string[] = [];
    try {
      named = routes(saved.request.acceptedRecordId, rendered.notShown);
    } catch {
      // A failed lookup names no route: the hint stands without them.
    }
    if (named.length > 0) rendered = withObserve(rendered, named);
  }
  try {
    const framed = framedSourceTargetWriteResultV1(saved.withRendered(rendered));
    // A recovery the evidence would make nonconforming would fail as the write did: it stays as served.
    if (tool === "recover_write" && !(await recoveredWriteConformsV1(framed.structuredContent)))
      return result;
    return framed;
  } catch {
    return result;
  }
}

/** A grant compiled only for its manifest and prompt binds no session tool. */
const UNBOUND_GRANT_PORTS: ConversationGrantPortsV1 = Object.freeze({
  ask: async () => {
    throw new TypeError("Unbound conversation question grant");
  },
  askQuestions: async () => {
    throw new TypeError("Unbound conversation question grant");
  },
  readPage: async () => {
    throw new TypeError("Unbound conversation page-context grant");
  },
  readServerFailures: async () => {
    throw new TypeError("Unbound conversation server-failures grant");
  },
  appRequest: async () => {
    throw new TypeError("Unbound conversation app-request grant");
  },
});

/**
 * An `app_observe` or `app_act` call: its arguments' exact request, sent to the sender's tab
 * through `ask`. Malformed arguments refuse KST_APP_OBSERVATION_UNAVAILABLE `arguments` and are not sent. With `ring` (a
 * chat that holds read_server_failures: the project target), the result's log lists the server
 * failures recorded during the request. `rowsWritten`: the request carries it. A replayed act
 * carries its context's recorded step results as `recordedSteps`.
 */
async function appToolCall(
  name: string,
  args: Record<string, unknown>,
  context: ToolInvocationContextV1,
  ask: ConversationGrantPortsV1["appRequest"],
  ring: ConversationGrantPortsV1["serverFailures"],
  rowsWritten: boolean,
  signal?: AbortSignal,
): Promise<AppRequestResultV1> {
  const kind = name === APP_ACT_TOOL_SPEC.name ? "act" : "observe";
  let request: AppRequestV1;
  try {
    request = ownAppRequestV1(kind, args);
    if (rowsWritten) request = Object.freeze({ ...request, rowsWritten: true });
    const recordedSteps = context.replayStepOutcomes;
    if (request.kind === "act" && recordedSteps !== undefined)
      request = Object.freeze({ ...request, recordedSteps });
  } catch (error) {
    return appRequestRefusedV1(
      kind,
      "arguments",
      error instanceof Error ? error.message : String(error),
    );
  }
  const mark = ring?.mark();
  const result = await ask(request, signal);
  return ring === undefined || mark === undefined
    ? result
    : withAppServerFailuresV1(result, ring.since(mark));
}

/** Add a `data_create` call's new row ids to the chat's record; any other outcome names no row. */
function recordCreatedRows(record: Map<string, Set<string>>, result: unknown): void {
  const created = result as Partial<DataCreatedResultV1> | null;
  if (
    created?.outcome !== "created" ||
    typeof created.collection !== "string" ||
    !Array.isArray(created.ids)
  )
    return;
  let rows = record.get(created.collection);
  if (rows === undefined) record.set(created.collection, (rows = new Set()));
  for (const id of created.ids) rows.add(id);
}

/** Drop the rows a completed `data_remove` deleted from the chat's record. */
function forgetRemovedRows(record: Map<string, Set<string>>, result: unknown): void {
  const removed = result as Partial<DatabaseCleanupResultV1> | null;
  const plan = removed?.preview?.plan;
  if (removed?.outcome !== "completed" || plan?.scope !== "row-remove") return;
  const rows = record.get(plan.collection);
  for (const row of plan.rows) rows?.delete(row.id);
}

/** The data tools that write rows; a refused call marks the rows written too. */
const DATA_WRITE_TOOLS: ReadonlySet<string> = new Set([
  "data_create",
  "data_update",
  "data_remove",
]);

/** Refuse a binding whose program and policy disagree, or a policy that excludes a protocol tool. */
function conversationGrantBinding(
  base: ProjectAgentCompositionMaterial,
  binding: ConversationGrantBindingV1,
): ReadonlySet<string> {
  if ((binding.policy.preset === "program") !== (binding.boundProgram !== undefined)) {
    throw new TypeError(
      "A conversation has a bound program exactly when it carries the program policy",
    );
  }
  const protocolNames = new Set(
    base.protocolDefinitions.flatMap((row) => row.toolSpecs.map((spec) => spec.name)),
  );
  if ([...binding.policy.excludedTools].some((name) => protocolNames.has(name)))
    throw new TypeError("A policy cannot exclude a protocol tool");
  return protocolNames;
}

/**
 * Whether a binding's grant holds attachment_save: a Helm chat with no row owner (`owner`
 * `helm`) with a question host and the project target, the chats that take attachments. Never an
 * application or program chat, whose policy may hold the same questions, nor a terminal
 * attachment, whose binding names no owner.
 */
function attachmentSaveGranted(binding: ConversationGrantBindingV1): boolean {
  return (
    binding.owner === "helm" &&
    binding.boundProgram === undefined &&
    binding.policy.questions &&
    binding.policy.projectTarget
  );
}

/**
 * Whether a conversation holds the photo tools: they are for authors, so a user's program chat
 * (`ownerUserId`) never does. Its roster, prompt and guidance all follow this.
 */
function holdsPhotoTools(
  base: Pick<ProjectAgentCompositionMaterial, "photoToolSpecs">,
  ownerUserId: string | undefined,
): boolean {
  return base.photoToolSpecs.length > 0 && ownerUserId === undefined;
}

/**
 * The instruction set `binding` selects: its options' composed set, or the project's without a
 * selection (a terminal attachment). Throws the registry's `unknown-identity` for a selection this
 * build cannot compose; an attach checks first (KST_CONVERSATION_INSTRUCTION_SET_GONE).
 */
export function conversationInstructionSet(
  base: Pick<ProjectAgentCompositionMaterial, "instructionSet" | "instructionSets">,
  binding: Pick<ConversationGrantBindingV1, "instructionSet">,
): InstructionSetDefinition {
  return binding.instructionSet === undefined
    ? base.instructionSet
    : base.instructionSets.resolve(binding.instructionSet);
}

/**
 * A conversation's composed prompt from startup material: the
 * base roster minus `policy.excludedTools` and, in a user's program chat (`ownerUserId`), the photo
 * tools, plus await_program, ask_questions, read_page_context,
 * app_observe and app_act iff `policy.questions` and read_server_failures iff it also has the
 * project target, plus attachment_save for a Helm chat ({@link attachmentSaveGranted}), compiled
 * with the binding's policy, bound program and instruction set.
 */
export function conversationComposedPrompt(
  base: ProjectAgentCompositionMaterial,
  binding: ConversationGrantBindingV1,
): ComposedAgentPrompt {
  const policy = binding.policy;
  const protocolNames = conversationGrantBinding(base, binding);
  const staticMaterial = base.composedPrompt.staticMaterial;
  // `policy.excludedTools` cannot name the photo tools: the prompt lists what a policy excludes as
  // unavailable, and most projects have none.
  const photoTools = holdsPhotoTools(base, binding.ownerUserId);
  const withheld = new Set(photoTools ? [] : base.photoToolSpecs.map((spec) => spec.name));
  const instructionSet = conversationInstructionSet(base, binding);
  return composeAgentPrompt({
    coreToolSpecs: [
      ...base.manifest.tools.filter(
        (spec) =>
          !protocolNames.has(spec.name) &&
          !policy.excludedTools.has(spec.name) &&
          !withheld.has(spec.name),
      ),
      ...(policy.questions
        ? [
            AWAIT_PROGRAM_TOOL_SPEC,
            ASK_QUESTIONS_TOOL_SPEC,
            READ_PAGE_CONTEXT_TOOL_SPEC,
            APP_OBSERVE_TOOL_SPEC,
            APP_ACT_TOOL_SPEC,
          ]
        : []),
      // A chat without the project target may be a visitor's; these errors are the author's.
      ...(policy.questions && policy.projectTarget ? [READ_SERVER_FAILURES_TOOL_SPEC] : []),
      ...(attachmentSaveGranted(binding) ? [ATTACHMENT_SAVE_TOOL_SPEC_V1] : []),
    ],
    protocols: base.protocolDefinitions,
    instructionSet: photoTools ? photoToolsInstructionSet(instructionSet) : instructionSet,
    policy,
    ...(binding.boundProgram === undefined ? {} : { boundProgram: binding.boundProgram }),
    ...(binding.planTool === false ? { planTool: false } : {}),
    clientAuthoring: staticMaterial.clientAuthoring,
  });
}

/**
 * Compile a conversation's grant from `base`: its roster is {@link conversationComposedPrompt}'s, and
 * its surface serves exactly that roster. A program conversation's `base`
 * is bound with its {@link conversationTargetScope}; its attach_program is admitted through that
 * scope. A binding that adds, omits and changes nothing (the project role on the project's
 * instruction set, no instructions, questions or excluded tool) returns `base` itself: a skip rule
 * whose warm = cold test is in `configuration-resolution.test.ts`. A conversation whose instruction
 * set, or whose lack of the photo tools, gives it other guidance than the project's answers
 * `get_guidance`, and mounts bash's `/guidance`, from that guidance's serving (`guidanceServingFor`);
 * one with the project's guidance answers from `base`.
 * Its `bash` calls read `/attachments` through `ports.attachments`, this conversation's files only.
 */
export function compileConversationGrant(
  base: ProjectAgentComposition,
  binding: ConversationGrantBindingV1,
  ports: ConversationGrantPortsV1 = UNBOUND_GRANT_PORTS,
): ProjectAgentComposition {
  const policy = binding.policy;
  if (
    policy.prompt.role === "project" &&
    conversationInstructionSet(base, binding) === base.instructionSet &&
    binding.planTool !== false &&
    policy.instructions === undefined &&
    !policy.questions &&
    ![...policy.excludedTools].some((name) => base.surface.has(name))
  ) {
    conversationGrantBinding(base, binding);
    return base;
  }
  const composedPrompt = conversationComposedPrompt(base, binding);
  const instructionSet = composedPrompt.instructionSet;
  const manifest = composedPrompt.manifest;
  const granted = new Set(manifest.tools.map((spec) => spec.name));
  // The base's surface serves the guidance its own prompt was composed with.
  const guidance =
    guidanceOf(instructionSet) === guidanceOf(base.composedPrompt.instructionSet)
      ? undefined
      : base.guidanceServingFor(instructionSet, binding.ownerUserId);
  const program = binding.boundProgram;
  // Only a conversation with a question host has pages subscribed to it; a terminal never asks.
  const ask = policy.questions ? ports.renderEvidence : undefined;
  const ring = granted.has(READ_SERVER_FAILURES_TOOL_SPEC.name) ? ports.serverFailures : undefined;
  // A data tool was called since the conversation's previous app call: the live refresh of the rows
  // it wrote can reach the tab after the next call settles (`AppRequestV1.rowsWritten`).
  let rowsWritten = false;
  const surface: ToolSurface = Object.freeze({
    specs: manifest.tools,
    has: (name: string) => granted.has(name),
    async call(
      name: string,
      args: Record<string, unknown>,
      context: ToolInvocationContextV1,
      signal?: AbortSignal,
    ) {
      if (!granted.has(name))
        throw new TypeError(`conversation grant does not serve ${JSON.stringify(name)}`);
      if (name === "get_guidance" && guidance !== undefined)
        return getGuidanceV1(args, guidance.servingProjection, guidance.guidanceServing);
      // bash's `/guidance` mount serves the conversation's set too, and `/attachments` this
      // conversation's files (in-process context fields).
      if (name === "bash" && guidance?.guidanceServing !== undefined)
        context = Object.freeze({ ...context, guidance: guidance.guidanceServing });
      if (name === "bash" && ports.attachments !== undefined)
        context = Object.freeze({ ...context, attachments: ports.attachments });
      if (name === AWAIT_PROGRAM_TOOL_SPEC.name) return ports.ask(args, context, signal);
      if (name === ASK_QUESTIONS_TOOL_SPEC.name) return ports.askQuestions(args, context, signal);
      if (name === READ_PAGE_CONTEXT_TOOL_SPEC.name) return ports.readPage(args, context, signal);
      if (name === APP_OBSERVE_TOOL_SPEC.name || name === APP_ACT_TOOL_SPEC.name) {
        const written = rowsWritten;
        rowsWritten = false;
        const result = await appToolCall(
          name,
          args,
          context,
          ports.appRequest,
          ring,
          written,
          signal,
        );
        // A refused call (malformed, the tab busy or gone) may not have reached the tab.
        if (result.outcome !== "ok") rowsWritten ||= written;
        return result;
      }
      if (DATA_WRITE_TOOLS.has(name)) rowsWritten = true;
      const createdRows = ports.createdRows;
      if (name === "data_create" && createdRows !== undefined) {
        const result = await base.surface.call(name, args, context, signal);
        recordCreatedRows(createdRows, result);
        return result;
      }
      if (name === "data_update" || name === "data_remove") {
        const called =
          createdRows === undefined ? context : Object.freeze({ ...context, createdRows });
        const run = () => base.surface.call(name, args, called, signal);
        const holdRows = ports.holdRows;
        // Only a conversation with a question host has a person to answer a hold in chat.
        const result = await (policy.questions && holdRows !== undefined
          ? holdRows(run, called, signal)
          : run());
        if (name === "data_remove" && createdRows !== undefined)
          forgetRemovedRows(createdRows, result);
        return result;
      }
      if (name === READ_SERVER_FAILURES_TOOL_SPEC.name)
        return ports.readServerFailures(args, context, signal);
      if (name === ATTACHMENT_SAVE_TOOL_SPEC_V1.name) {
        if (ports.saveAttachment === undefined)
          throw new TypeError("Unbound conversation attachment-save grant");
        return ports.saveAttachment(args, context, signal);
      }
      if (name === "attach_program" && program !== undefined) {
        const refused = await attachProgramRefusal(program, base.scope, args, context);
        if (refused !== undefined) return refused;
      }
      if (ask !== undefined && RENDERED_TOOLS.has(name)) {
        // R7: the server failures recorded from the call's start, its delivery included.
        const mark = ring?.mark();
        return withRenderEvidence(
          name,
          await base.surface.call(name, args, context, signal),
          ask,
          ring === undefined || mark === undefined ? undefined : () => ring.since(mark),
          ports.observeRoutes,
          signal,
        );
      }
      return base.surface.call(name, args, context, signal);
    },
  });
  return Object.freeze({ ...base, manifest, surface, composedPrompt });
}

/**
 * A program conversation's attach_program places only a program its scope admits; repair-all (no
 * programId) reaches every attachment, so it refuses. The refusal is KST_TARGET_OUTSIDE_PROGRAM_GRANT `target-not-granted`.
 */
async function attachProgramRefusal(
  program: string,
  scope: SourceTargetScopeV1 | undefined,
  args: Record<string, unknown>,
  context: ToolInvocationContextV1,
): Promise<unknown> {
  if (scope === undefined) throw new TypeError("Unbound program conversation target scope");
  const programId = typeof args.programId === "string" ? args.programId : undefined;
  try {
    await scope.admit(
      { kind: "program", ...(programId === undefined ? {} : { programId }) },
      context,
      "attach_program",
    );
    if (programId === undefined)
      throw programTargetNotGrantedV1(program, "attach_program", {
        kind: "program",
      });
    return undefined;
  } catch (error) {
    const coded = error as Error & { code?: unknown; fault?: unknown; repair?: unknown };
    if (coded.code !== PROGRAM_CONVERSATION_REFUSED) throw error;
    return Object.freeze({
      revision: 1,
      outcome: "refused",
      diagnostics: Object.freeze([
        serveRegisteredDiagnosticV1({
          code: coded.code,
          fault: coded.fault,
          message: coded.message,
          repair: coded.repair,
        }),
      ]),
    });
  }
}
