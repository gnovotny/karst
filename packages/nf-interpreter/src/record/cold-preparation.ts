/**
 * Cold preparation: every unit of one projection
 * and its NF record from one exact input, then the admitted view. It is also the differential
 * oracle a later warm path is compared against.
 *
 * Flow: canonicalize and index the project once; check the manifest's record-level rows; prepare
 * each owned module's unit in path order (one encode and one hash each); prepare the record (one
 * encode and one hash); admit the view by reference (no clone, encode or hash).
 */
import {
  buildDeclIndex,
  isCanonicalProjectModulePath,
  type CrossHostLinkRequirement,
  type DeclIndex,
  type EnvironmentBindingRequirement,
  type ExternalPartitionDependency,
  type NfCrossHostRowV1,
  type NfDiagnostic,
  type NfExternalTargetRowV1,
  type NfOperationStubRowV1,
  type NfRecordView,
  type NfRecordV1,
  type NfProjectEnvelope,
  type NfQueryStubRowV1,
  type NfActionStubRowV1,
  type NfRecordProfileV1,
  type NfServerRowsV1,
  type PartitionManifest,
  type SharedCallGrant,
  type SharedHostBinding,
  type SharedNfExecutionProfile,
} from "@karst/nf-core";
import type { AuthoredSiteRosterRow, NfRecordId } from "@karst/atlas";
import { workCount, workTimed } from "@karst/crypto/work";

import { admitNfRecordView, type AdmittedNfRecord } from "./admission";
import {
  DECLARATION_GRAIN_ABI,
  APPLICATION_ABI,
  bindingKey,
  canonicalDiagnostics,
  canonicalManifest,
  canonicalProject,
  compareFields,
  compareText,
  profileDescriptorDiagnostic,
  projectInvariantDiagnostic,
  qualificationDiagnostic,
  type LinkNfOptions,
} from "./link-support";
import { nfInitializationOrder, prepareNfRecord, validateNfRecordTables } from "./nf-record";
import { admittedNfClaimOwnerV1 } from "./host-qualification";
import {
  nfInitializationDependencies,
  nfResolutionOf,
  prepareNfUnit,
  type NfProjectionBasis,
  type NfUnitInput,
  type NfUnitResult,
  type PreparedNfUnit,
} from "./unit-preparation";

/** Producer-supplied per-module rows the linker cannot derive (filled by the producers). */
export interface NfUnitExtras {
  readonly operations?: readonly NfOperationStubRowV1[];
  readonly queries?: readonly NfQueryStubRowV1[];
  readonly actions?: readonly NfActionStubRowV1[];
  /** Client projection: the module's managed query read rows (`NfUnitInput.reads`). */
  readonly reads?: NfUnitInput["reads"];
  /** Server projection only. Default: the module's manifest entries, without routes or queries. */
  readonly server?: NfServerRowsV1;
  readonly sites?: readonly AuthoredSiteRosterRow[];
  /** Server projection: exported definitions' effective signatures (`NfUnitInput.effects`). */
  readonly effects?: NfUnitInput["effects"];
}

export interface NfColdPreparationInput {
  /** Every project file: the resolution facts are built from all of them. */
  readonly project: NfProjectEnvelope;
  /** Candidate external and environment rows may include unused rows; units keep the used ones. */
  readonly manifest: PartitionManifest;
  readonly options?: LinkNfOptions;
  /** The record commits its header, and each owned module takes its row's module profile. */
  readonly profile: SharedNfExecutionProfile;
  /** Host-binding rows of the used environment rows. Default: the profile's `hostBindings`. */
  readonly hostBindings?: (
    used: readonly EnvironmentBindingRequirement[],
  ) => readonly SharedHostBinding[];
  /** How a cross-host row's client reaches its entry. Default: `{ kind: "program" }`. */
  readonly crossHostCall?: (row: CrossHostLinkRequirement) => NfCrossHostRowV1["call"];
  readonly perModule?: (path: string) => NfUnitExtras;
  /**
   * The record row of a used external slot. Default: the declaration the carried import binds
   * (`targetModulePath`), a `component` when it is a `ComponentDecl` and a `value` otherwise.
   */
  readonly externalTarget?: (row: ExternalPartitionDependency) => NfExternalTargetRowV1;
  readonly siteRosterId?: `b3:${string}` | null;
  /** Client only: the record carries `attachmentHooks` (`NfRecordV1.attachmentHooks`). */
  readonly attachmentHooks?: true;
}

