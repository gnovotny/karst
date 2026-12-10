import { isDeepStrictEqual } from "node:util";
import {
  fileRouteClientProjectV1,
  nativeRouteAuthoredRouterSlotV1,
  type NormProject,
} from "@karst/nf-transform";
import type { NfQueryReadRowV1, RoutingConfigurationV1 } from "@karst/nf-core";
import {
  isModuleScopeSlot,
  moduleScopeSlot,
  nativeServerIdentitiesV1,
  type AdmittedNativeSolidDataOperationsArtifact,
  type AuthoredSiteRoster,
  type NativeServerIdentitiesV1,
  type SlotId,
} from "@karst/atlas";
import { workCount } from "@karst/crypto/work";

import type {
  AdmittedServerOperationStub,
  AdmittedServerReferences,
  EmitRevisionInput,
  NativeRouterActionProjectionInput,
  NativeRouterQueryCensusInput,
  NativeRouterQueryStub,
  NativeRouterTreeProjectionInput,
} from "./contracts";
import {
  clientCompiledProjectV1,
  clientModulePlanInputsV1,
  clientModulePlanV1,
  clientServerReferencesV1,
  coldResolvedProjectSpecifiersV1,
  moduleScopeEmissionForDeclaration,
  querySourceKeysV1,
  refuseInternalPartitionImportsOfFileV1,
  refuseUnplannedPreloadOwnersV1,
  type ClientModulePlanInputV1,
  type ClientModulePlansV1,
  type ClientModulePlanV1,
  type ClientModuleRecordNameV1,
} from "./client-input";
import { interpretedQueryReadRowsV1 } from "./interpreted-query-read-rows";
import { nativeActiveKeyDeliveryReadsV1 } from "./native-active-key";

/** One declaration's transport stubs: the rows the interpreted client binds its server calls by. */
export interface InterpretedClientTransportDeclarationV1 {
  readonly def: SlotId;
  readonly ownerAuthoredSlot?: SlotId;
  readonly admittedServerStub?: AdmittedServerOperationStub;
  readonly admittedServerUses?: readonly AdmittedServerOperationStub[];
  readonly nativeRouterQueryStub?: NativeRouterQueryStub;
  readonly nativeRouterQueryUses?: readonly NativeRouterQueryStub[];
}

/**
 * The input the interpreted client producer reads (`clientTransportIndexOf`): the compiler-issued
 * stubs, each module scope's record names, the file remaps, the release's server identity table
 * and the authored-site roster. Built per module (`interpretedClientModuleContributionV1`) plus a
 * project part (`interpretedClientTransportV1`) on an edit, or projected from the complete lane
 * input (`interpretedClientTransportOfLaneInputV1`) cold; both give equal values.
 */
export interface InterpretedClientTransportV1 {
  /**
   * The declarations that carry a stub, by module in project file order: a module's module-scope
   * unit first, then its other declarations in plan order.
   */
  readonly declarations: readonly InterpretedClientTransportDeclarationV1[];
  /** Each module scope's record names (`ClientModulePlanV1.recordNames`), when it has any. */
  readonly recordNames: ReadonlyMap<string, readonly ClientModuleRecordNameV1[]>;
  readonly fileRemaps: ReadonlyMap<string, ReadonlyMap<string, string>>;
  readonly nativeServerIdentities?: NativeServerIdentitiesV1;
  readonly authoredSiteRoster?: AuthoredSiteRoster;
  /**
   * The managed query read rows of the project's component reads, by owner module
   * (`interpretedQueryReadRowsV1`): the project part derives them once for the whole project;
   * the producer keeps a module's rows that name a read in its unit's module NF.
   */
  readonly reads?: ReadonlyMap<string, readonly NfQueryReadRowV1[]>;
}

/** One module's part of the transport: a function of its plan input record alone. */
interface InterpretedClientModuleContributionV1 {
  readonly modulePath: string;
  readonly declarations: readonly InterpretedClientTransportDeclarationV1[];
  readonly recordNames: readonly ClientModuleRecordNameV1[];
  readonly fileRemap: ReadonlyMap<string, string>;
  /** Every slot the module plans, a preload owner's among them. */
  readonly slots: ReadonlySet<SlotId>;
}

type TransportFields = Pick<
  EmitRevisionInput["declarations"][number],
  | "def"
  | "ownerAuthoredSlot"
  | "admittedServerStub"
  | "admittedServerUses"
  | "nativeRouterQueryStub"
  | "nativeRouterQueryUses"
>;

