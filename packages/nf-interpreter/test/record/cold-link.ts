/**
 * Test helper: cold preparation of one projection under a real fixed shared profile, and the two
 * qualifications production runs over it (issuer, and a host's per-unit composition). It replaces
 * the retired whole-program `linkAndAdmit` / `linkNfRecord` / `qualify*NfExecution` entries.
 */
import {
  RELAXED_PROFILE_ID,
  moduleStatements,
  type EnvironmentBindingRequirement,
  type InterpreterProfile,
  type NfDiagnostic,
  type NfRecordView,
  type NfProjectEnvelope,
  type NormNode,
  type PartitionManifest,
  type SharedCallGrant,
  type SharedHostBinding,
  type SharedNfExecutionProfile,
} from "@karst/nf-core";
import { ExprStmt, StrLit } from "@karst/nf-core/nodes";

import {
  createNfHostUnitStore,
  createSharedHostBindingRegistry,
  deriveNfProjectionsCold,
  prepareNfRecordCold,
  qualifyNfRecordAtIssuer,
  qualifyNfRecordForHost,
  type AdmittedNfRecord,
  type LinkNfOptions,
  type NfColdPreparationInput,
  type NfIssuerRecordQualificationResult,
  type PreparedNfRecord,
  type NfProjections,
  type SharedHostBindingRegistry,
  type SharedNfQualificationResult,
} from "../../src/record/index";

const RESOURCES = {
  fuel: 100_000,
  allocation: 100_000,
  deadlineMs: 5_000,
  nfMetering: "deterministic" as const,
};

interface FixedProfileInput {
  readonly projection: "client" | "server";
  /** Module path to module profile. */
  readonly modules: ReadonlyMap<string, InterpreterProfile>;
  /** The profile a module without a directive selects. Default `"relaxed"`. */
  readonly interpreterProfile?: InterpreterProfile;
  readonly sourceOwner?: "project" | "program";
  readonly hostBindings?: readonly SharedHostBinding[];
  readonly callGrants?: readonly SharedCallGrant[];
}

/** A complete `unified-interpreter/v1` profile with fixed ABIs, policy and resources. */
function fixedSharedProfile(input: FixedProfileInput): SharedNfExecutionProfile {
  const { projection } = input;
  return {
    id: "unified-interpreter/v1",
    projection,
    sourceOwner: input.sourceOwner ?? "project",
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: input.interpreterProfile ?? "relaxed",
    },
    programProfile: null,
    modules: [...input.modules].map(([modulePath, profile]) => ({ modulePath, profile })),
    relaxed: {
      id: RELAXED_PROFILE_ID,
      projection,
      interpreterAbi: "interpreter/1",
      crossing: "relaxed",
      externalCallAbi: "linked-call/1",
      liveValueAbi: "live-value/1",
      activationResources: RESOURCES,
      invocationResources: RESOURCES,
    },
    strict: {
      id: "bounded-nf/server-v1",
      projection: "server",
      interpreterAbi: "interpreter/1",
      workerEnvironmentAbi: "worker-environment/1",
      externalCallAbi: "linked-call/1",
      interpreterAmbientAuthority: "none",
      externalTargetTrust: "permissive-server-module",
      capabilityPolicyId: "policy/default",
      activationResources: { ...RESOURCES, externalMetering: "worker-ops-ceilings-only" },
      invocationResources: { ...RESOURCES, externalMetering: "worker-ops-ceilings-only" },
    },
    hostBindings: input.hostBindings ?? [],
    callGrants: input.callGrants ?? [],
  };
}

/** The module profile a module's leading `"use strict-profile"` / `"use relaxed"` directive selects. */
function directiveProfileOf(module: NormNode, fallback: InterpreterProfile): InterpreterProfile {
  for (const statement of moduleStatements(module)) {
    const expression = ExprStmt.is(statement) ? ExprStmt.expression(statement) : undefined;
    if (expression === undefined || !StrLit.is(expression)) break;
    const directive = StrLit.value(expression);
    if (directive === "use strict-profile") return "strict";
    if (directive === "use relaxed") return "relaxed";
  }
  return fallback;
}

/** The host binding a used environment row gets under its module's profile. */
function fixedHostBinding(
  row: EnvironmentBindingRequirement,
  profile: InterpreterProfile,
): SharedHostBinding {
  return profile === "strict"
    ? {
        slot: row.localSlot,
        installedLibraryId: `${row.specifier}@1`,
        specifier: row.specifier,
        exportName: row.importedName,
        profile: "strict",
        operation: "call",
        adapter: "strict-data/v1",
      }
    : {
        slot: row.localSlot,
        installedLibraryId: `${row.specifier}@1`,
        specifier: row.specifier,
        exportName: row.importedName,
        profile: "relaxed",
        operation: "live",
        adapter: "relaxed-live/v1",
      };
}

export interface ColdAdmitOptions extends LinkNfOptions {
  /** Default module profile (and the profile's default); a module directive overrides it. Default `"relaxed"`. */
  readonly interpreterProfile?: InterpreterProfile;
  readonly sourceOwner?: "project" | "program";
  readonly callGrants?: readonly SharedCallGrant[];
  /** Passed through to cold preparation. */
  readonly perModule?: NfColdPreparationInput["perModule"];
  readonly externalTarget?: NfColdPreparationInput["externalTarget"];
  readonly crossHostCall?: NfColdPreparationInput["crossHostCall"];
}

