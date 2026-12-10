/**
 * Complete native Solid data-operation assembly.
 *
 * Each producer remains disjoint: operation references, query references and
 * query records, Router route/read rows, and Router action candidates. This
 * module derives only the server export rows consumed by host execution, then
 * crosses the sole @karst/atlas complete-artifact boundary. Client
 * wrappers are compiler projections, not mirrored host export authority.
 */
import {
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  NativeSolidDataOperationsError,
  admitNativeSolidDataOperationsArtifact,
  nativeDirectiveBindingName,
  nativeSolidDataOperationsOf,
  type AdmittedNativeSolidDataOperationsArtifact,
  type NativeExportRosterRecord,
  type NativeRouteSourceAnchorV1,
  type NativeRouterOutput,
  type NativeRouterQueryRecord,
  type NativeServerReferenceRecord,
  type OptimisticMappingV1,
  type NativeSolidDataOperations,
} from "@karst/atlas";
import { sameValueV1 } from "./same-value";
import { workCount } from "@karst/crypto/work";
import { nativeRouteGeneratedEntrySlotV1 } from "@karst/nf-transform";
import {
  nativeDataModulePartsV1,
  retainNativeDataModulePartsV1,
  type NativeDataModulePartsV1,
} from "./native-data-module-parts";
import type { ServerAnalysisFrameV1 } from "./server-analysis-retention";

import type { NativeRouterActionProjection } from "./native-router-actions";
import type { NativeRouterQueryCensus } from "./native-router-query-census";
import type { NativeRouterRouteComponent, NativeRouterTreeProjection } from "./native-router-tree";

/**
 * Per route: the declaration Router renders, whether the route declares a search schema, and
 * whether the image's Router may run authored `matchFilters` for it.
 */
export interface NativeRouteLevelFactsV1 {
  readonly component: NativeRouterRouteComponent;
  readonly declaresSearch: boolean;
  readonly matchFilters: boolean;
  /** The module holding the route's authored route object; absent for a generated root. */
  readonly source?: string;
}
import type { NativeServerReferenceProjection } from "./native-server-references";

export interface AssembleNativeSolidDataOperationsInput {
  /** Complete server-reference plus Router-action operation-reference emission projection. */
  readonly operationReferences: NativeServerReferenceProjection;
  /** Exact query-transport reference projection. */
  readonly queryReferences: readonly NativeServerReferenceRecord[];
  /** Exact admitted query records and source emission plan. */
  readonly queryCensus: NativeRouterQueryCensus;
  /** Router tree route/read/active-view rows and query emission plan. */
  readonly routerTree: NativeRouterTreeProjection;
  /** Router-action candidate rows and action/inline-reference emission plan. */
  readonly routerActions: NativeRouterActionProjection;
  readonly optimisticMappings?: readonly OptimisticMappingV1[];
  readonly frame?: ServerAnalysisFrameV1;
}

function refuse(reason: "roster-disagreement", at: string): never {
  throw new NativeSolidDataOperationsError(reason, at);
}

function tuple(...parts: readonly string[]): string {
  return JSON.stringify(parts);
}

function serverExportRow(
  input: Readonly<{
    modulePath: string;
    exportName: string;
    projectionId: string;
  }>,
): NativeExportRosterRecord {
  return Object.freeze({
    modulePath: input.modulePath,
    exportName: input.exportName,
    side: "server",
    projectionId: input.projectionId,
  });
}

function sameQueryPlan(
  query: NativeRouterQueryRecord,
  plan: NativeRouterTreeProjection["emission"]["queryReferences"][number],
): boolean {
  return (
    query.queryId === plan.queryId &&
    query.queryVersion === plan.queryVersion &&
    query.sourceServerReferenceId === plan.sourceServerReferenceId &&
    query.modulePath === plan.modulePath &&
    query.exportName === plan.exportName &&
    query.declarationOccurrencePath === plan.declarationOccurrencePath &&
    query.routerKey === plan.routerKey
  );
}