function transportDeclarationOf(row: TransportFields): InterpretedClientTransportDeclarationV1 {
  return Object.freeze({
    def: row.def,
    ...(row.ownerAuthoredSlot === undefined ? {} : { ownerAuthoredSlot: row.ownerAuthoredSlot }),
    ...(row.admittedServerStub === undefined ? {} : { admittedServerStub: row.admittedServerStub }),
    ...(row.admittedServerUses === undefined ? {} : { admittedServerUses: row.admittedServerUses }),
    ...(row.nativeRouterQueryStub === undefined
      ? {}
      : { nativeRouterQueryStub: row.nativeRouterQueryStub }),
    ...(row.nativeRouterQueryUses === undefined
      ? {}
      : { nativeRouterQueryUses: row.nativeRouterQueryUses }),
  });
}

function carriesStub(row: InterpretedClientTransportDeclarationV1): boolean {
  return (
    row.admittedServerStub !== undefined ||
    row.nativeRouterQueryStub !== undefined ||
    (row.admittedServerUses?.length ?? 0) > 0 ||
    (row.nativeRouterQueryUses?.length ?? 0) > 0
  );
}

const pathOfSlot = (slot: string): string => slot.slice(0, slot.lastIndexOf("#"));

/**
 * One module's transport from its plan (`clientModulePlanV1` of its plan input record): the
 * module-scope unit's stubs (its statements' uses and its server exports' stubs) and record names,
 * its other declarations' stubs and its remap. The per-module checks run in the planner.
 */
function interpretedClientModuleContributionV1(
  plan: ClientModulePlanV1,
): InterpretedClientModuleContributionV1 {
  const scope = moduleScopeSlot(plan.modulePath);
  // The module scope's statements are linked as its one unit, which carries their stubs.
  const unit = transportDeclarationOf({
    def: scope,
    ownerAuthoredSlot: scope,
    admittedServerUses: plan.scopeServerUses,
    nativeRouterQueryUses: plan.scopeQueryUses,
  });
  const declarations = [
    ...(carriesStub(unit) ? [unit] : []),
    ...plan.declarations
      .filter(
        (row) =>
          row.placement !== "scope" ||
          row.admittedServerStub !== undefined ||
          row.nativeRouterQueryStub !== undefined ||
          row.admittedServerDeclarationCarrier === true,
      )
      .map(transportDeclarationOf)
      .filter(carriesStub),
  ];
  return Object.freeze({
    modulePath: plan.modulePath,
    declarations: Object.freeze(declarations),
    recordNames: plan.recordNames,
    fileRemap: plan.fileRemap,
    slots: new Set(plan.declarations.map((row) => row.def)),
  });
}

/**
 * The key a module's contribution is retained under: its plan input record, the module entered by
 * its path, NF id and import manifest. A field added to the record joins the key.
 */
function contributionKeyOf(input: ClientModulePlanInputV1): unknown {
  return { ...input, file: [input.file.path, input.file.nf.id, input.file.imports] };
}

const NO_PLANS: ClientModulePlansV1 = Object.freeze({ inputs: new Map(), plans: new Map() });

/**
 * One provider's retained module contributions, by module path. A contribution is a function of
 * its module's plan input record alone, so one derived under an equal key (`contributionKeyOf`) is
 * reused. A different key derives it again and replaces it; a module that leaves the project is
 * dropped.
 */
export class InterpretedClientContributionsV1 {
  private modules = new Map<
    string,
    Readonly<{ key: unknown; contribution: InterpretedClientModuleContributionV1 }>
  >();
  /** A complete compile's plans (`adoptPlans`), until the next transport reads them. */
  private planned = NO_PLANS;

  /**
   * Retain the module plans a complete compile built (`clientInputForRevision`'s `modulePlans`) in
   * place of the retained contributions: the next transport builds a module's contribution from
   * its plan when the module's record keys equal, and derives it otherwise.
   */
  adoptPlans(planned: ClientModulePlansV1): void {
    this.modules = new Map();
    this.planned = planned;
  }

