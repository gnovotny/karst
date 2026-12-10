import type { AuthoredImportTableId, PatchManifest, RevisionManifest } from "./client-manifest";
import type { PreparedClientInstallationV1, SignalContinuityReportV1 } from "./client-installation";
import type { ObservationReleaseV1 } from "./page-observation";
import type { ReleaseImageId } from "./release-image";
import type {
  ExactReloadIntent,
  ExactReloadPreparationId,
  ExactReloadRecordDigest,
  ReloadScopeId,
} from "./exact-reload-record";
import type { ClientReloadStateCarry, ReloadStateCapsule } from "./reload-state-port";

/** Values admitted in client boot and loader diagnostic envelopes. */
export type ClientDiagnosticParam = string | number | boolean | readonly string[];

export type ClientDiagnosticParams = Record<string, ClientDiagnosticParam>;

/**
 * Validate and detach a diagnostic parameter bag at a client boundary.
 *
 * The returned bag and every string-array value are frozen so a broker or shell cannot retain a
 * mutable reference supplied by a failed operation. Non-finite numbers and values outside the
 * client diagnostic subset are rejected rather than stringified or silently omitted.
 */
export function copyClientDiagnosticParams(value: unknown): ClientDiagnosticParams | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  try {
    const entries: [string, ClientDiagnosticParam][] = [];
    for (const [key, raw] of Object.entries(value)) {
      if (typeof raw === "string" || typeof raw === "boolean") {
        entries.push([key, raw]);
        continue;
      }
      if (typeof raw === "number") {
        if (!Number.isFinite(raw)) return undefined;
        entries.push([key, raw]);
        continue;
      }
      if (!Array.isArray(raw)) return undefined;
      const copied = Array.from(raw);
      if (!copied.every((entry): entry is string => typeof entry === "string")) return undefined;
      entries.push([key, Object.freeze(copied)]);
    }
    return Object.freeze(Object.fromEntries(entries)) as ClientDiagnosticParams;
  } catch {
    return undefined;
  }
}

/**
 * Attribution is REQUIRED, not optional. The optional branch this replaced let a producer
 * report a code with no fault and no repair, and the shell then fabricated
 * `system`/`report-system-fault` for it - a guess presented to the authoring model as the
 * runtime's own verdict. `diagnostics.md` requires every failure to carry explicit fault and
 * typed repair metadata; making the field required is what lets `tsc` hold the producers to it.
 */
export type ClientRevisionBootDiagnostic = Readonly<{
  code: string;
  message: string;
  params: ClientDiagnosticParams;
  fault: "user" | "system";
  repairId: string;
  /**
   * A component boundary contained the error and shows its fallback. The page stays usable, so a
   * cold install does not count it as a boot failure. Local to the document: the transport does
   * not send it.
   */
  contained?: true;
}>;

export type AuthoredDynamicImportRequest = Readonly<{
  tableId: AuthoredImportTableId;
  authoredSpecifier: string;
}>;

export interface ClientServedModuleBroker {
  importServed(
    ref: Readonly<{
      url: string;
      hash: string;
      kind: "library" | "cold-revision" | "delta" | "authored-dynamic";
    }>,
    attribution: Readonly<{ imageId: string; slot?: string }>,
  ): Promise<unknown>;
}

export interface ClientModuleBroker extends ClientServedModuleBroker {
  /** Private compiler binding. Authored source never receives this object. */
  importAuthored(request: AuthoredDynamicImportRequest): Promise<unknown>;
}

export type ClientModuleCost = Readonly<{
  moduleRecords: number;
  emittedUtf8Bytes?: number;
}>;

export type ClientPreparedPatchPolicy = Readonly<{
  disposition: "delta" | "exact-reload";
  costs: Readonly<{ exactSuccessor: ClientModuleCost; deltas: ClientModuleCost }>;
  commit(): void;
  abort(): void;
}>;

export interface ClientPatchPolicyPort {
  preparePatch(
    input: Readonly<{
      imageId: string;
      exactSuccessor: readonly Readonly<{
        url: string;
        hash: string;
        kind: "library" | "cold-revision";
      }>[];
      deltas: readonly Readonly<{ url: string; hash: string; kind: "delta" }>[];
      /**
       * The patch selects or removes a class scope of the installed image or the successor
       * (`PatchManifest.classScopes`): its disposition is `exact-reload` whatever it costs.
       */
      recreatesClassScope?: true;
    }>,
  ): ClientPreparedPatchPolicy;
}