/**
 * One prepared unit as a basis retains it: the unit with its bytes and id, and the candidate rows
 * its bindings use, which a record update needs for its table rows.
 */
export type NfPreparedUnit = PreparedNfUnit;

export interface PreparedNfRecord {
  readonly record: NfRecordV1;
  /** The record's stored root bytes: the id preimage. */
  readonly recordBytes: Uint8Array;
  /** The host-binding parts the root names, by content id, in root order. */
  readonly recordParts: ReadonlyMap<`b3:${string}`, Uint8Array>;
  readonly id: NfRecordId;
  /** By path, in path order. */
  readonly units: ReadonlyMap<string, NfPreparedUnit>;
  /** Every slot the units bind, to its unit path (`updateNfRecord` input). */
  readonly slots: ReadonlyMap<string, string>;
  /** The view admitted by reference; its id is the record id. */
  readonly admitted: AdmittedNfRecord;
  /** The admitted view (`project` holds the units' modules only). */
  readonly view: NfRecordView;
  /** The manifest restricted to used external and environment rows (the view's `partition`). */
  readonly manifest: PartitionManifest;
}

export type NfColdPreparationResult =
  | { readonly ok: true; readonly prepared: PreparedNfRecord }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

/**
 * Record tables a producer can compute only from the used rows (the server projection's bridge
 * identities hash the ESM image built from them). Each replaces the input's default.
 */
export interface NfColdRecordTables {
  readonly hostBindings?: readonly SharedHostBinding[];
  readonly callGrants?: readonly SharedCallGrant[];
  /**
   * A subset of the manifest's edges: the candidate rows needed every edge to validate, and an
   * edge no used external row reaches can be dropped so the record commits only used tables.
   */
  readonly partitionDependencyEdges?: PartitionManifest["partitionDependencyEdges"];
}

/** Every owned module's unit, prepared once; `complete` prepares the record over them and admits the view. */
export interface NfColdUnits {
  /** By path, in path order. */
  readonly units: ReadonlyMap<string, NfPreparedUnit>;
  /** Candidate external rows a binding uses, in path order. */
  readonly usedExternals: readonly ExternalPartitionDependency[];
  /** Candidate environment rows a binding uses, in path order. */
  readonly usedEnvironment: readonly EnvironmentBindingRequirement[];
  /** The record (one encode and one hash) and the admitted view over these units. */
  readonly complete: (tables?: NfColdRecordTables) => NfColdPreparationResult;
}

export type NfColdUnitsResult =
  | { readonly ok: true; readonly units: NfColdUnits }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

function recordProfileOf(profile: SharedNfExecutionProfile): NfRecordProfileV1 {
  return {
    id: profile.id,
    projection: profile.projection,
    sourceOwner: profile.sourceOwner,
    defaults: profile.defaults,
    programProfile: profile.programProfile,
    relaxed: profile.relaxed,
    strict: profile.strict,
  };
}

/** Envelope invariants and the declaration index over every file; undefined when refused. */
function indexProject(
  project: NfProjectEnvelope,
  diagnostics: NfDiagnostic[],
): DeclIndex | undefined {
  const seenPaths = new Set<string>();
  for (const file of project.files) {
    if (
      !isCanonicalProjectModulePath(file.path) ||
      seenPaths.has(file.path) ||
      file.module.kind !== "Module"
    ) {
      diagnostics.push(projectInvariantDiagnostic(file.path));
    }
    seenPaths.add(file.path);
    const seenImports = new Set<string>();
    for (const binding of file.imports) {
      if (seenImports.has(binding.local))
        diagnostics.push(projectInvariantDiagnostic(file.path, binding.local));
      seenImports.add(binding.local);
    }
  }
  if (diagnostics.length > 0) return undefined;
  try {
    return buildDeclIndex(
      project.files.map((file) => ({
        path: file.path,
        module: file.module,
        imports: file.imports,
      })),
    );
  } catch {
    diagnostics.push(projectInvariantDiagnostic());
    return undefined;
  }
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const list = grouped.get(key(row));
    if (list === undefined) grouped.set(key(row), [row]);
    else list.push(row);
  }
  return grouped;
}

