/** The only source-to-emission join for the UI plan. Preparation alone is never executable. */
import { canonicalBytewiseCompare } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import {
  admitUiPlanV1,
  authoredSiteRefKey,
  authoredSiteRoster,
  nativeSolidDataOperationsOf,
  nativeSolidDataOperationsEntryBytesOf,
  nativeSolidDataOperationsEntryDigestV1,
  resolveAuthoredSiteAddress,
  UiPlanError,
  validateAuthoredSiteRoster,
  type AdmittedNativeSolidDataOperationsArtifact,
  type AuthoredDeclarationRef,
  type AuthoredSiteRef,
  type AuthoredSiteRoster,
  type UiModuleV1,
  type NativeRouterOutput,
  type UiOccurrenceV1,
  type UiPlanV1,
  type UiRegionV1,
  type UiRouteV1,
  type UiSiteV1,
  type UiSlotV1,
  uiLevelledRouteChainV1,
  uiRouteParamsV1,
} from "@karst/atlas";
import {
  ClientAnalysisRestoreRejectedError,
  clientRevisionEmissionOriginV1,
  emittedModuleMatchesHashV1,
  nativeUiServerEmissionV1,
  type ClientRestoreGuardV1,
  type ClientUiBrowserEmissionV1,
  type EmittedModule,
  type NativeUiServerEmissionV1,
} from "@karst/client-compiler/session-compile";
import { nativeRouteLevelFactsV1 } from "./native-solid-data-artifact";
import {
  createProjectAnalysisCacheOwnerV1,
  type ProjectAnalysisCacheOwnerV1,
} from "./project-analysis-cache";
import {
  clientRoutePlacementV1,
  uiPlacementOriginV1,
  type PreparedUiCrossingV1,
  type PreparedUiDeclarationV1,
  type PreparedUiPlacementV1,
} from "./ui-placement-projection";

const UI_SERVER_ENTRY = "uiModules/main.js";
const UI_RUNTIME_ENTRY = "uiModules/runtime.js";
export interface EmittedUiPlanV1 {
  readonly plan: UiPlanV1;
  readonly sourceRoster: AuthoredSiteRoster;
  readonly serverModules: Readonly<Record<string, string>>;
  /** Exact selected browser bytes carried into the server artifact image. */
  readonly browserModules: readonly EmittedModule[];
}
const EMISSIONS = new WeakSet<EmittedUiPlanV1>();
export function emittedUiPlanV1(value: EmittedUiPlanV1): EmittedUiPlanV1 {
  if (!EMISSIONS.has(value)) throw new UiPlanError("reference", "compiler-plan-origin");
  return value;
}
const decoder = new TextDecoder("utf-8", { fatal: true });
const key = authoredSiteRefKey;
const slot = (ref: AuthoredDeclarationRef): string =>
  ref.scope === "module"
    ? `${ref.modulePath}#${ref.localName}`
    : `${ref.modulePath}#${ref.componentName}.${ref.localName}`;
const modulePathOf = (ref: AuthoredSiteRef): string =>
  ref.container.kind === "module" ? ref.container.modulePath : ref.container.declaration.modulePath;

/** The compiler owns module coordinates; the gate binds those coordinates to emitted bytes. */
function moduleEntry(
  module: EmittedModule,
  entryKey: string,
  side: UiModuleV1["side"],
): UiModuleV1 {
  if (!emittedModuleMatchesHashV1(module)) throw new UiPlanError("reference", entryKey);
  return Object.freeze({ entryKey, digest: module.hash, side });
}

/**
 * Route facts: bind each native route to its component's placement, Router-derived params, its
 * search schema flag and the slots/regions its server render closure owns. Topology stays in the
 * native Router output; these rows are image-sealed through the plan entry bytes.
 */