export type ClientExactReloadIntent = ExactReloadIntent;

export type ClientExactReloadPreparation = Readonly<{
  preparationId: ExactReloadPreparationId;
  intent: ExactReloadIntent;
  recordDigest: ExactReloadRecordDigest;
}>;

export interface ClientExactReloadPort {
  readonly reloadScopeId: ReloadScopeId;
  resolveExactReload(
    intent: ClientExactReloadIntent,
  ): Promise<
    Readonly<{ ok: true }> | Readonly<{ ok: false; diagnostic: ClientRevisionBootDiagnostic }>
  >;
  /**
   * `superseded` marks a refusal because a later release took the successor's place (the host's
   * `selection-moved` or `missing`): nothing failed, and the later release's delivery decides.
   */
  prepareExactReload(
    input: Readonly<{
      intent: ClientExactReloadIntent;
      capsule: ReloadStateCapsule;
    }>,
  ): Promise<
    | Readonly<{ ok: true; preparation: ClientExactReloadPreparation }>
    | Readonly<{ ok: false; diagnostic: ClientRevisionBootDiagnostic; superseded?: true }>
  >;
  replaceDocument(preparation: ClientExactReloadPreparation): void;
}

/**
 * Native hydration input for the first root a document mounts. The installer hydrates it exactly once.
 *
 * Structurally the shell grant's `hydration` record (`BootstrapHydrationV1`,
 * `browser-shell/src/project-bootstrap-protocol.ts`), which this package cannot import. The two
 * lists are the server render's own lowering: the browser applies native `clientOnly` to the
 * listed declaration slots and native `Loading` at the listed occurrences while it hydrates, so
 * both sides allocate the same hydration keys. Occurrences are exact references, never DOM
 * positions.
 */
/**
 * The `Symbol.for` key of the Router leave hook the browser shell publishes on the
 * window while a hydrated document's bootstrap is not accepted. The generated native Router entry
 * passes its config through the hook when it is present (client-executor
 * `compile/client-input.ts`); the hook returns the config with a browser history whose leave guard
 * turns a Router navigation into a document navigation before the Router renders its target
 * (browser-shell `guardDocumentNavigation`).
 */
export const NATIVE_ROUTER_LEAVE_HOOK_KEY = "karst.router.document-navigation.v1";

/**
 * The document event that asks the running application's Router to navigate. Helm is outside the
 * Router's context, so it dispatches a cancelable `CustomEvent` with detail `{ path }`: a route
 * path starting with `/`, which a Router with an authored `base` prefixes, and which must stay
 * same-origin. The project Router, generated (client-compiler `nativeRouterNavigateEventSource`)
 * or an interpreted `createRouter` (client-runtime `application-client.ts`), listens on `document`
 * for its own lifetime, calls the Router's `navigate` (so the shell's leave hook and history guards
 * run as for a link click) and cancels the event; an uncancelled event means no Router took it. An
 * already cancelled event and other paths are ignored. UI-island Routers do not listen.
 */
export const APPLICATION_NAVIGATE_EVENT = "host:navigate";

/**
 * The param names a route level's own match holds: those its `path` and its ancestors' paths name
 * (`:name`, `:name?`, `*name`; a bare `*` names none), sorted; `inherited` is the parent level's
 * answer. A level with `children` matches only the part of its path before a splat (Router's
 * `createRoutes`), so its splat and what follows name none. Router hands every level the merged
 * params of the whole match, so a level keys its mount on these names and a child's param change
 * keeps the layouts above it, as stock Router keeps them. A path that is neither a string, a
 * string list nor absent is not read: the answer is undefined, every param. The client runtime
 * mounts interpreted levels by it (`application-client.ts`); the compiled Router's materializer
 * (client-compiler `compile/client-input.ts` `NATIVE_ROUTE_LEVEL_PARAMS_SOURCE`) applies the same
 * rule in generated code.
 */
export function routeLevelParamNamesV1(
  inherited: readonly string[] | undefined,
  path: unknown,
  children: unknown,
): readonly string[] | undefined {
  const paths = path === undefined ? [] : Array.isArray(path) ? path : [path];
  if (inherited === undefined || paths.some((row) => typeof row !== "string")) return undefined;
  const leaf = !children || (Array.isArray(children) && children.length === 0);
  const names = new Set(inherited);
  for (const row of paths as readonly string[])
    for (const segment of row.split("/")) {
      if (segment.startsWith(":")) names.add(segment.slice(1).replace(/\?$/u, ""));
      else if (segment.startsWith("*")) {
        if (!leaf) break;
        if (segment.length > 1) names.add(segment.slice(1));
      }
    }
  return Object.freeze([...names].sort());
}