export interface ColdAdmitted {
  readonly ok: true;
  /** The admitted handle (`prepared.admitted`). */
  readonly record: AdmittedNfRecord;
  /** The admitted view (`prepared.view`). */
  readonly view: NfRecordView;
  readonly prepared: PreparedNfRecord;
  /** The profile the record commits, host bindings and grants included. */
  readonly profile: SharedNfExecutionProfile;
  readonly project: NfProjectEnvelope;
}

export type ColdAdmitResult =
  | ColdAdmitted
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

/**
 * Cold-prepare `manifest` over `project` under `fixedSharedProfile`: every owned module takes the
 * default profile unless its directive selects another, and every used environment row gets
 * `fixedHostBinding` of its module's profile.
 */
export function coldAdmit(
  project: NfProjectEnvelope,
  manifest: PartitionManifest,
  options: ColdAdmitOptions = {},
): ColdAdmitResult {
  const fallback = options.interpreterProfile ?? "relaxed";
  const files = new Map(project.files.map((file) => [file.path, file.module]));
  const modules = new Map(
    manifest.ownedModules.map((row) => {
      const module = files.get(row.modulePath);
      return [
        row.modulePath,
        module === undefined ? fallback : directiveProfileOf(module, fallback),
      ] as const;
    }),
  );
  const base = fixedSharedProfile({
    projection: manifest.projection,
    modules,
    interpreterProfile: fallback,
    ...(options.sourceOwner === undefined ? {} : { sourceOwner: options.sourceOwner }),
    ...(options.callGrants === undefined ? {} : { callGrants: options.callGrants }),
  });
  const linkOptions: LinkNfOptions = {
    ...(options.jsxTagReferences === undefined
      ? {}
      : { jsxTagReferences: options.jsxTagReferences }),
    ...(options.declarationOwnership === undefined
      ? {}
      : { declarationOwnership: options.declarationOwnership }),
  };
  const cold = prepareNfRecordCold({
    project,
    manifest,
    options: linkOptions,
    profile: base,
    hostBindings: (used) =>
      used.map((row) => fixedHostBinding(row, modules.get(row.importingModulePath) ?? fallback)),
    ...(options.perModule === undefined ? {} : { perModule: options.perModule }),
    ...(options.externalTarget === undefined ? {} : { externalTarget: options.externalTarget }),
    ...(options.crossHostCall === undefined ? {} : { crossHostCall: options.crossHostCall }),
  });
  if (!cold.ok) return cold;
  const { prepared } = cold;
  return {
    ok: true,
    record: prepared.admitted,
    view: prepared.view,
    prepared,
    profile: {
      ...base,
      hostBindings: prepared.record.hostBindings,
      callGrants: prepared.record.callGrants,
    },
    project,
  };
}

/** `coldAdmit`, throwing on refusal. */
export function coldAdmitted(
  project: NfProjectEnvelope,
  manifest: PartitionManifest,
  options?: ColdAdmitOptions,
): ColdAdmitted {
  const result = coldAdmit(project, manifest, options);
  if (!result.ok)
    throw new Error(`cold preparation refused: ${JSON.stringify(result.diagnostics)}`);
  return result;
}

/**
 * The issuer's qualification of an admitted case against `projections`. Without them, they derive
 * over `sourceModulePaths` (default: the view's modules) from the whole project, with the record's
 * partition id as the server partition id.
 */
export function issuerQualify(
  admitted: ColdAdmitted,
  sourceModulePaths: readonly string[] = admitted.view.modules.map((module) => module.path),
  projections?: NfProjections,
):
  | NfIssuerRecordQualificationResult
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] } {
  if (projections === undefined) {
    const derived = deriveNfProjectionsCold({
      project: admitted.project,
      interpretedModulePaths: sourceModulePaths,
      serverPartitionId: admitted.prepared.record.partitionId,
    });
    if (!derived.ok) return derived;
    projections = derived.projections;
  }
  return qualifyNfRecordAtIssuer({
    prepared: admitted.prepared,
    sourceModulePaths,
    projections,
  });
}

/**
 * A host registry for the record's host bindings: `values` by slot, else a no-op function for a
 * `call` binding and a frozen object otherwise.
 */
export function fixedHostRegistry(
  admitted: ColdAdmitted,
  values: Readonly<Record<string, unknown>> = {},
): SharedHostBindingRegistry {
  const { record } = admitted.prepared;
  return createSharedHostBindingRegistry(
    record.hostBindings.map((binding) => ({
      binding,
      value: Object.hasOwn(values, binding.slot)
        ? values[binding.slot]
        : binding.operation === "call"
          ? () => undefined
          : Object.freeze({}),
    })),
    record.callGrants,
  );
}

/** What a host runs: host qualification of the record and its units. The execution instantiates. */
export function hostCompose(
  admitted: ColdAdmitted,
  hostRegistry: SharedHostBindingRegistry = fixedHostRegistry(admitted),
): SharedNfQualificationResult {
  const { record, units } = admitted.prepared;
  return qualifyNfRecordForHost({
    store: createNfHostUnitStore(),
    admitted: admitted.record,
    record,
    units,
    hostRegistry,
  });
}