/**
 * Project the compiler's ordered Router tree into the server Router output.
 * This is deliberately distinct from the flat ReleaseImage route sidecar:
 * the host matches only this emitted child ordering and path contract.
 */
function serverRouterOutput(projection: NativeRouterTreeProjection): NativeRouterOutput {
  const preloadSitesByRoute = new Map<string, string[]>();
  for (const read of projection.routePreloadRoster) {
    if (read.ownerRouteIds.length !== 1) {
      refuse("roster-disagreement", `preload-owner:${read.queryUseSiteId}`);
    }
    const routeId = read.ownerRouteIds[0]!;
    const rows = preloadSitesByRoute.get(routeId) ?? [];
    rows.push(read.queryUseSiteId);
    preloadSitesByRoute.set(routeId, rows);
  }
  const routes: NativeRouterOutput["routes"][number][] = [];
  const visit = (route: NativeRouterTreeProjection["tree"]["root"]): void => {
    routes.push(
      Object.freeze({
        routeId: route.routeId,
        pathContract: route.pathContract,
        children: Object.freeze(route.children.map((child) => child.routeId)),
        preloadQueryUseSiteIds: Object.freeze(
          [...(preloadSitesByRoute.get(route.routeId) ?? [])].sort(),
        ),
        ...(route.record === undefined ? {} : { record: route.record }),
        ...(route.list === undefined ? {} : { list: route.list }),
      }),
    );
    for (const child of route.children) visit(child);
  };
  visit(projection.tree.root);
  return Object.freeze({
    rootRouteId: projection.tree.root.routeId,
    routes: Object.freeze(routes),
  });
}

/**
 * The artifact a frame's retention assembled last, with the producer rows it read and its rows by
 * owning module.
 */
interface RetainedNativeDataV1 {
  readonly rows: Omit<AssembleNativeSolidDataOperationsInput, "frame">;
  readonly artifact: AdmittedNativeSolidDataOperationsArtifact;
  readonly modules: NativeDataModulePartsV1;
}

const RETAINED_NATIVE_DATA = "native-solid-data-operations";

/**
 * Assemble, admit, and encode the only complete native Solid data artifact. With a frame, the
 * artifact the frame's retention assembled last is reused while every producer row is equal: the
 * artifact is a function of them alone. Its module parts stay retained, as an assembly keeps them.
 */
export function assembleNativeSolidDataOperations(
  input: AssembleNativeSolidDataOperationsInput,
): AdmittedNativeSolidDataOperationsArtifact {
  const frame = input.frame;
  if (frame === undefined) return assembleNativeSolidDataOperationsV1(input).artifact;
  const { frame: _frame, ...rows } = input;
  const retained = frame.shared<RetainedNativeDataV1>(RETAINED_NATIVE_DATA);
  if (retained !== undefined && sameValueV1(retained.rows, rows)) {
    workCount("service.native-solid-data-operations.reused");
    retainNativeDataModulePartsV1(frame, retained.modules);
    return retained.artifact;
  }
  workCount("service.native-solid-data-operations.assembled");
  const { artifact, modules } = assembleNativeSolidDataOperationsV1(input);
  const operations = nativeSolidDataOperationsOf(artifact);
  frame.share<RetainedNativeDataV1>(
    RETAINED_NATIVE_DATA,
    Object.freeze({ rows: Object.freeze(rows), artifact, modules }),
    4096 +
      256 *
        (operations.serverReferences.length +
          operations.queries.length +
          operations.reads.length +
          operations.routes.length +
          operations.exports.length),
  );
  return artifact;
}