function uiRoutesV1(input: {
  readonly preparation: PreparedUiPlacementV1;
  readonly native: ReturnType<typeof nativeSolidDataOperationsOf>;
  readonly nativeData: AdmittedNativeSolidDataOperationsArtifact;
  readonly regionSites: readonly AuthoredSiteRef[];
}): readonly UiRouteV1[] {
  const levels = nativeRouteLevelFactsV1(input.nativeData);
  if (levels === undefined) throw new UiPlanError("reference", "route-components");
  const params = uiRouteParamsV1(input.native.router.routes);
  const declarations = new Map(
    input.preparation.declarations.map((row) => [slot(row.declaration), row]),
  );
  // Crossings by parent slot and region sites by declaration slot, each with its list position:
  // a route's closure reads only its own rows, which keep their list order.
  const crossingsByParent = new Map<string, { index: number; child: string }[]>();
  input.preparation.crossings.forEach((crossing, index) => {
    const parent = slot(crossing.parent);
    const rows = crossingsByParent.get(parent) ?? [];
    rows.push({ index, child: slot(crossing.child) });
    crossingsByParent.set(parent, rows);
  });
  const regionsByDeclaration = new Map<string, number[]>();
  input.regionSites.forEach((site, index) => {
    if (site.container.kind !== "declaration") return;
    const key = slot(site.container.declaration);
    const rows = regionsByDeclaration.get(key) ?? [];
    rows.push(index);
    regionsByDeclaration.set(key, rows);
  });
  return input.native.routes.map((route): UiRouteV1 => {
    const level = levels.get(route.routeId);
    const names = params.get(route.routeId);
    if (level === undefined || names === undefined)
      throw new UiPlanError("reference", "route-components");
    const component = level.component;
    const declaration =
      component.kind === "declaration" ? declarations.get(component.slot) : undefined;
    const base = {
      routeId: route.routeId,
      params: names,
      search: level.declaresSearch,
      ...(level.matchFilters ? { matchFilters: true as const } : {}),
    };
    if (declaration === undefined) {
      return {
        ...base,
        component: null,
        render: component.kind === "none" ? "outlet" : "unbound",
        slots: [],
        regions: [],
      };
    }
    if (declaration.placement === "client") {
      return { ...base, component: declaration.site, render: "client", slots: [], regions: [] };
    }
    // Server render closure: server declarations reached through JSX, never through a child outlet.
    const closure = new Set([slot(declaration.declaration)]);
    for (const parent of closure) {
      for (const { child } of crossingsByParent.get(parent) ?? []) {
        if (declarations.get(child)?.placement === "server") closure.add(child);
      }
    }
    const slotRows: number[] = [];
    const regionRows: number[] = [];
    for (const parent of closure) {
      for (const { index, child } of crossingsByParent.get(parent) ?? []) {
        if (declarations.get(child)?.placement === "client") slotRows.push(index);
      }
      regionRows.push(...(regionsByDeclaration.get(parent) ?? []));
    }
    const slots = slotRows
      .sort((left, right) => left - right)
      .map((index) => input.preparation.crossings[index]!.site);
    const regions = regionRows
      .sort((left, right) => left - right)
      .map((index) => input.regionSites[index]!);
    // Router location state the level's args do not carry: it renders again on every URL change.
    // A Router call anywhere in its server closure; route props only on its own component, whose
    // `params` are Router's params merged over the whole matched chain (child params included).
    const location =
      [...closure].some(
        (name) =>
          declarations.get(name)?.evidence.some((item) => item.reason === "router-location") ===
          true,
      ) ||
      declaration.evidence.some(
        (item) =>
          item.reason === "route-props" &&
          !(item.name.startsWith("params.") && names.includes(item.name.slice("params.".length))),
      );
    return {
      ...base,
      ...(location ? { location: true as const } : {}),
      component: declaration.site,
      render: "server",
      slots,
      regions,
    };
  });
}

/**
 * Leaf routes whose chain must hydrate a route body outside a levelled document. The Router
 * renders a route body from its route table, not from a JSX site, so no Frame slot addresses it:
 * a `client` or `unbound` level (a client-placed component; an inline, arrow-const or unresolved
 * one) is live only as a client level of a levelled chain (`uiLevelledRouteChainV1`) or under
 * a whole-page client root. Only leaves are matched documents; a layout's own chain is not.
 */
function unlevelledHydratedRouteLeavesV1(
  plan: Pick<UiPlanV1, "routes" | "routeChrome">,
  router: NativeRouterOutput,
): readonly string[] {
  const rows = new Map((plan.routes ?? []).map((route) => [route.routeId, route]));
  const parent = new Map<string, string>();
  for (const route of router.routes)
    for (const child of route.children) parent.set(child, route.routeId);
  return router.routes
    .filter((leaf) => {
      if (leaf.children.length !== 0) return false;
      let hydrated = false;
      for (
        let id: string | undefined = leaf.routeId, depth = 0;
        id !== undefined && depth <= router.routes.length;
        id = parent.get(id), depth += 1
      ) {
        const render = rows.get(id)?.render;
        if (render === "client" || render === "unbound") hydrated = true;
      }
      return hydrated && uiLevelledRouteChainV1(plan, router, leaf.routeId) === null;
    })
    .map((leaf) => leaf.routeId);
}

/**
 * Whether a plan sealed from `placement` carries `routeChrome` (`[HUMAN]` Q10): an authored Router
 * is rendered, and not as the whole pass-through render of a server component nothing else renders
 * (the entry) with only levelled options. Route levels would drop the chrome or the options, so
 * its documents keep one root Frame.
 */
