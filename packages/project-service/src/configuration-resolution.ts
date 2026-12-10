/**
 * Resolve a syntactically valid Karst Configuration against static
 * registries.
 *
 * Unknown identities and invalid compositions refuse with a closed typed
 * error, distinct from KST_PROJECT_ROOT_MISSING/KST_CONFIGURATION_INVALID syntax/path failures. The caller maps this
 * error; this module does not mint a diagnostic or assemble startup
 * composition.
 */

import {
  AgentProtocolRegistryError,
  type AgentProtocolRegistry,
  type InstructionSetDefinition,
  type InstructionSetRegistry,
  type ResolvedProtocolPopulation,
} from "@karst/authoring-surface/agent-protocol-registry";

import { canonicalDigest } from "./atomic-store.js";
import {
  admissionConfirmationsForConfiguration,
  attachmentHooksForConfiguration,
  commitForConfiguration,
  removedDataForConfiguration,
  runtimeTrackingForConfiguration,
  reactiveJournalForConfiguration,
  partialPreviewFenceForConfiguration,
  authoredSourceMapsForConfiguration,
  autoRepairForConfiguration,
  autoReprintForConfiguration,
  defaultExecutorForConfiguration,
  defaultTypeCheckerForRuntime,
  DEFAULT_KARST_ENTRY_MODULE,
  DEFAULT_KARST_PARTIAL_COMPONENT_PREVIEWS,
  agentNetworkAllowForConfiguration,
  agentNetworkForConfiguration,
  authEnabledForConfiguration,
  authMailForConfiguration,
  authOidcForConfiguration,
  authRolesForConfiguration,
  authSignupForConfiguration,
  agentNetworkRelayForConfiguration,
  entryModuleForConfiguration,
  instructionSelectionForConfiguration,
  interpreterProfileForConfiguration,
  effectsAnalysisForConfiguration,
  warmUpForConfiguration,
  previewImpactForConfiguration,
  nativeFilesystemForConfiguration,
  nodeBuiltinImportsForConfiguration,
  previewsForConfiguration,
  ssrForConfiguration,
  typeCheckerForConfiguration,
  typeCheckerSupportedOnRuntime,
  type KarstAdmissionRuntime,
  type KarstConfiguration,
} from "./definition.js";

export const KARST_CONFIGURATION_RESOLUTION_FAILURES = Object.freeze([
  "unknown-identity",
  "invalid-composition",
] as const);

export type KarstConfigurationResolutionFailure =
  (typeof KARST_CONFIGURATION_RESOLUTION_FAILURES)[number];

export type KarstConfigurationResolutionRegistry = "protocol" | "instruction-set";

export type KarstConfigurationResolutionParams =
  | {
      readonly registry: KarstConfigurationResolutionRegistry;
      readonly identity: string;
    }
  | {
      readonly reason: "duplicate-tool-name";
      readonly toolName: string;
      readonly protocols: readonly string[];
    }
  | {
      /** The browser-runtime profile checks with Strada only. */
      readonly reason: "unsupported-type-checker";
      readonly typeChecker: string;
    }
  | {
      /**
       * The browser-runtime profile signs in by password only: its guest reaches no mail
       * server (`unsupported-auth-mail`, SMTP; console mail runs) and no identity provider
       * (`unsupported-auth-oidc`).
       */
      readonly reason: "unsupported-auth-mail";
    }
  | { readonly reason: "unsupported-auth-oidc" };

export interface KarstConfigurationRegistries {
  readonly protocols: AgentProtocolRegistry;
  readonly instructionSets: InstructionSetRegistry;
}

export interface ResolvedKarstConfiguration {
  readonly configuration: KarstConfiguration;
  readonly digest: `b3:${string}`;
  readonly protocols: ResolvedProtocolPopulation;
  readonly instructionSet: InstructionSetDefinition;
  /** Effective project-wide admission confirmation setting. */
  readonly admissionConfirmations: boolean;
}

export class KarstConfigurationResolutionError extends Error {
  readonly params: KarstConfigurationResolutionParams;

  constructor(
    readonly code: KarstConfigurationResolutionFailure,
    message: string,
    params: KarstConfigurationResolutionParams,
  ) {
    super(`${code}: ${message}`);
    this.name = "KarstConfigurationResolutionError";
    this.params = freezeParams(params);
    Object.freeze(this);
  }
}

export function isKarstConfigurationResolutionError(
  error: unknown,
): error is KarstConfigurationResolutionError {
  return error instanceof KarstConfigurationResolutionError;
}