function assembleNativeSolidDataOperationsV1(input: AssembleNativeSolidDataOperationsInput): {
  readonly artifact: AdmittedNativeSolidDataOperationsArtifact;
  readonly modules: NativeDataModulePartsV1;
} {
  if (
    input.operationReferences === undefined ||
    input.queryReferences === undefined ||
    input.queryCensus === undefined ||
    input.routerTree === undefined ||
    input.routerActions === undefined
  ) {
    return refuse("roster-disagreement", "native-solid-data-producers");
  }

  const operationReferences = input.operationReferences.references;
  if (operationReferences.some((row) => row.transport !== "operation")) {
    refuse("roster-disagreement", "operationReferences.transport");
  }
  if (input.queryReferences.some((row) => row.transport !== "query")) {
    refuse("roster-disagreement", "queryReferences.transport");
  }

  const references = [...operationReferences, ...input.queryReferences];
  const referencesById = new Map(references.map((row) => [row.serverReferenceId, row] as const));
  if (referencesById.size !== references.length) {
    refuse("roster-disagreement", "serverReferences");
  }

  const bindingCounts = new Map<string, number>();
  const bindingCoordinates = new Set<string>();
  for (const binding of input.operationReferences.bindings) {
    const reference = referencesById.get(binding.serverReferenceId);
    if (reference === undefined || reference.transport !== "operation") {
      refuse("roster-disagreement", `operation-binding:${binding.serverReferenceId}:reference`);
    }
    if (
      binding.modulePath !== reference.modulePath ||
      binding.exportName !== reference.exportName
    ) {
      refuse("roster-disagreement", `operation-binding:${binding.serverReferenceId}:coordinate`);
    }
    const coordinate = tuple(binding.modulePath, binding.exportName);
    if (bindingCoordinates.has(coordinate)) {
      refuse("roster-disagreement", `operation-binding:${binding.serverReferenceId}:duplicate`);
    }
    bindingCoordinates.add(coordinate);
    bindingCounts.set(
      binding.serverReferenceId,
      (bindingCounts.get(binding.serverReferenceId) ?? 0) + 1,
    );
  }
  for (const reference of operationReferences) {
    if (bindingCounts.get(reference.serverReferenceId) !== 1) {
      refuse("roster-disagreement", `operation-binding:${reference.serverReferenceId}:count`);
    }
  }

  const rootsByAction = new Map(
    input.routerActions.roots.map((root) => [root.actionProjectionId, root] as const),
  );
  const rootIds = new Set(input.routerActions.roots.map((root) => root.actionRootId));
  if (
    rootsByAction.size !== input.routerActions.roots.length ||
    rootIds.size !== input.routerActions.roots.length ||
    input.routerActions.roots.length !== input.routerActions.actions.length
  ) {
    refuse("roster-disagreement", "action-root-roster");
  }
  for (const action of input.routerActions.actions) {
    const root = rootsByAction.get(action.actionProjectionId);
    const reference = referencesById.get(action.serverReferenceId);
    if (
      root === undefined ||
      action.declarationSiteId !== root.declarationId ||
      root.serverReferenceId !== action.serverReferenceId ||
      reference === undefined ||
      reference.transport !== "operation" ||
      root.sourceDeclarationId !== reference.declarationId
    ) {
      refuse("roster-disagreement", `action-root:${action.actionProjectionId}`);
    }
    if (root.sourceKind === "inline") {
      // The generated reference lives in the module declaring the inline source, which the
      // action's emission plan names: the action's own module or, through an import, another.
      const sourceFacts = input.routerActions.emission.filter(
        (row) => row.kind === "server-reference" && row.projectionId === root.serverReferenceId,
      );
      if (
        root.inlineReferenceExportName === undefined ||
        root.inlineReferenceExportName !== reference.exportName ||
        sourceFacts.length !== 1 ||
        sourceFacts[0]!.side !== "server" ||
        sourceFacts[0]!.modulePath !== reference.modulePath ||
        sourceFacts[0]!.exportName !== reference.exportName
      ) {
        refuse("roster-disagreement", `action-root:${action.actionProjectionId}:inline-reference`);
      }
    } else if (root.inlineReferenceExportName !== undefined) {
      refuse("roster-disagreement", `action-root:${action.actionProjectionId}:named-reference`);
    }
  }

  const exports: NativeExportRosterRecord[] = [];
  for (const reference of operationReferences) {
    const bindingMatches = input.operationReferences.bindings.filter(
      (row) =>
        row.serverReferenceId === reference.serverReferenceId &&
        row.modulePath === reference.modulePath &&
        row.exportName === reference.exportName,
    );
    if (bindingMatches.length !== 1) {
      refuse("roster-disagreement", `operation-reference:${reference.serverReferenceId}`);
    }
    exports.push(
      serverExportRow({
        modulePath: bindingMatches[0]!.modulePath,
        exportName: bindingMatches[0]!.exportName,
        projectionId: reference.serverReferenceId,
      }),
    );
  }

  const querySources = new Map(
    input.queryCensus.sources.map((row) => [row.serverReferenceId, row] as const),
  );
  if (
    querySources.size !== input.queryCensus.sources.length ||
    querySources.size > input.queryReferences.length
  ) {
    refuse("roster-disagreement", "query-reference-roster");
  }
  for (const sourceId of querySources.keys()) {
    if (!input.queryReferences.some((reference) => reference.serverReferenceId === sourceId)) {
      refuse("roster-disagreement", `query-reference:${sourceId}`);
    }
  }
  for (const reference of input.queryReferences) {
    const source = querySources.get(reference.serverReferenceId);
    if (source === undefined) {
      if (reference.exportName !== nativeDirectiveBindingName(reference.callableId)) {
        refuse("roster-disagreement", `query-reference:${reference.serverReferenceId}`);
      }
      exports.push(
        serverExportRow({
          modulePath: reference.modulePath,
          exportName: reference.exportName,
          projectionId: reference.serverReferenceId,
        }),
      );
      continue;
    }
    if (source.modulePath !== reference.modulePath || source.exportName !== reference.exportName) {
      refuse("roster-disagreement", `query-reference:${reference.serverReferenceId}`);
    }
    exports.push(
      serverExportRow({
        modulePath: source.modulePath,
        exportName: source.exportName,
        projectionId: reference.serverReferenceId,
      }),
    );
  }

  const queryPlans = new Map(
    input.routerTree.emission.queryReferences.map((row) => [row.queryId, row] as const),
  );
  if (
    queryPlans.size !== input.routerTree.emission.queryReferences.length ||
    queryPlans.size !== input.queryCensus.queries.length
  ) {
    refuse("roster-disagreement", "query-projection-roster");
  }
  for (const query of input.queryCensus.queries) {
    const plan = queryPlans.get(query.queryId);
    if (plan === undefined || !sameQueryPlan(query, plan)) {
      refuse("roster-disagreement", `query:${query.queryId}`);
    }
    // A component-scoped query is a component local: the server module exports no binding for it.
    if (query.declarationOccurrencePath !== undefined) continue;
    exports.push(
      serverExportRow({
        modulePath: plan.modulePath,
        exportName: plan.exportName,
        projectionId: query.queryId,
      }),
    );
  }

  const actionIds = new Set(input.routerActions.actions.map((row) => row.actionProjectionId));
  if (actionIds.size !== input.routerActions.actions.length) {
    refuse("roster-disagreement", "action-roster");
  }

  const exportCoordinates = new Map<string, NativeExportRosterRecord>();
  for (const row of exports) {
    const key = tuple(row.side, row.modulePath, row.exportName);
    const prior = exportCoordinates.get(key);
    if (prior !== undefined) {
      const left = referencesById.get(prior.projectionId);
      const right = referencesById.get(row.projectionId);
      if (
        row.side !== "server" ||
        left === undefined ||
        right === undefined ||
        left.transport === right.transport ||
        left.callableId !== right.callableId ||
        left.declarationId !== right.declarationId ||
        left.callableVersion !== right.callableVersion ||
        left.modulePath !== row.modulePath ||
        right.modulePath !== row.modulePath ||
        left.exportName !== row.exportName ||
        right.exportName !== row.exportName
      ) {
        refuse("roster-disagreement", `duplicate-export:${key}`);
      }
    }
    exportCoordinates.set(key, row);
  }

  const operations: NativeSolidDataOperations = {
    revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
    serverReferences: references,
    queries: input.queryCensus.queries,
    actions: input.routerActions.actions,
    ...(input.optimisticMappings?.length ? { optimisticMappings: input.optimisticMappings } : {}),
    router: serverRouterOutput(input.routerTree),
    routes: input.routerTree.routes,
    reads: input.routerTree.reads,
    activeView: input.routerTree.activeView,
    exports,
  };
  const routeOwners = new Map<string, string>();
  // A file route belongs to its page module; the root outlet to the generated manifest.
  const fileOf = new Map(
    (input.routerTree.emission.filePages?.structure.routes ?? []).map((row) => [
      row.routeId,
      row.file,
    ]),
  );
  const routeOwner = (route: NativeRouterTreeProjection["tree"]["root"]): void => {
    routeOwners.set(
      route.routeId,
      fileOf.get(route.routeId) ??
        route.source?.path ??
        nativeRouteGeneratedEntrySlotV1(input.routerTree.emission.owner)?.split("#")[0] ??
        "",
    );
    for (const child of route.children) routeOwner(child);
  };
  routeOwner(input.routerTree.tree.root);
  const parts = nativeDataModulePartsV1({
    operations,
    frame: input.frame,
    routeOwners,
    actionOwners: new Map(
      input.routerActions.roots.map((root) => [root.actionProjectionId, root.modulePath]),
    ),
    readOwners: new Map(
      input.routerTree.emission.preloadCalls.map((row) => [row.queryUseSiteId, row.sourceUse.path]),
    ),
  });
  const artifact = admitNativeSolidDataOperationsArtifact(parts.operations, parts.ownerOf);
  const modules = parts.retain(artifact);
  const components = new Map<string, NativeRouteLevelFactsV1>();
  const visit = (route: NativeRouterTreeProjection["tree"]["root"]): void => {
    components.set(
      route.routeId,
      Object.freeze({
        component: route.component,
        declaresSearch: route.declaresSearch,
        matchFilters: route.matchFilters,
        ...(route.source === null ? {} : { source: route.source.path }),
      }),
    );
    for (const child of route.children) visit(child);
  };
  visit(input.routerTree.tree.root);
  ROUTE_COMPONENTS.set(artifact, components);
  const owner = input.routerTree.emission.owner;
  if (owner.kind === "declaration") ROUTER_CALLS.set(artifact, owner.call);
  return { artifact, modules };
}