/**
 * The `Symbol.for` key of the window's Router navigation probes: a `Set` of functions, each
 * answering whether its live Router holds a navigation it wrote and has not settled, while it
 * still shows the previous route (Router's `intent()` is defined). Each Router a Karst image
 * creates adds its probe for its lifetime: the generated native Router (client-executor
 * `compile/client-input.ts`) and an interpreted `createRouter` (client-runtime
 * `application-client.ts`). The page port counts a pending one as an open route attempt
 * (browser-shell `project-page-port.ts`, `routerNavigationPendingV1`).
 */
export const ROUTER_NAVIGATION_PROBES_KEY = "karst.router.navigation-probes.v1";

/** Adds `router`'s probe to `scope`'s set (`ROUTER_NAVIGATION_PROBES_KEY`); answers its removal. */
export function addRouterNavigationProbeV1(
  scope: object,
  router: { readonly intent?: unknown },
): () => void {
  const holder = scope as Record<symbol, Set<() => boolean> | undefined>;
  const probes = (holder[Symbol.for(ROUTER_NAVIGATION_PROBES_KEY)] ??= new Set());
  const probe = (): boolean => typeof router.intent === "function" && router.intent() !== undefined;
  probes.add(probe);
  return () => void probes.delete(probe);
}

/** Whether a live Router of `scope` holds a navigation it has not settled. */
export function routerNavigationPendingV1(scope: object): boolean {
  const probes = (scope as Record<symbol, Set<() => boolean> | undefined>)[
    Symbol.for(ROUTER_NAVIGATION_PROBES_KEY)
  ];
  if (probes === undefined) return false;
  for (const probe of probes) if (probe()) return true;
  return false;
}

/** The hook under `Symbol.for(NATIVE_ROUTER_LEAVE_HOOK_KEY)`: `@solidjs/router`'s own factories. */
export type NativeRouterLeaveHook = <C extends object>(
  config: C,
  browserHistory: () => unknown,
  createBeforeLeave: () => unknown,
) => C;

export interface ClientRevisionHydrationV1 {
  readonly renderId: string;
  /**
   * The bootstrap's server observation evidence: the grant's attempt id,
   * release and promotion cursor (the server rows' `serverCursor`). Hydration installs it before it
   * claims any node; absent, no server node is adopted.
   */
  readonly observation?: Readonly<{
    attempt: string;
    versionId: `b3:${string}`;
    cursor: Readonly<{ epoch: string; seq: number }>;
  }>;
  readonly clientOnlySlots: readonly string[];
  readonly derivedRegions: readonly Readonly<{
    readonly declarationSlot: string;
    readonly siteId: string;
  }>[];
}

/**
 * How the root pass of native hydration ended: the moment `hydrate` returned, before any streamed
 * boundary resumed. `ok: false` means a server node outside every streamed boundary was not
 * claimed or a client node found no server node; the caller rolls the activation back.
 */
export type ClientHydrationRootOutcomeV1 =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; diagnostic: ClientRevisionBootDiagnostic }>;

/**
 * How native hydration of a cold root ended.
 *
 * `ok: false` means the browser did not claim every server-rendered node: Solid's production
 * hydration clones a detached node on a key miss without an error, so the page looks right and is
 * dead. Before the root committed the caller rolls the activation back and renders fresh; after it
 * committed (a late streamed boundary) the caller reports it and keeps the page.
 *
 * `failedBoundaries` are the server's failed async fragments (`_$HY.r["<id>_fr"]` settled
 * rejected, including fragments Solid's truncation sweep failed), final at hydration end. Each
 * renders fresh in the browser; `recovered(id)` resolves once that fresh render has settled and
 * never resolves while it has not.
 */
export type ClientHydrationOutcomeV1 =
  | Readonly<{
      ok: true;
      failedBoundaries: readonly string[];
      recovered(boundary: string): Promise<void>;
    }>
  | Readonly<{ ok: false; diagnostic: ClientRevisionBootDiagnostic }>;

/**
 * Ports `bootClientRevision` receives.
 *
 * Homed here so the browser-shell glue and its tests share one signature.
 * `browser-shell/src/**` must not import `@karst/client-compiler`; putting the
 * contract on `@karst/atlas` is what lets `tsc` fail on drift. `mount` is
 * `object` because this package is node-typed; the shell narrows it to
 * `HTMLElement` at the call site.
 */
