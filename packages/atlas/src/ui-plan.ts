/** Complete image-bound UI plan data. Intermediate compiler projections cannot be decoded here. */
import { hashCanonicalId, isCanonicalId, canonicalBytewiseCompare } from "@karst/crypto";
import { workTimed } from "@karst/crypto/work";
import {
  authoredSiteRefKey,
  validateAuthoredSiteRef,
  type AuthoredSiteAddress,
  type AuthoredSiteRef,
} from "./authored-site-roster";
import {
  NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY,
  decodeNativeSolidDataOperations,
  nativeSolidDataOperationsEntryDigestV1,
  nativeRouterJoinPathsV1,
  type NativeRouterOutput,
  type NativeSolidDataOperations,
} from "./native-solid-data-operations";
import { releaseImageIdOf, type ReleaseImageId, type ReleaseImageManifest } from "./release-image";
import { exactKeys, ownArray, ownRecord, stringValue } from "./own-walk";
import { uiPlanPartsV1 } from "./ui-plan-parts";

export const UI_PLAN_ENTRY_KEY = "native-solid/ui-plan.bin";
/** The one native Frames root of a single-root document; stable across admitted image successors. */
export const UI_NATIVE_FRAME_ROOT_ID_V1 = "tr-ui-root";
const DOMAIN = "admitted-ui-plan-v1";
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const LONE_SURROGATE = /\p{Cs}/u;

export interface UiModuleV1 {
  readonly entryKey: string;
  readonly digest: string;
  readonly side: "server" | "client";
}
export interface UiExportV1 {
  readonly entryKey: string;
  readonly exportName: string;
}
export interface UiImplementationV1 extends UiExportV1 {
  readonly declarationSlot: string;
}
export interface UiOccurrenceV1 {
  readonly entryKey: string;
  readonly declarationSlot: string;
  readonly siteId: string;
  readonly kind: "site" | "show" | "for" | "index";
}
/**
 * Plan rows carry roster-independent site refs; the plan's `sourceRosterId` binds them once
 * (`uiPlanSiteAddressV1`). An unrelated edit therefore leaves a row's bytes unchanged.
 */
export interface UiSiteV1 {
  readonly site: AuthoredSiteRef;
  readonly placement: "server" | "client";
  readonly initial: "ssr" | "client-only";
  readonly server: UiImplementationV1 | null;
  /** Available browser implementation, also usable as a qualified recovery alternate. */
  readonly client: UiImplementationV1 | null;
  /** Null inherits the native caller's error owner; it does not discard that owner. */
  readonly errorOwner: AuthoredSiteRef | null;
  /** Eligibility for native failed-fragment recovery, never a blanket retry grant. */
  readonly recovery: "native-client" | "authored-error";
  readonly queryUseSiteIds: readonly string[];
  readonly reasons: readonly string[];
}
export interface UiSlotV1 {
  readonly site: AuthoredSiteRef;
  readonly parent: AuthoredSiteRef;
  readonly component: AuthoredSiteRef;
  readonly occurrence: UiOccurrenceV1;
  readonly inputs: readonly {
    readonly name: string;
    readonly channel:
      | "string"
      | "number"
      | "boolean"
      | "null"
      | "native-data"
      | "native-async"
      | "server-jsx"
      | "native-reference";
  }[];
  readonly key: "single" | "entity";
  /** Exact path through a declared row input, equal to native For's keyed expression. */
  readonly entityKey?: Readonly<{ readonly input: string; readonly path: readonly string[] }>;
}
/** Stable native slot address for one admitted static crossing. Image and roster identity stay out. */
export function uiNativeSlotAddressV1(slot: UiSlotV1): string {
  return hashCanonicalId(
    "b3:",
    ENCODER.encode(
      JSON.stringify([
        "ui-native-slot-address-v1",
        slot.occurrence.declarationSlot,
        slot.occurrence.siteId,
      ]),
    ),
  );
}
export interface UiRegionV1 {
  readonly site: AuthoredSiteRef;
  readonly parent: AuthoredSiteRef | null;
  readonly kind: "derived" | "Loading" | "Reveal" | "Errored";
  readonly occurrence: UiOccurrenceV1;
  readonly errorOwner: AuthoredSiteRef | null;
}
/**
 * One admitted native route level. Parent, children and path belong only to the sealed
 * native Router output; this row binds that level to render placement and disposal.
 */
