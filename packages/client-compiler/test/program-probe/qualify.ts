/**
 * Program cold preparation and issuer qualification of a probe program (test-only). The harness
 * runs it in Node, reports refusals readably and ships the NF record and its units as their
 * canonical JSON bytes; the page decodes them, assembles the view by reference and qualifies each
 * unit against its actual host bindings, as a program client host does.
 */
import {
  deriveNfProjectionsCold,
  prepareNfRecordCold,
  qualifyNfRecordAtIssuer,
  type PreparedNfRecord,
} from "@karst/nf-interpreter";
import {
  RELAXED_PROFILE_ID,
  type EnvironmentBindingRequirement,
  type NfDiagnostic,
  type NfProjectEnvelope,
  type RelaxedNfExecutionProfile,
  type PartitionManifest,
  type SharedHostBinding,
  type SharedNfExecutionProfile,
} from "@karst/nf-core";

/** Program linking: component tags are references, ownership is per declaration. */
const PROGRAM_LINK = Object.freeze({ jsxTagReferences: true, declarationOwnership: true });

/** The client projection's relaxed profile, as project-service assembly issues it. */
export const PROBE_PROFILE: RelaxedNfExecutionProfile = Object.freeze({
  id: RELAXED_PROFILE_ID,
  projection: "client",
  interpreterAbi: "interpreter/1",
  crossing: "relaxed",
  externalCallAbi: "linked-call/1",
  liveValueAbi: "live-value/1",
  activationResources: Object.freeze({
    fuel: 10_000_000,
    allocation: 10_000_000,
    deadlineMs: 5_000,
    nfMetering: "deterministic",
  }),
  invocationResources: Object.freeze({
    fuel: 10_000_000,
    allocation: 10_000_000,
    deadlineMs: 5_000,
    nfMetering: "deterministic",
  }),
});

export type ProbeQualification =
  | { readonly ok: true; readonly prepared: PreparedNfRecord }
  | {
      readonly ok: false;
      readonly stage: "preparation" | "qualification";
      readonly diagnostics: readonly NfDiagnostic[];
    };

/** Prepare once, as the program issuer does: the used host bindings name the served library. */
export function qualifyProbeProgram(
  project: NfProjectEnvelope,
  partition: PartitionManifest,
  libraryId: string,
): ProbeQualification {
  const cold = prepareNfRecordCold({
    project,
    manifest: partition,
    options: PROGRAM_LINK,
    profile: sharedProbeProfile(partition),
    hostBindings: (used) => used.map((row) => probeHostBinding(row, libraryId)),
  });
  if (!cold.ok) return { ok: false, stage: "preparation", diagnostics: cold.diagnostics };
  const sourceModulePaths = partition.ownedModules.map((row) => row.modulePath);
  const derived = deriveNfProjectionsCold({
    project,
    interpretedModulePaths: sourceModulePaths,
    serverPartitionId: "nf",
  });
  if (!derived.ok) return { ok: false, stage: "qualification", diagnostics: derived.diagnostics };
  const qualified = qualifyNfRecordAtIssuer({
    prepared: cold.prepared,
    sourceModulePaths,
    projections: derived.projections,
  });
  if (!qualified.ok)
    return { ok: false, stage: "qualification", diagnostics: qualified.diagnostics };
  return { ok: true, prepared: cold.prepared };
}

/** The host binding of one used environment row: the served library module installs it. */
function probeHostBinding(
  row: EnvironmentBindingRequirement,
  libraryId: string,
): SharedHostBinding {
  return {
    slot: row.localSlot,
    specifier: row.specifier,
    exportName: row.importedName,
    installedLibraryId: libraryId,
    operation: "live",
    profile: "relaxed",
    adapter: "relaxed-live/v1",
  };
}

/** The client projection's shared profile before its used-row tables (`hostBindings` empty). */
function sharedProbeProfile(partition: PartitionManifest): SharedNfExecutionProfile {
  const resources = {
    ...PROBE_PROFILE.activationResources,
    externalMetering: "worker-ops-ceilings-only" as const,
  };
  return {
    id: "unified-interpreter/v1",
    projection: "client",
    sourceOwner: "program",
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
    },
    programProfile: null,
    modules: partition.ownedModules.map((row) => ({
      modulePath: row.modulePath,
      profile: "relaxed",
    })),
    relaxed: PROBE_PROFILE,
    strict: {
      id: "bounded-nf/server-v1",
      projection: "server",
      interpreterAbi: "interpreter/1",
      workerEnvironmentAbi: "worker-environment/1",
      externalCallAbi: "linked-call/1",
      interpreterAmbientAuthority: "none",
      externalTargetTrust: "permissive-server-module",
      capabilityPolicyId: "policy/default",
      activationResources: resources,
      invocationResources: resources,
    },
    hostBindings: [],
    callGrants: [],
  };
}