export interface ClientRevisionBootPorts {
  readonly moduleBroker: ClientModuleBroker;
  /** Stable shell-owned record; shared by cold, patch and program library loading. */
  readonly libraryTracker?: import("./ecosystem-library-identities").DocumentLibraryTrackerV1;
  readonly mount: object;
  readonly report: (d: ClientRevisionBootDiagnostic) => void;
  /**
   * A boot finished, a patch landed code, or a retry recovered the reads the server could not be
   * reached for (`reads`), and no slot's latest run threw.
   */
  readonly failuresHealed?: (after: "boot" | "landing" | "reads") => void;
  /**
   * The running application stopped after its boot's mount settled (its interpreted instance
   * stopped, with `fault`): its root unmounted and the page shows nothing. Called after the stop's
   * diagnostic was reported; a stop during the boot fails the boot instead.
   */
  readonly stopped?: (fault: "user" | "system") => void;
  /**
   * Required host-attached server-operation ingress. Typed as `object` so this
   * package does not import `@karst/client-runtime`; the shell glue narrows it
   * to `InvocationTransportPort` and forwards that exact object on cold and
   * patch. Missing or invalid authority is a caller defect, not operation-free
   * success.
   */
  readonly invocation: object;
  /** Verified publication slot hashes represented by the cold module, for later delta selection. */
  readonly initialSlotHashes?: ReadonlyMap<string, string>;
  /**
   * The cold image's module scopes that declare a class (`PatchManifest.classScopes`), for a later
   * patch that recreates or removes one of them.
   */
  readonly initialClassScopes?: readonly string[];
  /** Host-owned query facet. Kept opaque here and never exposed to authored modules. */
  readonly query?: object;
  /** Patch policy/control seam. It is not exposed to authored modules. */
  readonly patchPolicy?: ClientPatchPolicyPort;
  /**
   * Physical exact-replacement seam. Library-hash and inapplicable same-project
   * successors replace the document only through this port. There is no bare
   * `reload` member on this contract.
   */
  readonly exactReload?: ClientExactReloadPort;
  /**
   * The reload carry across exact replacement.
   *
   * Exact replacement kills the document, and everything the lane holds dies
   * with it. This member is the only thing that crosses: the host's
   * storage-backed port. The lane hands an identity capsule to
   * {@link ClientExactReloadPort.prepareExactReload} before replacement and
   * imports it inside the next certified activation.
   *
   * A CAPSULE IS NOT AUTHORITY. It names a project, a predecessor image and a
   * continuity policy. Certified activation remains the only thing that makes a
   * revision run; the importer treats a capsule as data it may refuse.
   */
  readonly reloadState?: ClientReloadStateCarry;
  /**
   * Hydrate the server-rendered mount instead of rendering into it. Honoured only for the first
   * root of a document (no predecessor root or store); a replacement renders.
   */
  readonly hydration?: ClientRevisionHydrationV1;
  /** Interpreted client delivery; read when a manifest names an interpreted NF record. */
  readonly interpreted?: ClientInterpretedDeliveryPortV1;
  /**
   * The project release these ports serve (its `versionId` and the revision's client image): the
   * page observation's project basis for everything the revision installs, compiled and
   * interpreted. Absent: its rows resolve `basis-unknown`.
   */
  readonly release?: ObservationReleaseV1;
  /**
   * The opaque server-side value the release was delivered with (`ProjectBrowserReleaseEventV1`'s
   * `serverSide`). After a switch the page reads a query with no live binding again unless the
   * value is known and equals the one its answers were read under. Absent: unknown.
   */
  readonly serverSide?: string;
}

/**
 * Interpreted client delivery. A revision whose manifest names an
 * interpreted NF record installs it as data: an opening reads the record and its units from
 * their content URLs, verifies each against its id once and retains it by id; a release patch
 * requests the successor message against the record the page runs and applies it with the ESM
 * patch in one transaction.
 */
export interface ClientInterpretedDeliveryPortV1 {
  /** Read one client data file (a record or a unit). Default: `fetch(ref.url)`. */
  readonly read?: (ref: Readonly<{ url: string; hash: string }>) => Promise<Uint8Array>;
  /**
   * The successor message for the release whose manifest names `want`, computed against `have`
   * (the record the page runs, or null). Absent: a patch that names an interpreted record refuses.
   */
  readonly successor?: (
    request: Readonly<{ have: string | null; want: string }>,
  ) => Promise<Uint8Array>;
}