export interface UiRouteV1 {
  readonly routeId: string;
  /** Route component declaration; null for a component-less level or one no plan site owns. */
  readonly component: AuthoredSiteRef | null;
  readonly render: "server" | "client" | "outlet" | "unbound";
  /** Sorted param names Router matches for this level (its joined pattern, every optional expansion). */
  readonly params: readonly string[];
  /**
   * The route object declares a `search` schema. Router then passes the validated search output to
   * this level, so its level args, and therefore its render target, include it; otherwise they never do.
   */
  readonly search: boolean;
  /**
   * Present when the image's Router may run authored `matchFilters` for this route (declared, or
   * behind a spread or computed key). A Router over the sealed native tree carries no filters and
   * can select another branch than the image's Router, so the project never streams (`uiRoutesStreamableV1`).
   */
  readonly matchFilters?: true;
  /**
   * Present on a server level whose render may read Router state outside its args contract: a
   * `@solidjs/router` call in its server render closure other than the location-free exports
   * (`useLocation`, `useSearchParams`, `useParams`, `useMatch`, `useRouteMatches`, `useLinkState`,
   * ...), or its route component's props used beyond `params.<own param>`, `children` and `data`
   * (`location`, a child param, the whole or a dynamic `params`, or props that escape static reads).
   * Its args, and so its address, do not change with that state, so it renders again on every
   * pathname or search change.
   */
  readonly location?: true;
  /** Client slots and regions inside this level's server render closure; empty otherwise. */
  readonly slots: readonly AuthoredSiteRef[];
  readonly regions: readonly AuthoredSiteRef[];
}
/** Frame function of one server route level; its Frame address adds the level's params. */
export function uiRouteLevelFrameIdV1(routeId: string): string {
  return `trr1_${hashCanonicalId(
    "b3:",
    ENCODER.encode(JSON.stringify(["ui-route-level-v1", routeId])),
  ).slice("b3:".length)}`;
}
/** Render target address of one level: its frame function plus canonical args (params, and search when declared). */
export function uiRouteLevelFrameAddressV1(
  target: Readonly<{
    frameId: string;
    params: Readonly<Record<string, string>>;
    search?: unknown;
  }>,
): string {
  const args =
    target.search === undefined
      ? { params: target.params }
      : { params: target.params, search: target.search };
  return `${target.frameId}:${hashCanonicalId(
    "b3:",
    ENCODER.encode(JSON.stringify(["ui-route-level-args-v1", args])),
  ).slice("b3:".length, "b3:".length + 32)}`;
}

/**
 * The plan's routes can be streamed: it carries route facts, and every Router Karst builds from
 * the sealed native tree (browser navigation, host matcher) selects the branch the image's own
 * Router selects. Authored `matchFilters` break that for any URL, not only one whose chain crosses
 * the filtered route: for `/p/:id/n/:n` (filtered) beside `/p/:id/*rest`, the image's Router may
 * choose the catch-all for `/p/7/n/abc` while a tree-built Router chooses `n/:n`. Such a project
 * keeps single-root documents and ordinary document navigation, where the image's own Router matches.
 */
export function uiRoutesStreamableV1<P extends Pick<UiPlanV1, "routes" | "routeChrome">>(
  plan: P,
): plan is P & { readonly routes: readonly UiRouteV1[] } {
  return (
    plan.routes !== undefined &&
    plan.routeChrome !== true &&
    !plan.routes.some((route) => route.matchFilters === true)
  );
}

/**
 * The levelled chain of a document route, root first, or null for a single-root document.
 * A document is levelled only when the plan's routes are streamable (`uiRoutesStreamableV1`: no
 * matchFilters and no `routeChrome`), the chain from the native root to
 * `routeId` has at least two levels (authored routing: an app without authored routes has only the
 * generated entry root, and a single route has nowhere to navigate), every level is bound
 * (`server`, `client` or `outlet`) and at least one is a server level. SSR
 * then renders each server level in its own native boundary (`uiRouteLevelFrameIdV1`) and the
 * browser adopts them per level. Host and browser both decide with this one rule.
 */
export function uiLevelledRouteChainV1(
  plan: Pick<UiPlanV1, "routes" | "routeChrome">,
  router: NativeRouterOutput,
  routeId: string | null,
): readonly UiRouteV1[] | null {
  if (!uiRoutesStreamableV1(plan) || routeId === null) return null;
  const rows = new Map(plan.routes.map((route) => [route.routeId, route]));
  const parent = new Map<string, string>();
  for (const route of router.routes)
    for (const child of route.children) parent.set(child, route.routeId);
  const chain: UiRouteV1[] = [];
  for (let id: string | undefined = routeId; id !== undefined; id = parent.get(id)) {
    const row = rows.get(id);
    if (row === undefined || row.render === "unbound" || chain.length > rows.size) return null;
    chain.unshift(row);
  }
  if (chain.length < 2 || chain[0]?.routeId !== router.rootRouteId) return null;
  return chain.some((route) => route.render === "server") ? Object.freeze(chain) : null;
}