  /** The contribution of each record in order; afterwards exactly these modules' are retained. */
  contributionsOf(
    inputs: Iterable<ClientModulePlanInputV1>,
  ): readonly InterpretedClientModuleContributionV1[] {
    const next = new Map<
      string,
      Readonly<{ key: unknown; contribution: InterpretedClientModuleContributionV1 }>
    >();
    for (const input of inputs) {
      const key = contributionKeyOf(input);
      const path = input.file.path;
      const retained = this.modules.get(path);
      const planned = this.planned.inputs.get(path);
      if (retained !== undefined && isDeepStrictEqual(retained.key, key)) {
        workCount("client-revision.interpreted-transport.contribution.reused");
        next.set(path, retained);
      } else if (planned !== undefined && isDeepStrictEqual(contributionKeyOf(planned), key)) {
        workCount("client-revision.interpreted-transport.contribution.reused");
        next.set(
          path,
          Object.freeze({
            key,
            contribution: interpretedClientModuleContributionV1(this.planned.plans.get(path)!),
          }),
        );
      } else {
        workCount("client-revision.interpreted-transport.contribution.derived");
        next.set(
          path,
          Object.freeze({
            key,
            contribution: interpretedClientModuleContributionV1(clientModulePlanV1(input)),
          }),
        );
      }
    }
    this.modules = next;
    this.planned = NO_PLANS;
    return [...next.values()].map((row) => row.contribution);
  }
}

export interface InterpretedClientTransportInputV1 {
  /** The complete project: every module, the server-only ones included. */
  readonly project: NormProject;
  /** The modules the compiled client omits: HTTP handler modules and what only they reach. */
  readonly serverOnlyPaths: readonly string[];
  readonly routing: RoutingConfigurationV1 | undefined;
  readonly authoredSiteRoster: AuthoredSiteRoster | undefined;
  /** The server attempt's admitted server references, verified there against this project. */
  readonly admittedServerReferences: AdmittedServerReferences;
  /** The admitted compile witness's query census. */
  readonly census: NativeRouterQueryCensusInput;
  /** The Router tree the server attempt derived and admitted. */
  readonly nativeRouterTree: NativeRouterTreeProjectionInput;
  /** The server attempt's admitted data operations. */
  readonly nativeSolidDataOperations: AdmittedNativeSolidDataOperationsArtifact;
  readonly nativeRouterActions: NativeRouterActionProjectionInput;
  /** The admitted server artifact's entity names: an entity statement leaves the client. */
  readonly admittedEntityNames: readonly string[];
  /** The library barrel table the complete compile projects the client modules through. */
  readonly barrels?: EmitRevisionInput["barrels"];
  /** The provider's retained contributions, reused where a module's record is unchanged. */
  readonly contributions?: InterpretedClientContributionsV1;
}

/**
 * Each client module's plan input record of one revision, from the server attempt's admitted rows:
 * what the transport's contributions are derived from. Runs the internal-partition import refusal
 * (KST_UNLOADABLE_IMPORT_SPECIFIER) over the client modules.
 */
export function interpretedClientPlanInputsV1(
  input: InterpretedClientTransportInputV1,
): ReadonlyMap<string, ClientModulePlanInputV1> {
  const clientProject = fileRouteClientProjectV1(
    input.project,
    input.routing,
    new Set(input.serverOnlyPaths),
  );
  for (const file of clientProject.files) refuseInternalPartitionImportsOfFileV1(file);
  // The complete compile's project, so a record equals the lane input's (`adoptPlans`).
  const project = clientCompiledProjectV1(clientProject, input.routing, input.barrels);
  const artifactReferences = input.nativeSolidDataOperations.operations.serverReferences;
  const references = clientServerReferencesV1({
    supplied: input.admittedServerReferences,
    artifactReferences,
    modulePaths: new Set(input.project.files.map((file) => file.path)),
  });
  const tree = input.nativeRouterTree;
  return clientModulePlanInputsV1({
    project,
    resolvedProjectSpecifiers: coldResolvedProjectSpecifiersV1(
      project,
      nativeRouteAuthoredRouterSlotV1(tree.emission.owner),
      false,
    ),
    routing: input.routing,
    admitted: references,
    census: input.census,
    managedActions: input.nativeRouterActions,
    nativeRouterTree: tree,
    queryReferences: tree.emission.queryReferences,
    admittedEntityNames: input.admittedEntityNames,
    querySourceKeys: querySourceKeysV1([...artifactReferences, ...(references?.references ?? [])]),
  });
}

/**
 * The interpreted client transport of one revision from the server attempt's admitted rows, with
 * no lane input. The caller has admitted the compile witness against `project` (KST_COMPILE_WITNESS_INVALID), so
 * every server row names the current source. The rows' own rosters are the server attempt's to
 * check; here run the per-module checks (`clientModulePlanV1`), the internal-partition import
 * refusal (KST_UNLOADABLE_IMPORT_SPECIFIER) and the Router preload owner check.
 */
