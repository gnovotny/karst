/**
 * Issuer qualification cases: cold preparation of a small project under the shared
 * profile, then the qualifications that must agree over it — the issuer split (unit checks +
 * composition), cold or warm, and a host's composition over the decoded units.
 */
import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import {
  RELAXED_PROFILE_ID,
  decodeNfRecordV1,
  decodeNfUnitV1,
  moduleStatements,
  type EnvironmentBindingRequirement,
  type InterpreterProfile,
  type NfDiagnostic,
  type NfProjectEnvelope,
  type NormNode,
  type PartitionManifest,
  type SharedCallGrant,
  type SharedHostBinding,
  type SharedNfExecutionProfile,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { ExprStmt, StrLit } from "@karst/nf-core/nodes";

import {
  admitNfRecordView,
  createNfHostUnitStore,
  createSharedHostBindingRegistry,
  deriveNfProjectionsCold,
  programInlineServerView,
  prepareNfRecordCold,
  qualifyNfRecordAtIssuer,
  qualifyNfRecordForHost,
  nfResolutionOfProject,
  updateNfRecord,
  type NfProjectionBasis,
  type NfProjectionInput,
  type NfTemplateFillCoverageV1,
  type PreparedNfUnit,
  type NfIssuerRecordQualificationResult,
  type NfIssuerQualificationState,
  type PreparedNfRecord,
  type NfProjections,
  type SharedNfQualificationResult,
} from "../../src/record/index";

export interface IssuerSource {
  readonly path: string;
  readonly source: string;
}

export interface IssuerCaseOptions {
  readonly projection?: "client" | "server";
  /** Paths that stay ESM: interpreted imports of them are same-image external slots. */
  readonly external?: readonly string[];
  readonly sourceOwner?: "project" | "program";
  /** Link the inline-server view, as program assembly does. */
  readonly inlineView?: boolean;
  readonly callGrants?: readonly SharedCallGrant[];
}

const RESOURCES = {
  fuel: 100_000,
  allocation: 100_000,
  deadlineMs: 5_000,
  nfMetering: "deterministic" as const,
};

function sharedProfileOf(
  modules: ReadonlyMap<string, InterpreterProfile>,
  projection: "client" | "server",
  sourceOwner: "project" | "program" = "project",
): SharedNfExecutionProfile {
  return {
    id: "unified-interpreter/v1",
    projection,
    sourceOwner,
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
    },
    programProfile: null,
    modules: [...modules].map(([modulePath, profile]) => ({ modulePath, profile })),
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
    hostBindings: [],
    callGrants: [],
  };
}

/** A module's leading directive prologue selects its profile: `"use strict-profile"` is strict. */
function moduleProfileOf(module: NormNode): InterpreterProfile {
  const directives: string[] = [];
  for (const statement of moduleStatements(module)) {
    const expression = ExprStmt.is(statement) ? ExprStmt.expression(statement) : undefined;
    if (expression === undefined || !StrLit.is(expression)) break;
    directives.push(StrLit.value(expression));
  }
  return directives.includes("use strict-profile") ? "strict" : "relaxed";
}

export interface PreparedIssuerCase {
  readonly prepared: PreparedNfRecord;
  /** Every interpreted module path: projection ownership derives over them. */
  readonly paths: readonly string[];
  /** The profile the record commits (record host tables included). */
  readonly profile: SharedNfExecutionProfile;
  /** The declaration-graph projections over `paths`. */
  readonly projections: NfProjections;
  /** What `projections` derive from: a successor derivation passes its graph a predecessor state. */
  readonly projectionInput: NfProjectionInput;
  /** What a successor's record update reads: the basis and the host-binding rows. */
  readonly basis: NfProjectionBasis;
  readonly hostBindings: (used: readonly EnvironmentBindingRequirement[]) => SharedHostBinding[];
}

export type IssuerCase =
  | ({ readonly ok: true } & PreparedIssuerCase)
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

