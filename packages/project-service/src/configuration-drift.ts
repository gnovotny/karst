import {
  PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER,
  resolveProjectAgentConfiguration,
  type ProjectAgentCompositionMaterial,
  type ProjectAgentCompositionMaterialResolver,
} from "./agent-composition.js";
import {
  projectInspectDiagnosticFrom,
  type ProjectConfigurationStatus,
  type ProjectInspectDiagnostic,
} from "./control-protocol.js";
import { projectHostFailed } from "./diagnostics.js";
import { nodeProjectRootFileSystem } from "./node-adapters.js";
import {
  acceptKarstConfiguration,
  type ProjectRootFileSystem,
  type ValidatedProjectRoot,
} from "./project-root.js";

export type ProjectConfigurationDrift =
  | {
      readonly status: Extract<
        ProjectConfigurationStatus,
        { readonly state: "current" | "restart-required" }
      >;
    }
  | {
      readonly status: Extract<ProjectConfigurationStatus, { readonly state: "invalid" }>;
      readonly diagnostic: ProjectInspectDiagnostic;
      readonly error: unknown;
    };

function diagnosticFrom(error: unknown): ProjectInspectDiagnostic {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    "fault" in error &&
    (error.fault === "user" || error.fault === "system") &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return projectInspectDiagnosticFrom({
      code: error.code,
      fault: error.fault,
      message: error.message,
      repair: "repair" in error ? error.repair : undefined,
    });
  }
  const wrapped = projectHostFailed(
    "karst.config.json",
    "session-state-failed",
    error instanceof Error ? error.message : String(error),
    error,
  );
  return diagnosticFrom(wrapped);
}

/**
 * Re-read only for status/refusal. Never replaces the startup composition.
 *
 * A running service keeps its startup projection and client authoring, so only the configuration
 * can move what a restart would bind, and its digest answers without composing. A changed one is
 * composed once, so `restart-required` names a composition a restart can bind and a failing one is
 * `invalid`.
 */
export async function inspectProjectConfigurationDrift(input: {
  readonly project: ValidatedProjectRoot;
  readonly startup: ProjectAgentCompositionMaterial;
  readonly fileSystem?: ProjectRootFileSystem;
  /** Narrow test seam for resolving a valid future static registry population. */
  readonly resolveMaterial?: ProjectAgentCompositionMaterialResolver;
}): Promise<ProjectConfigurationDrift> {
  const activeDigest = input.startup.startup.digest;
  try {
    const accepted = await acceptKarstConfiguration(
      input.project,
      input.fileSystem ?? nodeProjectRootFileSystem,
    );
    const resolveMaterial = input.resolveMaterial ?? PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER;
    const resolved = resolveProjectAgentConfiguration(
      accepted.configuration,
      accepted.configurationPath,
      resolveMaterial.registries,
      input.startup.admissionRuntime,
    );
    if (resolved.digest === activeDigest) {
      return Object.freeze({ status: Object.freeze({ state: "current" as const, activeDigest }) });
    }
    resolveMaterial({
      configuration: accepted.configuration,
      configurationPath: accepted.configurationPath,
      clientEnabled: input.startup.clientEnabled,
      admissionRuntime: input.startup.admissionRuntime,
      servingProjection: input.startup.servingProjection,
    });
    return Object.freeze({
      status: Object.freeze({
        state: "restart-required" as const,
        activeDigest,
        observedDigest: resolved.digest,
      }),
    });
  } catch (error) {
    return Object.freeze({
      status: Object.freeze({ state: "invalid" as const, activeDigest }),
      diagnostic: diagnosticFrom(error),
      error,
    });
  }
}