export function uiRouteChromeV1(placement: PreparedUiPlacementV1): boolean {
  const router = placement.router;
  if (router === null) return false;
  const root = router.passThrough;
  return (
    root === null ||
    placement.declarations.find((row) => slot(row.declaration) === slot(root))?.placement !==
      "server"
  );
}

/**
 * The placement a UI plan is sealed from. When some leaf route must hydrate a route body that no
 * levelled chain renders (all-client or single-level chains, an `unbound` level, or any page of
 * a project with `routeChrome` or whose routes are not streamable), every component becomes
 * client (`client-route`) and the document is one hydrated whole-page root. A levelled chain
 * keeps its server levels.
 */
export function routeHydratedPlacementV1(
  preparation: PreparedUiPlacementV1,
  nativeData: AdmittedNativeSolidDataOperationsArtifact,
): PreparedUiPlacementV1 {
  const native = nativeSolidDataOperationsOf(nativeData);
  // Level render only: region ownership does not decide it.
  const routes = uiRoutesV1({ preparation, native, nativeData, regionSites: [] });
  const routeChrome = uiRouteChromeV1(preparation);
  return unlevelledHydratedRouteLeavesV1(
    { routes, ...(routeChrome ? { routeChrome: true as const } : {}) },
    native.router,
  ).length === 0
    ? preparation
    : clientRoutePlacementV1(preparation);
}

/**
 * A route body that must hydrate, in neither a levelled chain nor a whole-page client root, would
 * be served as unhydrated server HTML: refuse the plan (KST_UI_PLAN_INVALID) instead.
 */
export function refuseUnhydratedRouteBodyV1(
  plan: Pick<UiPlanV1, "entry" | "routes">,
  router: NativeRouterOutput,
): void {
  if (plan.entry.client === null && unlevelledHydratedRouteLeavesV1(plan, router).length > 0) {
    throw new UiPlanError("reference", "route-body-unhydrated");
  }
}

type ServerChunk = NativeUiServerEmissionV1["chunks"][number];
type BrowserOccurrence = ReturnType<
  typeof clientRevisionEmissionOriginV1
>["authoredOccurrences"][number];
type UiSitePieceRowV1 = Omit<UiSiteV1, "client"> & { readonly clientSlot: string | null };

/**
 * One source module's share of a sealed plan. Its rows hold roster-independent site refs and no
 * browser entry key, so the seal binds the plan's `sourceRosterId` and browser entry once.
 */
interface UiOwnerPieceV1 {
  readonly sites: readonly UiSitePieceRowV1[];
  readonly slots: readonly UiSlotV1[];
  readonly regions: readonly UiRegionV1[];
}

/**
 * The complete input of one owner piece. `chunks` is the owner's retained native SSR output (its
 * site tokens and occurrence kinds), compared by identity; `facts` serializes every other input:
 * placement, crossings, query reads, browser selection and occurrences, and region ancestry.
 */
interface UiOwnerPieceInputV1 {
  readonly path: string;
  readonly chunks: readonly ServerChunk[];
  readonly declarations: readonly PreparedUiDeclarationV1[];
  readonly crossings: readonly Readonly<{
    crossing: PreparedUiCrossingV1;
    parent: PreparedUiDeclarationV1;
    child: PreparedUiDeclarationV1;
  }>[];
  readonly regions: readonly Readonly<{
    site: AuthoredSiteRef;
    kind: UiRegionV1["kind"];
    parent: AuthoredSiteRef | null;
    errorOwner: AuthoredSiteRef | null;
  }>[];
  readonly occurrences: readonly BrowserOccurrence[];
  readonly clientSlots: ReadonlySet<string>;
  readonly reads: ReadonlyMap<string, readonly string[]>;
  readonly facts: string;
}

interface RetainedUiOwnerPieceV1 {
  readonly facts: string;
  readonly piece: UiOwnerPieceV1;
}

/**
 * Owner pieces retained across seals of one project. A piece is keyed by
 * its owner's retained SSR output (`NativeUiServerEmissionV1.ownerChunks`), so it lives no longer
 * than that owner and sibling candidates of one predecessor share it; it is reused only when its
 * remaining input (`facts`) is also equal. Each piece is byte-accounted in the project analysis
 * cache and evictable; eviction only causes a reseal. Pieces live in memory: a restart restores
 * them from the analysis snapshot under its guard, and without a stored piece the first seal
 * reseals its owner (`service.ui-seal.owner-pieces.cold`).
 */
export interface UiOwnerPieceStoreV1 {
  readonly get: (chunks: readonly ServerChunk[]) => RetainedUiOwnerPieceV1 | undefined;
  readonly set: (
    chunks: readonly ServerChunk[],
    retained: RetainedUiOwnerPieceV1,
    bytes: number,
  ) => void;
}