export function resolveKarstConfiguration(
  configuration: KarstConfiguration,
  registries: KarstConfigurationRegistries,
  admissionRuntime: KarstAdmissionRuntime,
): ResolvedKarstConfiguration {
  const unknownProtocol = configuration.agent.protocols.find(
    (identity) => !registries.protocols.ids.includes(identity),
  );
  if (unknownProtocol !== undefined) {
    throw new KarstConfigurationResolutionError(
      "unknown-identity",
      `protocol identity "${unknownProtocol}" is not registered`,
      { registry: "protocol", identity: unknownProtocol },
    );
  }
  let instructionSet: InstructionSetDefinition;
  try {
    instructionSet = registries.instructionSets.resolve(
      instructionSelectionForConfiguration(configuration),
    );
  } catch (error) {
    if (
      !(error instanceof AgentProtocolRegistryError) ||
      error.code !== "unknown-identity" ||
      error.identity === undefined
    )
      throw error;
    throw new KarstConfigurationResolutionError("unknown-identity", error.message, {
      registry: "instruction-set",
      identity: error.identity,
    });
  }

  const protocols = registries.protocols.resolve(configuration.agent.protocols);
  refuseDuplicateToolNames(protocols);

  const selectedConfirmations = admissionConfirmationsForConfiguration(configuration);
  const admissionConfirmations =
    typeof selectedConfirmations === "boolean" ? selectedConfirmations : true;
  const normalizedConfirmations =
    typeof selectedConfirmations === "boolean"
      ? selectedConfirmations
      : selectedConfirmations.removals === true || selectedConfirmations.blastRadius === true
        ? Object.freeze({
            enabled: true as const,
            ...(selectedConfirmations.removals === true ? { removals: true } : {}),
            ...(selectedConfirmations.blastRadius === true ? { blastRadius: true } : {}),
          })
        : true;

  const typeChecker = typeCheckerForConfiguration(configuration, admissionRuntime);
  // The browser runtime has no other checker. An explicit other selection refuses here, where
  // the profile is known, rather than falling back to Strada.
  if (!typeCheckerSupportedOnRuntime(typeChecker, admissionRuntime)) {
    throw new KarstConfigurationResolutionError(
      "invalid-composition",
      `admission.typeChecker ${JSON.stringify(typeChecker)} is not supported on the browser-runtime profile`,
      { reason: "unsupported-type-checker", typeChecker },
    );
  }

  // The browser runtime signs in by password: refuse the methods its guest cannot reach where the
  // profile is known.
  if (authEnabledForConfiguration(configuration) && admissionRuntime === "browser-runtime") {
    const mail = authMailForConfiguration(configuration);
    if (mail !== undefined && mail !== "console") {
      throw new KarstConfigurationResolutionError(
        "invalid-composition",
        "auth.mail over SMTP is not supported on the browser-runtime profile",
        { reason: "unsupported-auth-mail" },
      );
    }
    if (authOidcForConfiguration(configuration).length > 0) {
      throw new KarstConfigurationResolutionError(
        "invalid-composition",
        "auth.oidc is not supported on the browser-runtime profile",
        { reason: "unsupported-auth-oidc" },
      );
    }
  }

  // The normalized configuration carries effective values, so the digest — and
  // therefore startup binding and drift — moves exactly when behavior moves.
  const normalized = Object.freeze({
    // Startup-bound; only `removedData: "delete"` enters the digest, so an explicit
    // `"retain"` equals an absent key.
    data: Object.freeze({
      ...configuration.data,
      database: Object.freeze({
        kind: configuration.data.database.kind,
        ...(removedDataForConfiguration(configuration) === "delete"
          ? { removedData: "delete" as const }
          : {}),
        // Default transaction: only `"autocommit"` enters the digest.
        ...(commitForConfiguration(configuration) === "autocommit"
          ? { commit: "autocommit" as const }
          : {}),
      }),
    }),
    style: configuration.style,
    execution: Object.freeze({
      defaultExecutor: defaultExecutorForConfiguration(configuration),
      interpreterProfile: interpreterProfileForConfiguration(configuration),
      previews: previewsForConfiguration(configuration),
      partialComponentPreviews:
        configuration.execution?.partialComponentPreviews ??
        DEFAULT_KARST_PARTIAL_COMPONENT_PREVIEWS,
      // Effective only on native; the browser-runtime profile ignores it.
      ...(nodeBuiltinImportsForConfiguration(configuration, admissionRuntime)
        ? { nodeBuiltinImports: true }
        : {}),
      ...(attachmentHooksForConfiguration(configuration) ? { attachmentHooks: true } : {}),
      // Default on: only an explicit `false` enters the digest, so a keyless configuration
      // equals an explicit `true`.
      ...(runtimeTrackingForConfiguration(configuration) ? {} : { runtimeTracking: false }),
      ...(reactiveJournalForConfiguration(configuration) ? { reactiveJournal: true } : {}),
      ...(partialPreviewFenceForConfiguration(configuration) ? { partialPreviewFence: true } : {}),
    }),
    delivery: Object.freeze({
      ...(ssrForConfiguration(configuration) ? { ssr: true } : {}),
      ...(authoredSourceMapsForConfiguration(configuration) ? { authoredSourceMaps: true } : {}),
    }),
    // Startup-bound; only a configured route directory enters the digest.
    ...(configuration.routing === undefined ? {} : { routing: configuration.routing }),
    // Startup-bound; only an entry other than the default enters the digest.
    ...(entryModuleForConfiguration(configuration) === DEFAULT_KARST_ENTRY_MODULE
      ? {}
      : { entry: configuration.entry }),
    // Startup-bound. Only a checker other than the profile default enters the digest,
    // so an explicit default equals an absent key.
    admission: Object.freeze({
      confirmations: normalizedConfirmations,
      ...(typeChecker === defaultTypeCheckerForRuntime(admissionRuntime) ? {} : { typeChecker }),
      // Default on: only an explicit `false` enters the digest.
      ...(effectsAnalysisForConfiguration(configuration) ? {} : { effectsAnalysis: false }),
    }),
    // Both settings are startup-bound, so a mid-session config edit changes this digest and is reported
    // as a restart-required drift rather than taking effect silently.
    // The source mode is startup-bound too. Only the
    // history mode (absent key or `false`) enters the digest, so folder-sourced
    // digests are unchanged and a keyless configuration equals an explicit `false`.
    authoring: Object.freeze({
      autoRepair: autoRepairForConfiguration(configuration),
      autoReprint: autoReprintForConfiguration(configuration),
      ...(nativeFilesystemForConfiguration(configuration) ? {} : { nativeFilesystem: false }),
      // Default background: only `first-use` enters the digest.
      ...(warmUpForConfiguration(configuration) === "first-use" ? { warmUp: "first-use" } : {}),
      // Default off: only an explicit `true` enters the digest.
      ...(previewImpactForConfiguration(configuration) ? { previewImpact: true } : {}),
    }),
    // Startup-bound and artifact-free (absent from `admissionConfigurationForConfiguration`).
    // Only an auth-enabled block enters the digest, with its effective values; with auth disabled the
    // rest is inert, so editing it is not drift. `roles` is read in both states: admission
    // refuses a rule naming a role it does not list.
    ...(authEnabledForConfiguration(configuration) ||
    authRolesForConfiguration(configuration).length > 0
      ? {
          auth: Object.freeze({
            ...(authEnabledForConfiguration(configuration)
              ? {
                  enabled: true as const,
                  signup: authSignupForConfiguration(configuration),
                  ...(authOidcForConfiguration(configuration).length === 0
                    ? {}
                    : { oidc: authOidcForConfiguration(configuration) }),
                  ...(authMailForConfiguration(configuration) === undefined
                    ? {}
                    : { mail: authMailForConfiguration(configuration) }),
                }
              : {}),
            ...(authRolesForConfiguration(configuration).length === 0
              ? {}
              : { roles: authRolesForConfiguration(configuration) }),
          }),
        }
      : {}),
    agent: Object.freeze({
      protocols: protocols.ids,
      instructionSet: instructionSet.selection,
      // Startup-bound (a change is restart-required drift). Only an explicit `false` enters the
      // digest, so configurations without the key keep their digests.
      ...(configuration.agent.programChatProjectSource === false
        ? { programChatProjectSource: false }
        : {}),
      // Startup-bound like the key above: only non-default network settings enter the digest.
      ...(agentNetworkForConfiguration(configuration) === "full" ? {} : { network: "allowlist" }),
      ...(agentNetworkAllowForConfiguration(configuration).length === 0
        ? {}
        : { networkAllow: agentNetworkAllowForConfiguration(configuration) }),
      // The relay exists only in the browser runtime, so a native edit is a no-op, not drift.
      ...(admissionRuntime === "browser-runtime" && agentNetworkRelayForConfiguration(configuration)
        ? { networkRelay: true }
        : {}),
    }),
  });
  return Object.freeze({
    configuration: normalized,
    digest: canonicalDigest(normalized),
    protocols,
    instructionSet,
    admissionConfirmations,
  });
}