/** The `createRouter` call of the authored table this artifact's Router tree was assembled from. */
const ROUTER_CALLS = new WeakMap<
  AdmittedNativeSolidDataOperationsArtifact,
  NativeRouteSourceAnchorV1
>();

/**
 * The authored `createRouter({ routes })` call whose table this artifact's Router tree holds
 * (module path and NF occurrence); undefined for file pages, a generated root or another origin.
 */
export function nativeRouterTableCallV1(artifact: AdmittedNativeSolidDataOperationsArtifact) {
  return ROUTER_CALLS.get(artifact);
}

/**
 * Route level column (component, search schema, matchFilters) of the exact Router tree this artifact was assembled from. Both cold and
 * affected-owner preparation obtain native data only through `assembleNativeSolidDataOperations`;
 * an artifact from any other origin has none, and its UI plan must be prepared cold.
 */
const ROUTE_COMPONENTS = new WeakMap<
  AdmittedNativeSolidDataOperationsArtifact,
  ReadonlyMap<string, NativeRouteLevelFactsV1>
>();

export function nativeRouteLevelFactsV1(
  artifact: AdmittedNativeSolidDataOperationsArtifact,
): ReadonlyMap<string, NativeRouteLevelFactsV1> | undefined {
  return ROUTE_COMPONENTS.get(artifact);
}