export function createUiOwnerPieceStoreV1(
  cache: ProjectAnalysisCacheOwnerV1 = createProjectAnalysisCacheOwnerV1(),
): UiOwnerPieceStoreV1 {
  const pieces = new WeakMap<
    readonly ServerChunk[],
    Readonly<{ key: string; retained: RetainedUiOwnerPieceV1 }>
  >();
  // A released owner's piece leaves the cache ledger with it.
  const released = new FinalizationRegistry<string>((key) => cache.release(key));
  let next = 0;
  return Object.freeze({
    get: (chunks: readonly ServerChunk[]) => {
      const entry = pieces.get(chunks);
      if (entry !== undefined) cache.touch(entry.key);
      return entry?.retained;
    },
    set: (chunks: readonly ServerChunk[], retained: RetainedUiOwnerPieceV1, bytes: number) => {
      const prior = pieces.get(chunks);
      const key = prior?.key ?? `ui-owner-piece\0${next++}`;
      if (prior === undefined) released.register(chunks, key);
      pieces.set(chunks, Object.freeze({ key, retained }));
      const owner = new WeakRef(chunks);
      cache.retain({
        key,
        class: "decoded",
        bytes,
        evict: () => {
          const current = owner.deref();
          if (current !== undefined && pieces.get(current)?.retained === retained)
            pieces.delete(current);
        },
      });
    },
  });
}

/** Compute one owner's plan rows from exactly its piece input. */
function uiOwnerPieceV1(input: UiOwnerPieceInputV1): UiOwnerPieceV1 {
  const tokens = new Map<string, ServerChunk["authoredSiteBindings"][number][]>();
  const kinds = new Map<string, NonNullable<ServerChunk["siteTree"]>[number]["kind"]>();
  for (const chunk of input.chunks) {
    for (const token of chunk.authoredSiteBindings) {
      // Every token of a ref lies in the owner of the ref's module, where the ref's piece looks it
      // up, so "exactly one token" per owner is exactly one across all owners.
      if (modulePathOf(token.ref) !== input.path)
        throw new UiPlanError("reference", "server-occurrence");
      const rows = tokens.get(key(token.ref));
      if (rows === undefined) tokens.set(key(token.ref), [token]);
      else rows.push(token);
    }
    const flatten = (
      nodes: NonNullable<typeof chunk.siteTree>,
    ): NonNullable<typeof chunk.siteTree> =>
      nodes.flatMap((node) => [node, ...flatten(node.children)]);
    for (const node of flatten(chunk.siteTree ?? []))
      kinds.set(`${chunk.slot}:${node.siteId}`, node.kind);
  }
  const browser = new Map<string, BrowserOccurrence[]>();
  for (const row of input.occurrences) {
    const rows = browser.get(key(row.ref));
    if (rows === undefined) browser.set(key(row.ref), [row]);
    else rows.push(row);
  }
  const occurrence = (ref: AuthoredSiteRef): UiOccurrenceV1 => {
    const matches = tokens.get(key(ref)) ?? [];
    if (matches.length !== 1) throw new UiPlanError("reference", "server-occurrence");
    const token = matches[0]!;
    const kind = kinds.get(`${token.declarationSlot}:${token.siteId}`);
    if (kind === undefined) throw new UiPlanError("reference", "server-occurrence-kind");
    const counterparts = (browser.get(key(ref)) ?? []).filter(
      (row) =>
        row.contentId === token.contentId &&
        row.declarationSlot === token.declarationSlot &&
        row.siteId === token.siteId,
    );
    if (counterparts.length > 1 || (counterparts.length === 1 && counterparts[0]!.kind !== kind)) {
      throw new UiPlanError("reference", "browser-occurrence");
    }
    return Object.freeze({
      entryKey: UI_SERVER_ENTRY,
      declarationSlot: token.declarationSlot,
      siteId: token.siteId,
      kind,
    });
  };
  const sites = input.declarations.map((row): UiSitePieceRowV1 => {
    const declarationSlot = slot(row.declaration);
    const client = input.clientSlots.has(declarationSlot);
    return Object.freeze({
      site: row.site,
      placement: row.placement,
      initial: row.initial,
      server:
        row.initial === "client-only"
          ? null
          : Object.freeze({ entryKey: UI_SERVER_ENTRY, exportName: "default", declarationSlot }),
      clientSlot: client ? declarationSlot : null,
      queryUseSiteIds: input.reads.get(declarationSlot) ?? [],
      reasons: [...new Set([...row.reasons, ...row.evidence.map((evidence) => evidence.reason)])],
      errorOwner: null,
      recovery: client && row.initial === "ssr" ? "native-client" : "authored-error",
    });
  });
  const slots = input.crossings.map(({ crossing, parent, child }): UiSlotV1 => {
    if (crossing.inputs === null) throw new UiPlanError("reference", "unproved-input-contract");
    return Object.freeze({
      site: crossing.site,
      parent: parent.site,
      component: child.site,
      occurrence: occurrence(crossing.site),
      inputs: crossing.inputs.map((item) => Object.freeze({ name: item.name, channel: item.kind })),
      key: crossing.key,
      ...(crossing.entityKey === undefined ? {} : { entityKey: crossing.entityKey }),
    });
  });
  const regions = input.regions.map((row): UiRegionV1 =>
    Object.freeze({
      site: row.site,
      kind: row.kind,
      parent: row.parent,
      occurrence: occurrence(row.site),
      errorOwner: row.errorOwner,
    }),
  );
  return Object.freeze({
    sites: Object.freeze(sites),
    slots: Object.freeze(slots),
    regions: Object.freeze(regions),
  });
}