export function interpretedClientTransportV1(
  input: InterpretedClientTransportInputV1,
): InterpretedClientTransportV1 {
  const contributions = (
    input.contributions ?? new InterpretedClientContributionsV1()
  ).contributionsOf(interpretedClientPlanInputsV1(input).values());
  const byPath = new Map(contributions.map((row) => [row.modulePath, row] as const));
  refuseUnplannedPreloadOwnersV1(
    input.nativeRouterTree.emission.preloadCalls,
    (path) => byPath.get(path)?.slots,
  );
  return Object.freeze({
    declarations: Object.freeze(contributions.flatMap((row) => row.declarations)),
    recordNames: new Map(
      contributions.flatMap((row) =>
        row.recordNames.length === 0 ? [] : [[row.modulePath, row.recordNames] as const],
      ),
    ),
    fileRemaps: new Map(
      contributions.flatMap((row) =>
        row.fileRemap.size === 0 ? [] : [[row.modulePath, row.fileRemap] as const],
      ),
    ),
    nativeServerIdentities: nativeServerIdentitiesV1(input.nativeSolidDataOperations.operations),
    ...(input.authoredSiteRoster === undefined
      ? {}
      : { authoredSiteRoster: input.authoredSiteRoster }),
    reads: interpretedQueryReadRowsV1(
      nativeActiveKeyDeliveryReadsV1(input.nativeSolidDataOperations),
      input.census.uses,
    ),
  });
}

/** The interpreted client transport a complete lane input carries (the cold image's). */
export function interpretedClientTransportOfLaneInputV1(
  input: EmitRevisionInput,
): InterpretedClientTransportV1 {
  const modules = new Map<
    string,
    {
      unit: InterpretedClientTransportDeclarationV1 | undefined;
      rows: InterpretedClientTransportDeclarationV1[];
    }
  >();
  const recordNames = new Map<string, readonly ClientModuleRecordNameV1[]>();
  for (const row of input.declarations) {
    const path = pathOfSlot(row.ownerAuthoredSlot ?? row.def);
    const scope = isModuleScopeSlot(row.def);
    if (scope) {
      const names = moduleScopeEmissionForDeclaration(row)?.recordNames ?? [];
      if (names.length > 0) recordNames.set(path, names);
    }
    const declaration = transportDeclarationOf(row);
    if (!carriesStub(declaration)) continue;
    const entry = modules.get(path) ?? { unit: undefined, rows: [] };
    if (scope) entry.unit = declaration;
    else entry.rows.push(declaration);
    modules.set(path, entry);
  }
  return Object.freeze({
    declarations: Object.freeze(
      [...modules.values()].flatMap(({ unit, rows }) => [
        ...(unit === undefined ? [] : [unit]),
        ...rows,
      ]),
    ),
    recordNames,
    fileRemaps: input.fileRemaps ?? new Map(),
    ...(input.nativeServerIdentities === undefined
      ? {}
      : { nativeServerIdentities: input.nativeServerIdentities }),
    ...(input.authoredSiteRoster === undefined
      ? {}
      : { authoredSiteRoster: input.authoredSiteRoster }),
    reads: interpretedQueryReadRowsV1(
      input.nativeActiveKeyDelivery?.reads ?? [],
      input.nativeRouterQueries?.uses ?? [],
    ),
  });
}

/**
 * The first field where two transports differ, or undefined when they are equal: the
 * differential check between an edit's transport and the lane input's.
 */
export function interpretedClientTransportDifferenceV1(
  left: InterpretedClientTransportV1,
  right: InterpretedClientTransportV1,
): string | undefined {
  const length = Math.max(left.declarations.length, right.declarations.length);
  for (let index = 0; index < length; index += 1) {
    if (!isDeepStrictEqual(left.declarations[index], right.declarations[index]))
      return `declarations[${index}] (${left.declarations[index]?.def ?? right.declarations[index]?.def})`;
  }
  const entries = <T>(map: ReadonlyMap<string, T>) =>
    [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (!isDeepStrictEqual(entries(left.recordNames), entries(right.recordNames)))
    return "recordNames";
  const remaps = (map: ReadonlyMap<string, ReadonlyMap<string, string>>) =>
    entries(map).map(([path, remap]) => [path, entries(remap)] as const);
  if (!isDeepStrictEqual(remaps(left.fileRemaps), remaps(right.fileRemaps))) return "fileRemaps";
  if (!isDeepStrictEqual(left.nativeServerIdentities, right.nativeServerIdentities))
    return "nativeServerIdentities";
  if (
    left.authoredSiteRoster !== right.authoredSiteRoster &&
    !isDeepStrictEqual(left.authoredSiteRoster, right.authoredSiteRoster)
  )
    return "authoredSiteRoster";
  if (!isDeepStrictEqual(entries(left.reads ?? new Map()), entries(right.reads ?? new Map())))
    return "reads";
  return undefined;
}