/**
 * Record-wide requirement row checks: one row per module local and per slot across all
 * external, cross-host and environment rows (in that order), and every row's module owned.
 * Returns the rows that pass, for their units' row-local checks.
 */
function checkRequirementRows(
  manifest: PartitionManifest,
  ownedModulePaths: ReadonlySet<string>,
  diagnostics: NfDiagnostic[],
): {
  readonly externals: readonly ExternalPartitionDependency[];
  readonly crossHost: readonly CrossHostLinkRequirement[];
  readonly environment: readonly EnvironmentBindingRequirement[];
} {
  const seenLocals = new Set<string>();
  const seenSlots = new Set<string>();
  const accept = (
    row: ExternalPartitionDependency | EnvironmentBindingRequirement | CrossHostLinkRequirement,
  ): boolean => {
    const key = bindingKey({ modulePath: row.importingModulePath, localName: row.localName });
    if (seenLocals.has(key) || seenSlots.has(row.localSlot)) {
      diagnostics.push(
        qualificationDiagnostic("duplicate-binding", row.importingModulePath, row.localName, {
          binding: row.localName,
        }),
      );
      return false;
    }
    seenLocals.add(key);
    seenSlots.add(row.localSlot);
    if (!ownedModulePaths.has(row.importingModulePath)) {
      diagnostics.push(
        qualificationDiagnostic(
          "unsupported-external-binding",
          row.importingModulePath,
          row.localName,
          { binding: row.localName },
        ),
      );
      return false;
    }
    return true;
  };
  const externals = manifest.externalPartitions.filter(accept);
  const crossHost = (manifest.crossHostLinks ?? []).filter(accept);
  // Server-to-client links do not exist and a server unit has no cross-host rows. The rows still
  // reach their units' checks, so every refusal they earn is reported.
  if (manifest.projection === "server") {
    for (const row of crossHost) {
      diagnostics.push(
        qualificationDiagnostic(
          "unsupported-external-binding",
          row.importingModulePath,
          row.localName,
          {
            binding: row.localName,
            kind: "cross-host",
            projection: manifest.projection,
          },
        ),
      );
    }
  }
  return { externals, crossHost, environment: manifest.environment.filter(accept) };
}

export function prepareNfRecordCold(input: NfColdPreparationInput): NfColdPreparationResult {
  workCount("nf.prepare-cold.modules", input.project.files.length);
  return workTimed("nf.prepare-cold", () => {
    const prepared = prepareUnits(input);
    return prepared.ok ? prepared.units.complete() : prepared;
  });
}

/**
 * The same cold preparation in two steps, for a producer whose record tables depend on the used
 * rows: prepare every unit once, then `complete` with the tables computed from
 * `usedExternals`/`usedEnvironment`. Nothing is prepared twice.
 */
export function prepareNfUnitsCold(input: NfColdPreparationInput): NfColdUnitsResult {
  workCount("nf.prepare-cold.modules", input.project.files.length);
  return workTimed("nf.prepare-cold", () => prepareUnits(input));
}