// Router 2.0.0-next.40 path semantics, mirrored exactly (solid-router src/utils.ts `expandOptionals`,
// `createMatcher`; src/routing.ts `createRoutes`, `createBranches`; `joinPaths` is
// `nativeRouterJoinPathsV1`).
const routerJoinPaths = nativeRouterJoinPathsV1;
function routerExpandOptionals(pattern: string): string[] {
  let match = /(\/?:[^/]+)\?/.exec(pattern);
  if (!match) return [pattern];
  let prefix = pattern.slice(0, match.index);
  let suffix = pattern.slice(match.index + match[0].length);
  const prefixes: string[] = [prefix, (prefix += match[1])];
  while ((match = /^(\/:[^/]+)\?/.exec(suffix))) {
    prefixes.push((prefix += match[1]));
    suffix = suffix.slice(match[0].length);
  }
  return routerExpandOptionals(suffix).reduce<string[]>(
    (results, expansion) => [...results, ...prefixes.map((p) => p + expansion)],
    [],
  );
}
/** `createMatcher` param keys: `segment.slice(1)` of every `:` segment, then the named splat. */
function routerMatcherKeys(pattern: string): string[] {
  const [head, splat] = pattern.split("/*", 2);
  const keys = head!
    .split("/")
    .filter(Boolean)
    .filter((segment) => segment[0] === ":")
    .map((segment) => segment.slice(1));
  if (splat) keys.push(splat);
  return keys;
}

/**
 * Param names Router matches for each level of a native route tree: every `createRoutes` pattern of
 * the level (optional expansions joined onto each parent pattern; a non-leaf pattern drops its splat).
 * Static-segment encoding is omitted: it never changes a `:` segment or a `/*` boundary.
 */
export function uiRouteParamsV1(
  routes: readonly Readonly<{
    routeId: string;
    pathContract: string;
    children: readonly string[];
  }>[],
): ReadonlyMap<string, readonly string[]> {
  const byId = new Map(routes.map((route) => [route.routeId, route]));
  const childIds = new Set(routes.flatMap((route) => route.children));
  const result = new Map<string, readonly string[]>();
  const visit = (routeId: string, bases: readonly string[]): void => {
    const route = byId.get(routeId);
    if (route === undefined || result.has(routeId)) fail("reference", "nativeData.router");
    const isLeaf = route.children.length === 0;
    const patterns: string[] = [];
    for (const base of bases) {
      for (const expanded of routerExpandOptionals(route.pathContract)) {
        const path = routerJoinPaths(base, expanded);
        patterns.push(isLeaf ? path : path.split("/*", 1)[0]!);
      }
    }
    result.set(
      routeId,
      Object.freeze(
        [...new Set(patterns.flatMap(routerMatcherKeys))].sort(canonicalBytewiseCompare),
      ),
    );
    for (const child of route.children) visit(child, patterns);
  };
  for (const route of routes) if (!childIds.has(route.routeId)) visit(route.routeId, [""]);
  if (result.size !== routes.length) fail("reference", "nativeData.router");
  return result;
}
export interface UiPlanV1 {
  readonly revision: 1;
  readonly sourceRosterId: string;
  readonly compilerInputId: string;
  readonly nativeDataDigest: string;
  readonly entry: {
    readonly server: UiImplementationV1;
    readonly client: UiImplementationV1 | null;
  };
  /** Exact projected initializer; present on single-root carriers, including zero-island server roots. */
  readonly browserEntryKey?: string;
  readonly modules: readonly UiModuleV1[];
  readonly sites: readonly UiSiteV1[];
  readonly slots: readonly UiSlotV1[];
  readonly regions: readonly UiRegionV1[];
  readonly routeIds: readonly string[];
  /** Present on levelled carriers. A single-root carrier without it decodes unchanged and has no streamed navigation. */
  readonly routes?: readonly UiRouteV1[];
  /**
   * Present when route levels would not render the entry's authored Router as authored: the entry
   * renders it inside chrome (anything but `<Router>{(props) => props.children}</Router>` or
   * `<Router />` as a server entry's whole render), or the Router passes `createRouter` options
   * besides `routes`, `base` and `preloadLinks` (a level's Router is rebuilt from the tree with
   * `base` only). Documents keep one root Frame that renders the entry, and navigation is not
   * streamed (`uiRoutesStreamableV1`).
   */
  readonly routeChrome?: true;
  readonly queryUseSiteIds: readonly string[];
  readonly renderAuthority: "permissive-node-managed-reads";
  readonly retention: "ineligible";
}