/** Normalize, derive the declaration-grain partition and cold-prepare one projection. */
export async function prepareIssuerCase(
  sources: readonly IssuerSource[],
  options: IssuerCaseOptions = {},
): Promise<IssuerCase> {
  const projection = options.projection ?? "server";
  const external = options.external ?? [];
  const normalized = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
    authorImportableMembership: new Map(),
  });
  const paths = sources
    .map((source) => source.path)
    .filter((path) => !external.includes(path))
    .sort();
  const authored = normalized.files.map((file) => ({
    path: file.path,
    module: file.nf,
    imports: file.imports,
  }));
  const view =
    options.inlineView === true
      ? programInlineServerView(authored, paths)
      : { ok: true as const, files: authored };
  if (!view.ok) return { ok: false, diagnostics: view.diagnostics };
  const project: NfProjectEnvelope = {
    files: view.files,
    exports: projectExportRowsV1(normalized.files),
  };
  const derived = deriveNfProjectionsCold({
    project,
    interpretedModulePaths: paths,
    serverPartitionId: "server",
  });
  if (!derived.ok) return { ok: false, diagnostics: derived.diagnostics };
  const owned = project.files.filter((file) => paths.includes(file.path));
  const manifest: PartitionManifest = {
    partitionId: projection,
    projection,
    ownedModules: owned.map((file) => ({ modulePath: file.path, moduleId: file.module.id })),
    owned: derived.projections.owners
      .filter((row) => row.projection === projection)
      .map(({ modulePath, localName, nodeId, cellKind }) => ({
        modulePath,
        localName,
        nodeId,
        cellKind,
      })),
    entries: derived.projections.owners
      .filter((row) => row.projection === projection && row.cellKind === "definition")
      .map((row) => ({
        entryId: `${row.modulePath}#${row.localName}`,
        modulePath: row.modulePath,
        exportName: row.localName,
        callAbi: "linked-call/1" as const,
      })),
    externalPartitions: owned.flatMap((file) =>
      file.imports.flatMap((row) => {
        const targetPath = project.exports.find(
          (exported) => exported.name === row.imported,
        )?.modulePath;
        if (targetPath === undefined || !external.includes(targetPath)) return [];
        return [
          {
            localSlot: `${file.path}#${row.local}`,
            importingModulePath: file.path,
            localName: row.local,
            target: { kind: "same-image" as const, partitionId: "esm" },
            exportName: row.imported,
            callAbi: "linked-call/1" as const,
          },
        ];
      }),
    ),
    partitionDependencyEdges:
      external.length === 0 ? [] : [{ fromPartitionId: projection, toPartitionId: "esm" }],
    environment: owned.flatMap((file) =>
      file.imports
        .filter((row) => !row.specifier.startsWith("."))
        .map((row) => ({
          localSlot: `${file.path}#${row.local}`,
          importingModulePath: file.path,
          localName: row.local,
          specifier: row.specifier,
          importedName: row.imported,
          bindingClass: "library" as const,
        })),
    ),
    crossHostLinks: projection === "client" ? derived.projections.crossHostLinks : [],
  };
  const modules = new Map(owned.map((file) => [file.path, moduleProfileOf(file.module)]));
  const base = {
    ...sharedProfileOf(modules, projection, options.sourceOwner),
    callGrants: options.callGrants ?? [],
  };
  const hostBindings = (used: readonly EnvironmentBindingRequirement[]) =>
    used.map((row): SharedHostBinding =>
      modules.get(row.importingModulePath) === "strict"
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
          },
    );
  const cold = prepareNfRecordCold({
    project,
    manifest,
    options: { declarationOwnership: true, jsxTagReferences: true },
    profile: base,
    hostBindings,
  });
  if (!cold.ok) return { ok: false, diagnostics: cold.diagnostics };
  const owns = new Set(manifest.owned.map((row) => `${row.modulePath}#${row.localName}`));
  const basis: NfProjectionBasis = {
    projection,
    partitionId: projection,
    linkingAbi: cold.prepared.record.linkingAbi,
    jsxTagReferences: true,
    ownedModulePaths: new Set(paths),
    owns: (modulePath, localName) => owns.has(`${modulePath}#${localName}`),
    resolution: nfResolutionOfProject(project),
  };
  const profile = {
    ...base,
    hostBindings: cold.prepared.record.hostBindings,
    callGrants: cold.prepared.record.callGrants,
  };
  return {
    ok: true,
    prepared: cold.prepared,
    paths,
    profile,
    projections: derived.projections,
    projectionInput: { project, interpretedModulePaths: paths, serverPartitionId: "server" },
    basis,
    hostBindings,
  };
}

/**
 * `next` with its record derived from `previous`'s by `updateNfRecord` over the units whose id
 * differs (and the complete tables), as a warm producer does, then admitted. The record must equal
 * `next`'s cold one byte for byte.
 */