/**
 * Restart snapshot owner pieces of one accepted UI plan, by source path. Every field of a piece
 * joins the plan the UI artifact encodes, so a wrong row changes the server artifact id that names
 * that UI artifact, or plan admission refuses it. Plan rows are sorted by site, so the plan does
 * not record which piece held a row: the seal requires a piece's rows to be its owner's.
 */
export type UiOwnerPieceRestoreV1 = ReadonlyMap<string, UiOwnerPieceV1>;

/** Decode stored `[path, piece]` rows into frozen pieces; a malformed row throws. */
export function restoreUiOwnerPiecesV1(
  rows: readonly (readonly [path: string, piece: unknown])[],
): UiOwnerPieceRestoreV1 {
  const freeze = <T>(value: T): T => {
    if (typeof value === "object" && value !== null) {
      for (const child of Object.values(value)) freeze(child);
      Object.freeze(value);
    }
    return value;
  };
  const restored = new Map<string, UiOwnerPieceV1>();
  for (const [path, piece] of rows) {
    const value = piece as Partial<UiOwnerPieceV1> | null;
    if (
      restored.has(path) ||
      !Array.isArray(value?.sites) ||
      !Array.isArray(value.slots) ||
      !Array.isArray(value.regions)
    ) {
      throw new TypeError("stored UI owner piece has another shape");
    }
    restored.set(path, freeze(value as UiOwnerPieceV1));
  }
  return restored;
}

/** The owner paths of each sealed plan, in order, and their pieces, for the restart snapshot. */
const EMITTED_OWNER_PIECES = new WeakMap<
  EmittedUiPlanV1,
  Readonly<{ paths: readonly string[]; pieces: readonly UiOwnerPieceV1[] }>
>();
/** Each piece's snapshot row, kept by object so an unchanged owner's row keeps its page. */
const OWNER_PIECE_ROWS = new WeakMap<UiOwnerPieceV1, readonly [string, UiOwnerPieceV1]>();

export function emittedUiOwnerPieceRowsV1(
  value: EmittedUiPlanV1,
): readonly (readonly [path: string, piece: unknown])[] {
  const emitted = EMITTED_OWNER_PIECES.get(value);
  if (emitted === undefined) return [];
  return emitted.pieces.map((piece, at) => {
    const path = emitted.paths[at]!;
    let row = OWNER_PIECE_ROWS.get(piece);
    if (row?.[0] !== path) OWNER_PIECE_ROWS.set(piece, (row = Object.freeze([path, piece])));
    return row;
  });
}

/**
 * The admitted plan rows of a retained owner piece under one browser entry key. Owner pieces are
 * frozen, so a later seal that reuses one passes these rows, which plan admission only rebinds.
 */
const ADMITTED_OWNER_ROWS = new WeakMap<
  UiOwnerPieceV1,
  Readonly<{
    browserEntry: string;
    sites: readonly UiSiteV1[];
    slots: readonly UiSlotV1[];
    regions: readonly UiRegionV1[];
  }>
>();