export class UiPlanError extends Error {
  readonly code = "KST_UI_PLAN_INVALID" as const;
  readonly fault = "system" as const;
  readonly params: { readonly reason: string; readonly field: string };
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: { readonly reason: string; readonly field: string };
  };
  constructor(
    readonly reason: "shape" | "reference" | "image-binding",
    readonly field: string,
  ) {
    super(`KST_UI_PLAN_INVALID: invalid UI plan ${reason} at ${field}`);
    this.name = "UiPlanError";
    this.params = Object.freeze({ reason, field });
    this.repair = Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ reason, field }),
    });
  }
}
function fail(reason: UiPlanError["reason"], field: string): never {
  throw new UiPlanError(reason, field);
}
function record(
  value: unknown,
  fields: readonly string[],
  at: string,
  optional: readonly string[] = [],
): Record<string, unknown> {
  const row = ownRecord(value, at);
  exactKeys(row, fields, optional, at);
  return row;
}
function text(value: unknown, at: string): string {
  const result = stringValue(value, at, false);
  // A lone surrogate is the only text a UTF-8 round trip changes.
  if (LONE_SURROGATE.test(result)) fail("shape", at);
  return result;
}
function choice<const T extends string>(value: unknown, choices: readonly T[], at: string): T {
  if (typeof value !== "string" || !choices.includes(value as T)) fail("shape", at);
  return value as T;
}
function digest(value: unknown, at: string): string {
  if (!isCanonicalId("b3:", value)) fail("shape", at);
  return value;
}
function strings(value: unknown, at: string): readonly string[] {
  const result = ownArray(value, at, (item) => text(item, at)).sort(canonicalBytewiseCompare);
  if (new Set(result).size !== result.length) fail("shape", `${at}.duplicate`);
  return Object.freeze(result);
}
/** Router param keys may be any string, including empty (`/:`). */
function paramNames(value: unknown, at: string): readonly string[] {
  const result = ownArray(value, at, (item) => stringValue(item, at)).sort(
    canonicalBytewiseCompare,
  );
  if (new Set(result).size !== result.length) fail("shape", `${at}.duplicate`);
  return Object.freeze(result);
}
function implementation(value: unknown, at: string): UiImplementationV1 {
  const row = record(value, ["entryKey", "exportName", "declarationSlot"], at);
  return Object.freeze({
    entryKey: text(row.entryKey, at),
    exportName: text(row.exportName, at),
    declarationSlot: text(row.declarationSlot, at),
  });
}
function occurrence(value: unknown, at: string): UiOccurrenceV1 {
  const row = record(value, ["entryKey", "declarationSlot", "siteId", "kind"], at);
  return Object.freeze({
    entryKey: text(row.entryKey, at),
    declarationSlot: text(row.declarationSlot, at),
    siteId: text(row.siteId, at),
    kind: choice(row.kind, ["site", "show", "for", "index"], at),
  });
}
function nullable<T>(value: unknown, read: (value: unknown) => T): T | null {
  return value === null ? null : read(value);
}
/** Exact map key of one plan site; equal keys exactly when the refs are equal. */
export function uiPlanSiteKeyV1(site: AuthoredSiteRef): string {
  return authoredSiteRefKey(site);
}
const siteKey = uiPlanSiteKeyV1;
/** The roster address of one plan site: the plan binds every site to its one `sourceRosterId`. */
export function uiPlanSiteAddressV1(
  plan: Pick<UiPlanV1, "sourceRosterId">,
  ref: AuthoredSiteRef,
): AuthoredSiteAddress {
  return Object.freeze({ rosterId: plan.sourceRosterId as AuthoredSiteAddress["rosterId"], ref });
}
function unique<T>(rows: readonly T[], key: (value: T) => string, at: string): readonly T[] {
  const keyed = rows.map((row) => [key(row), row] as const);
  if (new Set(keyed.map(([rowKey]) => rowKey)).size !== keyed.length)
    fail("shape", `${at}.duplicate`);
  return Object.freeze(
    keyed.sort(([a], [b]) => canonicalBytewiseCompare(a, b)).map(([, row]) => row),
  );
}

/** Plans this module admitted. They are deeply frozen, so admitting one again returns it unchanged. */
const ADMITTED = new WeakSet<UiPlanV1>();
/**
 * Rows this module admitted, per kind. They are deeply frozen, so a later plan that carries one again
 * skips its shape checks; the checks against that plan's modules, sites and rosters still run.
 */