function freezeParams(
  params: KarstConfigurationResolutionParams,
): KarstConfigurationResolutionParams {
  if ("reason" in params) {
    if (
      params.reason === "unsupported-type-checker" ||
      params.reason === "unsupported-auth-mail" ||
      params.reason === "unsupported-auth-oidc"
    )
      return Object.freeze({ ...params });
    return Object.freeze({
      reason: params.reason,
      toolName: params.toolName,
      protocols: Object.freeze([...params.protocols]),
    });
  }
  return Object.freeze({ ...params });
}

function refuseDuplicateToolNames(population: ResolvedProtocolPopulation): void {
  const owners = new Map<string, string[]>();
  for (const definition of population.definitions) {
    for (const spec of definition.toolSpecs) {
      const existing = owners.get(spec.name);
      if (existing === undefined) owners.set(spec.name, [definition.id]);
      else existing.push(definition.id);
    }
  }
  for (const [toolName, protocolIds] of owners) {
    if (protocolIds.length === 1) continue;
    const unique = [...new Set(protocolIds)];
    throw new KarstConfigurationResolutionError(
      "invalid-composition",
      `public tool "${toolName}" is contributed by ${unique.map((id) => `"${id}"`).join(" and ")}`,
      {
        reason: "duplicate-tool-name",
        toolName,
        protocols: unique,
      },
    );
  }
}