export function sealEmittedUiPlanV1(input: {
  readonly preparation: PreparedUiPlacementV1;
  readonly sourceRoster: AuthoredSiteRoster;
  /** A cold `EmitRevisionOutput` or an owner composition; either must carry compiler origin. */
  readonly browser: ClientUiBrowserEmissionV1;
  readonly server: NativeUiServerEmissionV1;
  readonly nativeData: AdmittedNativeSolidDataOperationsArtifact;
  /** Retained owner pieces; absent reseals every owner and retains none. */
  readonly pieces?: UiOwnerPieceStoreV1;
  /** One call per owner piece resealed rather than reused. */
  readonly observeReseal?: (path: string) => void;
  /**
   * A restart restore attempt's stored owner pieces, used instead of resealing; they enter
   * `pieces` only when recovery accepts the attempt.
   */
  readonly restored?: Readonly<{
    pieces: UiOwnerPieceRestoreV1;
    guard: ClientRestoreGuardV1;
  }>;
}): EmittedUiPlanV1 {
  const source = uiPlacementOriginV1(input.preparation);
  // Rows the placement was prepared from bind its roster directly; others are re-derived and joined.
  let roster: AuthoredSiteRoster;
  if (source.rows === input.sourceRoster.rows)
    roster = validateAuthoredSiteRoster(input.sourceRoster);
  else {
    workCount("service.ui-seal.roster-rebuilt");
    roster = authoredSiteRoster({ revision: 1, head: input.sourceRoster.head, rows: source.rows });
  }
  const browser = clientRevisionEmissionOriginV1(input.browser);
  const server = nativeUiServerEmissionV1(input.server);
  if (
    roster.rosterId !== input.sourceRoster.rosterId ||
    roster.rosterId !== browser.sourceRosterId ||
    roster.rosterId !== server.sourceRosterId ||
    browser.sourceInputId !== server.sourceInputId ||
    browser.entry !== server.entry ||
    browser.coldHash !== input.browser.cold.hash ||
    browser.libraryHash !== input.browser.library.hash
  ) {
    throw new UiPlanError("reference", "compiler-source-join");
  }
  const native = nativeSolidDataOperationsOf(input.nativeData);
  const browserModules = [
    input.browser.cold,
    input.browser.library,
    ...(input.browser.ecosystem === undefined ? [] : [input.browser.ecosystem]),
    ...input.browser.dynamicModules,
  ];
  const urls = new Map(
    browserModules.map((module) => [module.url, `assets/${module.url.replace(/^\//u, "")}`]),
  );
  const browserEntry = urls.get(input.browser.cold.url)!;
  const modules = [
    moduleEntry(server.module, UI_SERVER_ENTRY, "server"),
    moduleEntry(server.runtimeModule, UI_RUNTIME_ENTRY, "server"),
    ...[...new Map(browserModules.map((module) => [module.hash, module])).values()].map((module) =>
      moduleEntry(module, urls.get(module.url)!, "client"),
    ),
  ];

  // Group every piece input by its source module.
  type Group = {
    declarations: PreparedUiDeclarationV1[];
    crossings: {
      crossing: PreparedUiCrossingV1;
      parent: PreparedUiDeclarationV1;
      child: PreparedUiDeclarationV1;
    }[];
    regions: { site: AuthoredSiteRef; kind: UiRegionV1["kind"] }[];
    occurrences: BrowserOccurrence[];
  };
  const groups = new Map<string, Group>();
  const group = (path: string): Group => {
    let value = groups.get(path);
    if (value === undefined)
      groups.set(path, (value = { declarations: [], crossings: [], regions: [], occurrences: [] }));
    return value;
  };
  const declarations = new Map(
    input.preparation.declarations.map((row) => [slot(row.declaration), row]),
  );
  for (const row of input.preparation.declarations)
    group(row.declaration.modulePath).declarations.push(row);
  for (const crossing of input.preparation.crossings) {
    const parent = declarations.get(slot(crossing.parent))!;
    const child = declarations.get(slot(crossing.child))!;
    if (parent.placement !== "server" || child.placement !== "client") continue;
    group(modulePathOf(crossing.site)).crossings.push({ crossing, parent, child });
  }
  const selectedRegions = [
    ...input.preparation.authoredRegions,
    ...input.preparation.revealCandidates.map((site) => ({ site, kind: "derived" as const })),
  ];
  for (const row of selectedRegions) group(modulePathOf(row.site)).regions.push(row);
  for (const row of browser.authoredOccurrences)
    groups.get(modulePathOf(row.ref))?.occurrences.push(row);
  const serverChunks = new Map<string, readonly ServerChunk[]>();
  for (const path of groups.keys()) serverChunks.set(path, server.ownerChunks.get(path) ?? []);
  const clientSlots = new Set(browser.declarationSlots);
  const reads = new Map<string, string[]>();
  for (const read of native.reads) {
    const rows = reads.get(read.ownerId);
    if (rows === undefined) reads.set(read.ownerId, [read.queryUseSiteId]);
    else rows.push(read.queryUseSiteId);
  }
  // Nearest enclosing selected regions of one module's region, from its syntactic ancestry.
  const rosterRow = (ref: AuthoredSiteRef) =>
    resolveAuthoredSiteAddress(roster, { rosterId: roster.rosterId, ref });
  const ancestors = (kinds: ReadonlyMap<string, UiRegionV1["kind"]>, ref: AuthoredSiteRef) => {
    let parent: AuthoredSiteRef | null = null;
    let errorOwner: AuthoredSiteRef | null = null;
    for (
      let row = rosterRow(ref);
      row.kind === "element" && row.syntacticParent !== null && errorOwner === null;
    ) {
      const at: AuthoredSiteRef = row.syntacticParent;
      const kind = kinds.get(key(at));
      if (kind !== undefined) parent ??= at;
      if (kind === "Errored") errorOwner = at;
      row = rosterRow(at);
    }
    return { parent, errorOwner };
  };

  const pieces: UiOwnerPieceV1[] = [];
  let reused = 0;
  let restored = 0;
  const pieceCharge = (facts: string, piece: UiOwnerPieceV1): number =>
    2 * facts.length + 384 * (piece.sites.length + piece.slots.length + piece.regions.length) + 256;
  const ownerPaths = [...groups.keys()].sort(canonicalBytewiseCompare);
  for (const path of ownerPaths) {
    const value = groups.get(path)!;
    const chunks = serverChunks.get(path)!;
    const kinds = new Map(value.regions.map((row) => [key(row.site), row.kind]));
    const regions = value.regions.map((row) => ({ ...row, ...ancestors(kinds, row.site) }));
    const pieceInput: Omit<UiOwnerPieceInputV1, "facts"> = {
      path,
      chunks,
      declarations: value.declarations,
      crossings: value.crossings,
      regions,
      occurrences: value.occurrences,
      clientSlots,
      reads,
    };
    const facts = JSON.stringify([
      value.declarations.map((row) => [
        slot(row.declaration),
        row.site,
        row.placement,
        row.initial,
        row.reasons,
        row.evidence.map((evidence) => evidence.reason),
        clientSlots.has(slot(row.declaration)),
        reads.get(slot(row.declaration)) ?? [],
      ]),
      value.crossings.map(({ crossing, parent, child }) => [
        crossing.site,
        parent.site,
        child.site,
        crossing.inputs,
        crossing.key,
        crossing.entityKey ?? null,
      ]),
      regions.map((row) => [row.site, row.kind, row.parent, row.errorOwner]),
      value.occurrences.map((row) => [
        row.ref,
        row.contentId,
        row.declarationSlot,
        row.siteId,
        row.kind,
      ]),
    ]);
    // An owner without SSR output has no retained identity to key its piece on; it reseals every
    // time and is counted apart from `cold`.
    const retained = chunks.length === 0 ? undefined : input.pieces?.get(chunks);
    if (retained !== undefined && retained.facts === facts) {
      pieces.push(retained.piece);
      reused += 1;
      continue;
    }
    const stored = input.restored?.pieces.get(path);
    if (stored !== undefined) {
      pieces.push(stored);
      restored += 1;
      input.restored!.guard.use(
        chunks.length === 0
          ? undefined
          : () =>
              input.pieces?.set(
                chunks,
                Object.freeze({ facts, piece: stored }),
                pieceCharge(facts, stored),
              ),
      );
      const sameSites = (
        rows: readonly { readonly site: AuthoredSiteRef }[],
        owner: readonly { readonly site: AuthoredSiteRef }[],
      ) =>
        rows.length === owner.length &&
        rows.every((row, at) => key(row.site) === key(owner[at]!.site));
      if (
        !sameSites(stored.sites, value.declarations) ||
        !sameSites(
          stored.slots,
          value.crossings.map((row) => row.crossing),
        ) ||
        !sameSites(stored.regions, regions)
      ) {
        throw new ClientAnalysisRestoreRejectedError("restored owner piece is another owner's");
      }
      continue;
    }
    // Cold: no piece for this owner output (a recompiled or new owner, a restart or an eviction).
    workCount(
      chunks.length === 0
        ? "service.ui-seal.owner-pieces.unkeyed"
        : retained === undefined
          ? "service.ui-seal.owner-pieces.cold"
          : "service.ui-seal.owner-pieces.changed",
    );
    input.observeReseal?.(path);
    const piece = uiOwnerPieceV1({ ...pieceInput, facts });
    pieces.push(piece);
    if (chunks.length > 0)
      input.pieces?.set(chunks, Object.freeze({ facts, piece }), pieceCharge(facts, piece));
  }
  workCount("service.ui-seal.owner-pieces.reused", reused);
  workCount("service.ui-seal.owner-pieces.restored", restored);
  workCount("service.ui-seal.owner-pieces.resealed", pieces.length - reused - restored);

  const routes = uiRoutesV1({
    preparation: input.preparation,
    native,
    nativeData: input.nativeData,
    regionSites: selectedRegions.map((row) => row.site),
  });
  const pieceRows = pieces.map((piece) => {
    const admitted = ADMITTED_OWNER_ROWS.get(piece);
    if (admitted !== undefined && admitted.browserEntry === browserEntry) return admitted;
    return {
      browserEntry,
      slots: piece.slots,
      regions: piece.regions,
      sites: piece.sites.map(({ clientSlot, ...row }) => ({
        ...row,
        client:
          clientSlot === null
            ? null
            : { entryKey: browserEntry, exportName: "default", declarationSlot: clientSlot },
      })),
    };
  });
  const plan = admitUiPlanV1({
    revision: 1,
    sourceRosterId: roster.rosterId,
    compilerInputId: browser.sourceInputId,
    browserEntryKey: browserEntry,
    entry: {
      server: { entryKey: UI_SERVER_ENTRY, exportName: "default", declarationSlot: server.entry },
      client: clientSlots.has(browser.entry)
        ? { entryKey: browserEntry, exportName: "default", declarationSlot: browser.entry }
        : null,
    },
    nativeDataDigest: nativeSolidDataOperationsEntryDigestV1(
      nativeSolidDataOperationsEntryBytesOf(input.nativeData),
    ),
    modules,
    sites: pieceRows.flatMap((rows) => rows.sites),
    slots: pieceRows.flatMap((rows) => rows.slots),
    regions: pieceRows.flatMap((rows) => rows.regions),
    routeIds: native.routes.map((row) => row.routeId),
    routes,
    ...(uiRouteChromeV1(input.preparation) ? { routeChrome: true } : {}),
    queryUseSiteIds: native.reads.map((row) => row.queryUseSiteId),
    renderAuthority: "permissive-node-managed-reads",
    retention: "ineligible",
  });
  refuseUnhydratedRouteBodyV1(plan, native.router);
  const bySite = <T extends { readonly site: AuthoredSiteRef }>(rows: readonly T[]) =>
    new Map(rows.map((row) => [key(row.site), row]));
  const [sites, slots, regions] = [bySite(plan.sites), bySite(plan.slots), bySite(plan.regions)];
  pieces.forEach((piece, at) => {
    const rows = pieceRows[at]!;
    if (rows === ADMITTED_OWNER_ROWS.get(piece)) return;
    ADMITTED_OWNER_ROWS.set(
      piece,
      Object.freeze({
        browserEntry,
        sites: Object.freeze(rows.sites.map((row) => sites.get(key(row.site))!)),
        slots: Object.freeze(rows.slots.map((row) => slots.get(key(row.site))!)),
        regions: Object.freeze(rows.regions.map((row) => regions.get(key(row.site))!)),
      }),
    );
  });
  const result = {
    plan,
    sourceRoster: roster,
    serverModules: Object.freeze({
      [UI_SERVER_ENTRY]: decoder.decode(server.module.bytes),
      [UI_RUNTIME_ENTRY]: decoder.decode(server.runtimeModule.bytes),
      [`uiModules/${server.projectModule.hash.slice(3)}.js`]: decoder.decode(
        server.projectModule.bytes,
      ),
      ...Object.fromEntries(
        [...server.ownerModules.values()].map((module) => [
          `uiModules/${module.hash.slice(3)}.js`,
          decoder.decode(module.bytes),
        ]),
      ),
    }),
  } as unknown as EmittedUiPlanV1;
  Object.defineProperty(result, "browserModules", {
    value: Object.freeze([
      ...new Map(browserModules.map((module) => [module.hash, module])).values(),
    ]),
    enumerable: false,
  });
  Object.freeze(result);
  EMISSIONS.add(result);
  EMITTED_OWNER_PIECES.set(result, Object.freeze({ paths: ownerPaths, pieces }));
  return result;
}

/** One document's browser projection; cold compilation and sealing use this exact selection. */
export function uiClientSelectionV1(
  placementValue: PreparedUiPlacementV1,
  nativeData: AdmittedNativeSolidDataOperationsArtifact,
  entry: string,
  entryCarrier: string,
): {
  readonly placement: PreparedUiPlacementV1;
  readonly clientDeclarationSlots: readonly string[];
  readonly serverOwnedDeclarationSlots: readonly string[];
} {
  const placement = routeHydratedPlacementV1(placementValue, nativeData);
  const clientDeclarationSlots = placement.declarations
    .filter((row) => row.placement === "client")
    .map((row) => slot(row.declaration));
  const serverOwnedDeclarationSlots = placement.declarations
    .filter((row) => row.placement === "server")
    .map((row) => slot(row.declaration));
  if (
    clientDeclarationSlots.length > 0 &&
    serverOwnedDeclarationSlots.length === 0 &&
    !clientDeclarationSlots.includes(entryCarrier)
  )
    clientDeclarationSlots.push(entryCarrier);
  if (clientDeclarationSlots.includes(entryCarrier)) clientDeclarationSlots.push(entry);
  return { placement, clientDeclarationSlots, serverOwnedDeclarationSlots };
}