const ADMITTED_SITES = new WeakSet<object>();
const ADMITTED_SLOTS = new WeakSet<object>();
const ADMITTED_REGIONS = new WeakSet<object>();
const ADMITTED_ROUTES = new WeakSet<object>();
const admittedRow = (rows: WeakSet<object>, value: unknown): boolean =>
  typeof value === "object" && value !== null && rows.has(value);
const address = validateAuthoredSiteRef;
/** One site row's own fields and execution consistency; plan bindings are checked by the caller. */
function siteShape(value: unknown): UiSiteV1 {
  const item = record(
    value,
    [
      "site",
      "placement",
      "initial",
      "server",
      "client",
      "errorOwner",
      "recovery",
      "queryUseSiteIds",
      "reasons",
    ],
    "site",
  );
  const site: UiSiteV1 = Object.freeze({
    site: address(item.site),
    placement: choice(item.placement, ["server", "client"], "site.placement"),
    initial: choice(item.initial, ["ssr", "client-only"], "site.initial"),
    server: nullable(item.server, (value) => implementation(value, "site.server")),
    client: nullable(item.client, (value) => implementation(value, "site.client")),
    errorOwner: nullable(item.errorOwner, address),
    recovery: choice(item.recovery, ["native-client", "authored-error"], "site.recovery"),
    queryUseSiteIds: strings(item.queryUseSiteIds, "site.queryUseSiteIds"),
    reasons: strings(item.reasons, "site.reasons"),
  });
  if (
    (site.initial === "ssr") !== (site.server !== null) ||
    (site.placement === "client" && site.client === null) ||
    (site.placement === "server" && site.initial !== "ssr") ||
    (site.recovery === "native-client" && site.client === null) ||
    (site.initial === "client-only" && site.recovery !== "authored-error")
  )
    fail("reference", "site.execution");
  ADMITTED_SITES.add(site);
  return site;
}
/** One slot row's own fields and entity key; site ownership and its occurrence are checked by the caller. */
function slotShape(value: unknown): UiSlotV1 {
  const item = record(
    value,
    ["site", "parent", "component", "occurrence", "inputs", "key"],
    "slot",
    ["entityKey"],
  );
  const parent = address(item.parent);
  const component = address(item.component);
  const emitted = occurrence(item.occurrence, "slot.occurrence");
  const inputs = unique(
    ownArray(item.inputs, "slot.inputs", (value) => {
      const input = record(value, ["name", "channel"], "slot.input");
      return Object.freeze({
        name: text(input.name, "slot.input.name"),
        channel: choice(
          input.channel,
          [
            "string",
            "number",
            "boolean",
            "null",
            "native-data",
            "native-async",
            "server-jsx",
            "native-reference",
          ],
          "slot.input.channel",
        ),
      });
    }),
    (item) => item.name,
    "slot.inputs",
  );
  const key = choice(item.key, ["single", "entity"], "slot.key");
  const entityKey =
    item.entityKey === undefined
      ? undefined
      : (() => {
          const row = record(item.entityKey, ["input", "path"], "slot.entityKey");
          const input = text(row.input, "slot.entityKey.input");
          const path = Object.freeze(
            ownArray(row.path, "slot.entityKey.path", (part) => text(part, "slot.entityKey.path")),
          );
          if (
            path.length === 0 ||
            !inputs.some((entry) => entry.name === input && entry.channel === "native-data")
          ) {
            fail("reference", "slot.entityKey");
          }
          return Object.freeze({ input, path });
        })();
  if ((key === "entity") !== (entityKey !== undefined)) fail("reference", "slot.entityKey");
  const slot: UiSlotV1 = Object.freeze({
    site: address(item.site),
    parent,
    component,
    occurrence: emitted,
    inputs,
    key,
    ...(entityKey === undefined ? {} : { entityKey }),
  });
  ADMITTED_SLOTS.add(slot);
  return slot;
}
/** One route row's own fields; its component placement and members are checked by the caller. */
function routeShape(value: unknown): UiRouteV1 {
  const item = record(
    value,
    ["routeId", "component", "render", "params", "search", "slots", "regions"],
    "route",
    ["matchFilters", "location"],
  );
  if (item.matchFilters !== undefined && item.matchFilters !== true)
    fail("shape", "route.matchFilters");
  if (item.location !== undefined && item.location !== true) fail("shape", "route.location");
  const component = nullable(item.component, address);
  const render = choice(item.render, ["server", "client", "outlet", "unbound"], "route.render");
  if (render !== "server" && render !== "client" && component !== null)
    fail("reference", "route.render");
  const members = (value: unknown, at: string): readonly AuthoredSiteRef[] => {
    const rows = unique(ownArray(value, at, address), siteKey, at);
    if (render !== "server" && rows.length !== 0) fail("reference", at);
    return rows;
  };
  const route: UiRouteV1 = Object.freeze({
    routeId: text(item.routeId, "route.routeId"),
    component,
    render,
    params: paramNames(item.params, "route.params"),
    search:
      item.search === true ? true : item.search === false ? false : fail("shape", "route.search"),
    ...(item.matchFilters === true ? { matchFilters: true as const } : {}),
    ...(item.location === true
      ? render === "server"
        ? { location: true as const }
        : fail("reference", "route.location")
      : {}),
    slots: members(item.slots, "route.slots"),
    regions: members(item.regions, "route.regions"),
  });
  ADMITTED_ROUTES.add(route);
  return route;
}
/** One region row's own fields; its occurrence and parent chain are checked by the caller. */
function regionShape(value: unknown): UiRegionV1 {
  const item = record(value, ["site", "parent", "kind", "occurrence", "errorOwner"], "region");
  const region: UiRegionV1 = Object.freeze({
    site: address(item.site),
    parent: nullable(item.parent, address),
    kind: choice(item.kind, ["derived", "Loading", "Reveal", "Errored"], "region.kind"),
    occurrence: occurrence(item.occurrence, "region.occurrence"),
    errorOwner: nullable(item.errorOwner, address),
  });
  ADMITTED_REGIONS.add(region);
  return region;
}