export interface ClientRevisionBootResult {
  /**
   * Solid-owned disposal of this cold boot. The shell calls it when discarded
   * staging is not last-good. Idempotent; no-ops if this boot is no longer live.
   */
  dispose?(): void;
}

/**
 * A cold image whose immutable modules are loaded but whose authored graph has
 * not run. Reveal is synchronous and retains the exact predecessor until the
 * host commits its exact head and calls finalize.
 */
export interface ClientColdActivationHandle {
  readonly imageId: ReleaseImageId;
  reveal(): void;
  finalize(): ClientRevisionBootResult;
  rollback(): void;
  /** Convenience for callers with no separate exact-head transaction. */
  commit(): ClientRevisionBootResult;
  /**
   * Settles after `reveal`. `undefined` when this activation rendered rather than hydrated,
   * including a reveal that failed before mounting. A hydrating reveal settles when native
   * hydration has ended, which can be after `reveal` returns (async boundaries resume later).
   */
  settleHydration?(): Promise<ClientHydrationOutcomeV1 | undefined>;
  /**
   * Settles after `reveal`, as `settleHydration` does, but with the root pass only: for a
   * hydrating reveal, as soon as `hydrate` returned (the root commits before streamed
   * boundaries arrive).
   */
  settleRootHydration?(): Promise<ClientHydrationRootOutcomeV1 | undefined>;
}

/**
 * A caller-owned change that joins one prepared reveal,
 * so it shares the reveal's synchronous continuation:
 *
 * - `commit` runs once the reveal starts, before any successor body runs;
 * - `settle` runs once the successor is installed, after the native commit and its signal
 *   continuity are final, before anything else reads the successor (attachments refresh their
 *   scope here);
 * - `revert` runs when the reveal fails, before any predecessor body runs again, so the restored
 *   bodies read what the participant had before `commit`;
 * - `abort` runs when the reveal fails, after the predecessor is restored and its native state
 *   seeded again, with the predecessor installed.
 *
 * Exactly one of `settle` and `abort` follows a `commit`. None may throw; a throw is ignored and
 * never changes the reveal's outcome.
 */
export interface ClientRevealParticipant {
  commit(): void;
  settle?(): void;
  revert?(): void;
  abort(): void;
}

/**
 * Named patch transaction. `applyPatch` prepares the successor without changing
 * live last-good DOM, hosts, children, or `installedImageId`. `commit`
 * is the only reveal. `abort` drops a prepared successor and leaves last-good.
 * A caller that needs a reversible reveal must use a cold activation in a
 * separate host; slot-body recomputation disposes the predecessor run.
 */
export interface ClientPatchHandle {
  readonly imageId: ReleaseImageId;
  /** Slots that prepared a successor body. Empty when prepare failed every delta. */
  readonly landed: readonly string[];
  /** Delivery diagnostics from prepare. Empty on a fully prepared successor. */
  readonly failed: readonly Readonly<{
    code: string;
    params: ClientDiagnosticParams;
    fault: "user" | "system";
    repairId: string;
  }>[];
  /** The current document requested exact replacement and must not report this image installed. */
  readonly replacementRequested?: true;
  readonly refused?: boolean;
  continuity?(): SignalContinuityReportV1 | undefined;
  /**
   * Reveal and commit. Fallible: a successor-body throw restores the
   * predecessor before it ran; a later exact-head refusal is terminal for this
   * in-place transaction and must not be reported as retained last-good.
   * `participant` joins the one reveal; a handle that reveals nothing never calls it.
   */
  commit(participant?: ClientRevealParticipant): void;
  /** Drop a successor that has not been revealed. */
  abort(): void;
}

export type ApplyClientPatch = (
  manifest: PatchManifest,
  ports: ClientRevisionBootPorts,
) => Promise<ClientPatchHandle>;

export type BootClientRevision = (
  manifest: RevisionManifest,
  ports: ClientRevisionBootPorts,
) => Promise<ClientRevisionBootResult>;

export type PrepareClientRevision = (
  manifest: RevisionManifest,
  ports: ClientRevisionBootPorts,
) => Promise<ClientColdActivationHandle>;

export type PrepareClientPatchInstallation = (
  manifest: PatchManifest,
  ports: ClientRevisionBootPorts,
) => Promise<PreparedClientInstallationV1<Omit<ClientRevisionBootDiagnostic, "message">>>;