function prepareUnits(input: NfColdPreparationInput): NfColdUnitsResult {
  const project = canonicalProject(input.project);
  const declarationOwnership = input.options?.declarationOwnership === true;
  const raw = canonicalManifest(input.manifest);
  // The declaration-grain linking ABI always lists its cross-host links, even none.
  const manifest =
    declarationOwnership && raw.crossHostLinks === undefined
      ? Object.freeze({ ...raw, crossHostLinks: Object.freeze([]) })
      : raw;
  const failed = (
    diagnostics: readonly NfDiagnostic[],
  ): { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] } => ({
    ok: false,
    diagnostics: canonicalDiagnostics(diagnostics),
  });

  const validation: NfDiagnostic[] = [];
  const index = indexProject(project, validation);
  if (index === undefined) return failed(validation);

  // The envelope's export rows are each module's own exports: one row per (name, module), so two
  // modules exporting one name are two rows.
  const expectedExports = [...index.moduleExports]
    .flatMap(([modulePath, exports]) => [...exports.keys()].map((name) => ({ name, modulePath })))
    .sort((left, right) =>
      compareFields([left.name, right.name], [left.modulePath, right.modulePath]),
    );
  if (
    expectedExports.length !== project.exports.length ||
    expectedExports.some(
      (row, at) =>
        row.name !== project.exports[at]!.name ||
        row.modulePath !== project.exports[at]!.modulePath,
    )
  ) {
    validation.push(projectInvariantDiagnostic());
  }
  if (!declarationOwnership && raw.crossHostLinks !== undefined) {
    validation.push(
      qualificationDiagnostic("unsupported-external-binding", undefined, undefined, {
        binding: "cross-host-links",
      }),
    );
  }

  const filesByPath = new Map(project.files.map((file) => [file.path, file]));
  const ownedModulePaths = new Set<string>();
  const claimedModuleIds = new Map<string, string>();
  for (const row of manifest.ownedModules) {
    if (ownedModulePaths.has(row.modulePath)) {
      validation.push(
        qualificationDiagnostic("ownership-overlap", row.modulePath, undefined, {
          binding: row.modulePath,
        }),
      );
      continue;
    }
    ownedModulePaths.add(row.modulePath);
    claimedModuleIds.set(row.modulePath, row.moduleId);
    if (!filesByPath.has(row.modulePath)) {
      validation.push(
        qualificationDiagnostic("ownership-gap", row.modulePath, undefined, {
          binding: row.modulePath,
        }),
      );
    }
  }
  const ownedBindings = new Set<string>();
  const ownedRows: PartitionManifest["owned"][number][] = [];
  for (const row of manifest.owned) {
    const key = bindingKey(row);
    if (ownedBindings.has(key)) {
      validation.push(
        qualificationDiagnostic("ownership-overlap", row.modulePath, row.localName, {
          binding: row.localName,
        }),
      );
      continue;
    }
    ownedBindings.add(key);
    if (!ownedModulePaths.has(row.modulePath)) {
      validation.push(
        qualificationDiagnostic("mixed-module-ownership", row.modulePath, row.localName, {
          binding: row.localName,
        }),
      );
      continue;
    }
    ownedRows.push(row);
  }

  const basis: NfProjectionBasis = {
    projection: manifest.projection,
    partitionId: manifest.partitionId,
    linkingAbi: declarationOwnership ? DECLARATION_GRAIN_ABI : APPLICATION_ABI,
    jsxTagReferences: input.options?.jsxTagReferences === true,
    ownedModulePaths,
    owns: (modulePath, localName) => ownedBindings.has(bindingKey({ modulePath, localName })),
    resolution: nfResolutionOf(index, (path) => filesByPath.get(path)?.module),
  };
  const rows = checkRequirementRows(manifest, ownedModulePaths, validation);
  validateNfRecordTables(
    basis,
    {
      entries: manifest.entries,
      externalCandidates: manifest.externalPartitions,
      partitionDependencyEdges: manifest.partitionDependencyEdges,
    },
    validation,
  );

  const profile = input.profile;
  const moduleProfiles = new Map(profile.modules.map((row) => [row.modulePath, row.profile]));
  if (profile.projection !== manifest.projection) {
    validation.push(
      qualificationDiagnostic("unsupported-projection", undefined, undefined, {
        projection: manifest.projection,
        profileProjection: profile.projection,
      }),
    );
  }

  const ownedByModule = groupBy(ownedRows, (row) => row.modulePath);
  const externalsByModule = groupBy(rows.externals, (row) => row.importingModulePath);
  const environmentByModule = groupBy(rows.environment, (row) => row.importingModulePath);
  const crossHostByModule = groupBy(rows.crossHost, (row) => row.importingModulePath);
  const entriesByModule = groupBy(manifest.entries, (row) => row.modulePath);
  const crossHostCall = input.crossHostCall ?? (() => ({ kind: "program" as const }));

  const inputs = new Map<string, NfUnitInput>();
  for (const path of [...ownedModulePaths].sort(compareText)) {
    const file = filesByPath.get(path);
    if (file === undefined) {
      // `ownership-gap` is already reported for the module; its rows resolve nothing either.
      for (const row of ownedByModule.get(path) ?? []) {
        validation.push(
          qualificationDiagnostic("ownership-gap", path, row.localName, { binding: row.localName }),
        );
      }
      for (const row of [
        ...(externalsByModule.get(path) ?? []),
        ...(environmentByModule.get(path) ?? []),
      ]) {
        validation.push(
          qualificationDiagnostic("unsupported-external-binding", path, row.localName, {
            binding: row.localName,
          }),
        );
      }
      for (const row of crossHostByModule.get(path) ?? []) {
        validation.push(
          qualificationDiagnostic("unsupported-external-binding", path, row.localName, {
            binding: row.localName,
            kind: "cross-host",
          }),
        );
      }
      continue;
    }
    const moduleProfile = moduleProfiles.get(path);
    if (moduleProfile === undefined) {
      validation.push(profileDescriptorDiagnostic(path));
      continue;
    }
    const extras = input.perModule?.(path) ?? {};
    const server =
      manifest.projection === "client"
        ? null
        : (extras.server ?? {
            entries: (entriesByModule.get(path) ?? []).map((entry) => ({
              entryId: entry.entryId,
              exportName: entry.exportName,
            })),
            routes: [],
            queries: [],
          });
    inputs.set(path, {
      file,
      moduleId: claimedModuleIds.get(path)!,
      profile: moduleProfile,
      owned: ownedByModule.get(path) ?? [],
      externalCandidates: externalsByModule.get(path) ?? [],
      environmentCandidates: environmentByModule.get(path) ?? [],
      crossHost: (crossHostByModule.get(path) ?? []).map((row) => ({
        localSlot: row.localSlot,
        localName: row.localName,
        serverPartitionId: row.serverPartitionId,
        serverModulePath: row.serverModulePath,
        serverLocalName: row.serverLocalName,
        entryId: row.entryId,
        call: crossHostCall(row),
      })),
      operations: extras.operations ?? [],
      queries: extras.queries ?? [],
      actions: extras.actions ?? [],
      ...(extras.reads === undefined ? {} : { reads: extras.reads }),
      server,
      sites: extras.sites ?? [],
      ...(extras.effects === undefined ? {} : { effects: extras.effects }),
    });
  }
  // An effect producer reads the exported signatures of the units a unit imports, so those
  // units are prepared first: initialization order (cycles are refused by the record). The
  // results stay in path order.
  const order = [...inputs.values()].some((row) => row.effects !== undefined)
    ? nfInitializationOrder(
        [...inputs.keys()],
        (path) =>
          nfInitializationDependencies(basis, inputs.get(path)!.file, []).filter((target) =>
            inputs.has(target),
          ),
        [],
      )
    : [...inputs.keys()];
  const prepared = new Map(
    order.map((path) => [path, prepareNfUnit(basis, inputs.get(path)!)] as const),
  );
  const results = new Map<string, NfUnitResult>(
    [...inputs.keys()].map((path) => [path, prepared.get(path)!]),
  );

  // Manifest refusals win: nothing is reported as unresolved against refused rows.
  for (const result of results.values()) {
    if (!result.ok && result.stage === "validation") validation.push(...result.diagnostics);
  }
  if (validation.length > 0) return failed(validation);

  const units = new Map<string, PreparedNfUnit>();
  const resolution: NfDiagnostic[] = [];
  for (const [path, result] of results) {
    if (result.ok) units.set(path, result);
    else resolution.push(...result.diagnostics);
  }
  if (resolution.length > 0) {
    // The cycle check runs beside the binding checks, as one link reports both.
    nfInitializationOrder(
      [...results.keys()],
      (path) => {
        const result = results.get(path)!;
        return result.ok ? result.unit.initDependencies : (result.initDependencies ?? []);
      },
      resolution,
    );
    return failed(resolution);
  }

  const usedExternals = [...units.values()].flatMap((unit) => unit.usedExternals);
  const usedEnvironment = [...units.values()].flatMap((unit) => unit.usedEnvironment);
  let completed = false;
  const complete = (tables: NfColdRecordTables = {}): NfColdPreparationResult =>
    workTimed("nf.prepare-cold.record", (): NfColdPreparationResult => {
      if (completed) throw new Error("NF cold units are completed once");
      completed = true;
      const edges = tables.partitionDependencyEdges ?? manifest.partitionDependencyEdges;
      if (
        edges.some(
          (edge) =>
            !manifest.partitionDependencyEdges.some(
              (candidate) =>
                candidate.fromPartitionId === edge.fromPartitionId &&
                candidate.toPartitionId === edge.toPartitionId,
            ),
        )
      ) {
        return failed([projectInvariantDiagnostic()]);
      }
      const record = (() => {
        try {
          return prepareNfRecord({
            basis,
            profile: recordProfileOf(profile),
            entries: manifest.entries,
            partitionDependencyEdges: edges,
            units,
            externalTarget: input.externalTarget ?? defaultExternalTarget(index),
            hostBindings:
              tables.hostBindings === undefined
                ? (input.hostBindings ?? (() => profile.hostBindings))
                : () => tables.hostBindings!,
            callGrants: tables.callGrants ?? profile.callGrants,
            siteRosterId: input.siteRosterId ?? null,
            ...(input.attachmentHooks === true ? { attachmentHooks: true as const } : {}),
          });
        } catch {
          return { ok: false as const, diagnostics: [projectInvariantDiagnostic()] };
        }
      })();
      if (!record.ok) return failed(record.diagnostics);

      const admitted = admitNfRecordView({
        record: record.record,
        id: record.id,
        units: new Map(
          [...units].map(([path, unit]) => [path, { unit: unit.unit, node: unit.node }]),
        ),
      });
      if (!admitted.ok) return failed(admitted.diagnostics);
      const view = admittedNfClaimOwnerV1(admitted.record)!.view;
      return {
        ok: true,
        prepared: Object.freeze({
          record: record.record,
          recordBytes: record.bytes,
          recordParts: record.parts,
          id: record.id,
          units: preparedUnits,
          slots: record.slots,
          admitted: admitted.record,
          view,
          manifest: view.partition,
        }),
      };
    });
  const preparedUnits: ReadonlyMap<string, NfPreparedUnit> = new Map(
    [...units].map(([path, unit]) => [
      path,
      Object.freeze({
        unit: unit.unit,
        bytes: unit.bytes,
        id: unit.id,
        node: unit.node,
        sourceModuleId: unit.sourceModuleId,
        usedExternals: unit.usedExternals,
        usedEnvironment: unit.usedEnvironment,
      }),
    ]),
  );
  return {
    ok: true,
    units: Object.freeze({
      units: preparedUnits,
      usedExternals: Object.freeze(usedExternals),
      usedEnvironment: Object.freeze(usedEnvironment),
      complete,
    }),
  };
}

function defaultExternalTarget(
  index: DeclIndex,
): (row: ExternalPartitionDependency) => NfExternalTargetRowV1 {
  return (row) => {
    const declared = index.imports.get(row.importingModulePath)?.get(row.localName);
    if (declared === undefined)
      throw new Error(`external slot ${row.localSlot} binds no declaration`);
    return {
      slot: row.localSlot,
      target:
        row.target.kind === "external-image"
          ? {
              kind: "external-image",
              partitionId: row.target.partitionId,
              releaseImageId: row.target.releaseImageId,
            }
          : { kind: "same-image", partitionId: row.target.partitionId },
      targetModulePath: declared.modulePath,
      exportName: row.exportName,
      bindingKind: index.decls.get(declared)?.declKind === "ComponentDecl" ? "component" : "value",
      callAbi: row.callAbi,
    };
  };
}