/** Shape/relationship admission; semantic source-to-emission proof belongs to the project service producer. */
export function admitUiPlanV1(value: unknown): UiPlanV1 {
  if (typeof value === "object" && value !== null && ADMITTED.has(value as UiPlanV1))
    return value as UiPlanV1;
  try {
    const row = record(
      value,
      [
        "revision",
        "sourceRosterId",
        "compilerInputId",
        "nativeDataDigest",
        "entry",
        "modules",
        "sites",
        "slots",
        "regions",
        "routeIds",
        "queryUseSiteIds",
        "renderAuthority",
        "retention",
      ],
      "plan",
      ["browserEntryKey", "routes", "routeChrome"],
    );
    if (row.routeChrome !== undefined && row.routeChrome !== true) fail("shape", "routeChrome");
    if (
      row.revision !== 1 ||
      row.renderAuthority !== "permissive-node-managed-reads" ||
      row.retention !== "ineligible"
    )
      fail("shape", "policy");
    const sourceRosterId = digest(row.sourceRosterId, "sourceRosterId");
    const modules = unique(
      ownArray(row.modules, "modules", (value) => {
        const item = record(value, ["entryKey", "digest", "side"], "module");
        return Object.freeze({
          entryKey: text(item.entryKey, "module.entryKey"),
          digest: digest(item.digest, "module.digest"),
          side: choice(item.side, ["server", "client"], "module.side"),
        });
      }),
      (item) => item.entryKey,
      "modules",
    );
    const moduleMap = new Map(modules.map((item) => [item.entryKey, item]));
    const binding = (value: UiImplementationV1, side?: UiModuleV1["side"]): void => {
      const module = moduleMap.get(value.entryKey);
      if (
        module === undefined ||
        value.exportName !== "default" ||
        (side !== undefined && module.side !== side)
      )
        fail("reference", `export:${value.entryKey}:${value.exportName}`);
    };
    const checkOccurrence = (value: UiOccurrenceV1): void => {
      const module = moduleMap.get(value.entryKey);
      if (module?.side !== "server") fail("reference", "occurrence.declarationSlot");
    };
    const entryValue = record(row.entry, ["server", "client"], "entry");
    const entry = Object.freeze({
      server: implementation(entryValue.server, "entry.server"),
      client: nullable(entryValue.client, (value) => implementation(value, "entry.client")),
    });
    binding(entry.server, "server");
    if (entry.client !== null) binding(entry.client, "client");
    const browserEntryKey =
      row.browserEntryKey === undefined ? undefined : text(row.browserEntryKey, "browserEntryKey");
    if (
      browserEntryKey !== undefined &&
      (moduleMap.get(browserEntryKey)?.side !== "client" ||
        (entry.client !== null && entry.client.entryKey !== browserEntryKey))
    )
      fail("reference", "browserEntryKey");
    const queryUseSiteIds = strings(row.queryUseSiteIds, "queryUseSiteIds");
    const queryUseSiteIdSet: ReadonlySet<string> = new Set(queryUseSiteIds);
    const sites = unique(
      ownArray(row.sites, "sites", (value) => {
        const site = admittedRow(ADMITTED_SITES, value) ? (value as UiSiteV1) : siteShape(value);
        if (site.server !== null) binding(site.server, "server");
        if (site.client !== null) binding(site.client, "client");
        if (site.queryUseSiteIds.some((id) => !queryUseSiteIdSet.has(id)))
          fail("reference", "site.queryUseSiteIds");
        return site;
      }),
      (item) => siteKey(item.site),
      "sites",
    );
    const siteMap = new Map(sites.map((item) => [siteKey(item.site), item]));
    const slots = unique(
      ownArray(row.slots, "slots", (value) => {
        const slot = admittedRow(ADMITTED_SLOTS, value) ? (value as UiSlotV1) : slotShape(value);
        if (
          siteMap.get(siteKey(slot.parent))?.placement !== "server" ||
          siteMap.get(siteKey(slot.component))?.placement !== "client"
        )
          fail("reference", "slot.ownership");
        if (siteMap.get(siteKey(slot.component))?.client === null)
          fail("reference", "slot.implementation");
        checkOccurrence(slot.occurrence);
        return slot;
      }),
      (item) => siteKey(item.site),
      "slots",
    );
    const regions = unique(
      ownArray(row.regions, "regions", (value) => {
        const region = admittedRow(ADMITTED_REGIONS, value)
          ? (value as UiRegionV1)
          : regionShape(value);
        checkOccurrence(region.occurrence);
        return region;
      }),
      (item) => siteKey(item.site),
      "regions",
    );
    const regionMap = new Map(regions.map((item) => [siteKey(item.site), item]));
    const regionKeys: ReadonlySet<string> = new Set(regionMap.keys());
    for (const region of regions) {
      const seen = new Set([siteKey(region.site)]);
      let parent = region.parent;
      while (parent !== null) {
        const key = siteKey(parent);
        if (seen.has(key) || !regionMap.has(key)) fail("reference", "region.parent");
        seen.add(key);
        parent = regionMap.get(key)!.parent;
      }
    }
    for (const item of [...sites, ...regions]) {
      if (item.errorOwner !== null && regionMap.get(siteKey(item.errorOwner))?.kind !== "Errored")
        fail("reference", "errorOwner");
    }
    const routeIds = strings(row.routeIds, "routeIds");
    const slotKeys = new Set(slots.map((item) => siteKey(item.site)));
    const routes =
      row.routes === undefined
        ? undefined
        : unique(
            ownArray(row.routes, "routes", (value) => {
              const route = admittedRow(ADMITTED_ROUTES, value)
                ? (value as UiRouteV1)
                : routeShape(value);
              const placement =
                route.component === null
                  ? undefined
                  : siteMap.get(siteKey(route.component))?.placement;
              if (route.component !== null && placement === undefined)
                fail("reference", "route.component");
              if (
                (route.render === "server" || route.render === "client") &&
                placement !== route.render
              )
                fail("reference", "route.render");
              if (route.slots.some((site) => !slotKeys.has(siteKey(site))))
                fail("reference", "route.slots");
              if (route.regions.some((site) => !regionKeys.has(siteKey(site))))
                fail("reference", "route.regions");
              return route;
            }),
            (item) => item.routeId,
            "routes",
          );
    if (
      routes !== undefined &&
      (routes.length !== routeIds.length ||
        routes.some((item, index) => item.routeId !== routeIds[index]))
    )
      fail("reference", "routes.roster");
    const plan: UiPlanV1 = Object.freeze({
      revision: 1,
      sourceRosterId,
      compilerInputId: digest(row.compilerInputId, "compilerInputId"),
      nativeDataDigest: digest(row.nativeDataDigest, "nativeDataDigest"),
      entry,
      ...(browserEntryKey === undefined ? {} : { browserEntryKey }),
      modules,
      sites,
      slots,
      regions,
      routeIds,
      ...(routes === undefined ? {} : { routes }),
      ...(row.routeChrome === true ? { routeChrome: true as const } : {}),
      queryUseSiteIds,
      renderAuthority: "permissive-node-managed-reads",
      retention: "ineligible",
    });
    ADMITTED.add(plan);
    return plan;
  } catch (error) {
    if (error instanceof UiPlanError) throw error;
    return fail("shape", error instanceof Error ? error.message : "plan");
  }
}