export function successorCase(
  previous: PreparedIssuerCase,
  next: PreparedIssuerCase,
): PreparedIssuerCase {
  const changed = new Map<string, PreparedNfUnit | null>();
  for (const path of previous.prepared.units.keys())
    if (!next.prepared.units.has(path)) changed.set(path, null);
  for (const [path, unit] of next.prepared.units)
    if (previous.prepared.units.get(path)?.id !== unit.id) changed.set(path, unit);
  const { record } = next.prepared;
  const updated = updateNfRecord({
    basis: next.basis,
    previous: {
      record: previous.prepared.record,
      units: previous.prepared.units,
      slots: previous.prepared.slots,
    },
    units: changed,
    entries: record.entries,
    partitionDependencyEdges: record.partitionDependencyEdges,
    externalTarget: (row) =>
      record.externalTargets.find((target) => target.slot === row.localSlot)!,
    hostBindings: next.hostBindings,
    callGrants: record.callGrants,
    siteRosterId: null,
  });
  if (!updated.ok) throw new Error(`update refused: ${JSON.stringify(updated.diagnostics)}`);
  const decoder = new TextDecoder();
  if (decoder.decode(updated.bytes) !== decoder.decode(next.prepared.recordBytes))
    throw new Error("the updated record differs from the cold one");
  const units = new Map(
    updated.record.units.map(({ path }) => [path, next.prepared.units.get(path)!] as const),
  );
  const admitted = admitNfRecordView({
    record: updated.record,
    id: updated.id,
    units: new Map([...units].map(([path, unit]) => [path, { unit: unit.unit, node: unit.node }])),
  });
  if (!admitted.ok) throw new Error(`admission refused: ${JSON.stringify(admitted.diagnostics)}`);
  return {
    ...next,
    prepared: {
      ...next.prepared,
      record: updated.record,
      recordBytes: updated.bytes,
      recordParts: updated.parts,
      id: updated.id,
      units,
      slots: updated.slots,
      admitted: admitted.record,
    },
  };
}

/** What a host does with the issuer's bytes: decode, admit, qualify each unit, compose. */
export function hostComposeOf(c: PreparedIssuerCase): SharedNfQualificationResult {
  const record = decodeNfRecordV1(
    c.prepared.recordBytes,
    { verify: "issuer" },
    c.prepared.recordParts,
  );
  const units = new Map(
    [...c.prepared.units].map(([path, unit]) => [
      path,
      decodeNfUnitV1(unit.bytes, { verify: "issuer" }),
    ]),
  );
  const admitted = admitNfRecordView({ record, id: c.prepared.id, units });
  if (!admitted.ok) return admitted;
  const hostRegistry = createSharedHostBindingRegistry(
    record.hostBindings.map((binding) => ({
      binding,
      value: binding.operation === "call" ? () => undefined : Object.freeze({}),
    })),
    record.callGrants,
  );
  return qualifyNfRecordForHost({
    store: createNfHostUnitStore(),
    admitted: admitted.record,
    record,
    units,
    hostRegistry,
  });
}

export function issuerOf(
  c: PreparedIssuerCase,
  previous?: NfIssuerQualificationState,
  coverage?: (path: string) => NfTemplateFillCoverageV1 | undefined,
): NfIssuerRecordQualificationResult {
  return qualifyNfRecordAtIssuer({
    prepared: c.prepared,
    sourceModulePaths: c.paths,
    projections: c.projections,
    ...(previous === undefined ? {} : { previous }),
    ...(coverage === undefined ? {} : { coverage }),
  });
}

/** A verdict to compare: refusals as (code, module, local, reason, params), or the execution id. */
export function verdictOf(result: {
  readonly ok: boolean;
  readonly diagnostics?: readonly NfDiagnostic[];
  readonly execution?: { readonly executionId: string };
}): unknown {
  return result.ok
    ? { ok: true, executionId: result.execution!.executionId }
    : {
        ok: false,
        diagnostics: (result.diagnostics ?? []).map((row) => [
          row.code,
          row.modulePath ?? null,
          row.localName ?? null,
          row.reason,
          row.repair.params,
        ]),
      };
}

/** Record work counter calls (`@karst/crypto/work`) made by `run`. */
export function counting<T>(run: () => T): {
  readonly value: T;
  readonly calls: (name: string) => number;
} {
  const calls = new Map<string, number>();
  const host = globalThis as { __karstWorkSinkV1?: unknown };
  const before = host.__karstWorkSinkV1;
  host.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => calls.set(name, (calls.get(name) ?? 0) + amount),
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    return { value: run(), calls: (name) => calls.get(name) ?? 0 };
  } finally {
    host.__karstWorkSinkV1 = before;
  }
}