/** Canonical, domain-separated entry bytes exclude their own enclosing image identity. */
export function encodeUiPlanV1(value: unknown): Uint8Array {
  // Counted so hosts can assert they reuse the issuer digest instead of re-encoding.
  return workTimed("program.encode-ui-plan", () =>
    ENCODER.encode(JSON.stringify([DOMAIN, admitUiPlanV1(value)])),
  );
}
/** The image binds the small plan index and its content-addressed owner rows. */
export function uiPlanImageDigestV1(value: unknown): `b3:${string}` {
  return uiPlanPartsV1(admitUiPlanV1(value)).index.id;
}
export function decodeUiPlanV1(bytes: Uint8Array): UiPlanV1 {
  try {
    const wire: unknown = JSON.parse(DECODER.decode(bytes));
    if (!Array.isArray(wire) || wire.length !== 2 || wire[0] !== DOMAIN) fail("shape", "domain");
    const plan = admitUiPlanV1(wire[1]);
    const canonical = encodeUiPlanV1(plan);
    if (canonical.length !== bytes.length || canonical.some((byte, index) => byte !== bytes[index]))
      fail("shape", "noncanonical-bytes");
    return plan;
  } catch (error) {
    if (error instanceof UiPlanError) throw error;
    return fail("shape", "bytes");
  }
}

export interface BoundUiPlanV1 {
  readonly imageId: ReleaseImageId;
  readonly plan: UiPlanV1;
  /** The plan's image-entry digest (`b3:`), hashed once here; hosts key installs on it. */
  readonly planDigest: string;
  /** Same verified installed material the server host binds for package execution. */
  readonly runtimePackageMaterialIdentity?: string;
}
const BOUND = new WeakSet<BoundUiPlanV1>();

/** Bind only after the existing publisher has included every required entry in its image. */
export async function bindUiPlanV1(input: {
  readonly plan: unknown;
  readonly manifest: ReleaseImageManifest;
  readonly imageId: ReleaseImageId;
  readonly nativeDataBytes: Uint8Array;
  /** The caller's own decode of `nativeDataBytes`, reused instead of decoding them again. */
  readonly nativeData?: NativeSolidDataOperations;
  readonly runtimePackageMaterialIdentity?: string;
}): Promise<BoundUiPlanV1> {
  const plan = admitUiPlanV1(input.plan);
  if ((await releaseImageIdOf(input.manifest)) !== input.imageId) fail("image-binding", "imageId");
  const entries = new Map(input.manifest.entries.map((item) => [item.key, item.digest]));
  const planDigest = uiPlanImageDigestV1(plan);
  if (entries.get(UI_PLAN_ENTRY_KEY) !== planDigest) fail("image-binding", UI_PLAN_ENTRY_KEY);
  if (entries.get(NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY) !== plan.nativeDataDigest)
    fail("image-binding", "nativeDataDigest");
  if (nativeSolidDataOperationsEntryDigestV1(input.nativeDataBytes) !== plan.nativeDataDigest)
    fail("image-binding", "nativeDataBytes");
  const native = input.nativeData ?? decodeNativeSolidDataOperations(input.nativeDataBytes);
  const same = (left: readonly string[], right: readonly string[]) =>
    JSON.stringify([...left].sort(canonicalBytewiseCompare)) ===
    JSON.stringify([...right].sort(canonicalBytewiseCompare));
  if (
    !same(
      plan.routeIds,
      native.routes.map((route) => route.routeId),
    ) ||
    !same(
      plan.queryUseSiteIds,
      native.reads.map((read) => read.queryUseSiteId),
    )
  )
    fail("reference", "nativeData.roster");
  if (plan.routes !== undefined) {
    const params = uiRouteParamsV1(native.router.routes);
    for (const route of plan.routes) {
      const names = params.get(route.routeId);
      if (names === undefined) fail("reference", "nativeData.router");
      if (JSON.stringify(route.params) !== JSON.stringify(names))
        fail("reference", "nativeData.routeParams");
    }
  }
  for (const site of plan.sites) {
    const owner = (site.server ?? site.client)!.declarationSlot;
    if (
      !same(
        site.queryUseSiteIds,
        native.reads.filter((read) => read.ownerId === owner).map((read) => read.queryUseSiteId),
      )
    )
      fail("reference", "nativeData.owner");
  }
  if (
    plan.modules.some((module) => module.side === "server") &&
    !/^b3:[0-9a-f]{32}$/u.test(input.runtimePackageMaterialIdentity ?? "")
  )
    fail("image-binding", "runtimePackageMaterialIdentity");
  for (const module of plan.modules) {
    if (entries.get(module.entryKey) !== module.digest) fail("image-binding", module.entryKey);
  }
  const bound = Object.freeze({
    imageId: input.imageId,
    plan,
    planDigest,
    ...(input.runtimePackageMaterialIdentity === undefined
      ? {}
      : { runtimePackageMaterialIdentity: input.runtimePackageMaterialIdentity }),
  });
  BOUND.add(bound);
  return bound;
}
export function boundUiPlanV1(value: BoundUiPlanV1): BoundUiPlanV1 {
  if (!BOUND.has(value)) fail("image-binding", "bound-plan");
  return value;
}
