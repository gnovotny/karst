import {
  interpretedSlotPorts,
  type InterpretedSlotRegistration,
  type InterpretedSlotSuccessor,
} from "../interpreted-slot-successor";
import type { ClientGraphTransaction } from "../application-client";
import {
  assertSiteTable,
  copyClientDiagnosticParams,
  type AuthoredSiteRef,
  type ClientPatchHandle,
  type ClientRevealParticipant,
  type ClientDiagnosticParams,
  type ClientPatchPolicyPort,
  type ClientPreparedPatchPolicy,
  type ClientExactReloadPort,
  type AuthoredProjectNamespace,
  type PatchDelta,
  type PatchManifest,
  type ReleaseImageId,
  type ClientServedModuleBroker,
  type ReloadLineage,
  type RuntimeSignalPlanV1,
  type NativeServerIdentitiesV1,
  type SignalContinuityReportV1,
  type SiteTable,
  type SlotId,
} from "@karst/atlas";
import { workCount, workMark } from "@karst/crypto/work";

import { enqueueClientTask } from "./boot";
import {
  ADMITTED_SERVER_OPERATION_BINDER,
  ADMITTED_SERVER_OPERATION_BINDER_REFUSAL,
  GENERATED_ROOT_CLIENT_ONLY,
  GENERATED_ROOT_FAULT_PORT,
  MANAGED_QUERY_READ_BINDER,
  MANAGED_ROUTER_ACTION_BINDER,
  NATIVE_ROUTER_QUERY_BINDER,
  isAdmittedServerOperationBinderRefusal,
  type AdmittedServerOperationBinder,
  type BeginManagedRouterActionBindings,
  type BeginNativeRouterQueryBindings,
  type ManagedRouterActionBinder,
  type ManagedRouterActionBindingTransaction,
  type NativeRouterQueryBinder,
  type NativeRouterQueryBindingTransaction,
} from "../image-shared/module-execution";
import { beginAttachmentReveal, type AttachmentRevealAttempt } from "./attachment-port";
import { isClientExecutionError } from "../execution-error";
import { ClientCommitSettlementError, ClientExecutionError, endServerCodeFaults } from "./faults";
import {
  assertRetainedNativeRouterQueryBindings,
  beginNativeRouterQueryBindings,
  managedQueryReadBinderFor,
} from "./managed-query-read";
import { currentClient, entryIsDefined, type ClientModuleExecutionContext } from "./install";
import { collectProviderRemounts, type ProviderRemount } from "./child-owner";
import { compiledObservationOf } from "./compiled-observation";
import { KST_ACTIVATION_TRANSACTION_FAILED } from "./patch-codes";
import { beginPatch } from "./patch-transaction";
import type { PatchTransaction } from "./patch-transaction";
import { registryForStore } from "./registry";
import {
  beginSignalContinuityAttempt,
  type SignalContinuityAttempt,
} from "./signal-continuity-install";
import { validateRuntimeSignalPlan } from "./signal-origin";
import { setSiteModuleUrl } from "./sites";
import { migrationAnchors, type MigrationRows } from "./site-migration";
import {
  beginClientReactiveStimulus,
  endClientReactiveStimulus,
  withClientReactiveSuccessor,
} from "./reactive-journal";
import { containGeneratedRootFault, installClientExecutionErrorHandler } from "./unhandled-error";
import { ClientOnlyAfterHydration } from "./client-only";
import { buildReloadCapsule } from "./reload-carry";
import { isPermanentReactiveHalt } from "solid-js/instrument";

export class LoaderFailure extends Error {
  constructor(
    readonly slot: SlotId,
    readonly url: string,
    readonly hash: string,
    readonly kind: "fetch" | "evaluate" | "shape" | "dead-url" | "removed",
    readonly retryOf?: string,
  ) {
    super(`patch loader ${kind}: ${slot} (${url}, ${hash})`);
    this.name = "LoaderFailure";
  }
}

/** Attribution is required here for the same reason as `ClientRevisionBootDiagnostic`. */
export type LoaderDiagnostic = Readonly<{
  code: string;
  params: ClientDiagnosticParams;
  fault: "user" | "system";
  repairId: string;
  /** A component boundary reported it and shows its fallback (`ClientRevisionBootDiagnostic`). */
  contained?: true;
}>;

/** Translate only a diagnostic-shaped broker refusal into the client report contract. */
export function moduleBrokerDiagnostic(error: unknown): LoaderDiagnostic | undefined {
  if (error === null || typeof error !== "object") return undefined;
  const shaped = error as {
    readonly code?: unknown;
    readonly fault?: unknown;
    readonly repairId?: unknown;
    readonly params?: unknown;
    readonly repair?: {
      readonly id?: unknown;
      readonly params?: unknown;
    };
  };
  if (typeof shaped.code !== "string" || (shaped.fault !== "user" && shaped.fault !== "system"))
    return undefined;
  const repairId = typeof shaped.repairId === "string" ? shaped.repairId : shaped.repair?.id;
  const params = shaped.params ?? shaped.repair?.params;
  if (typeof repairId !== "string") return undefined;
  const copiedParams = copyClientDiagnosticParams(params);
  if (copiedParams === undefined) return undefined;
  return {
    code: shaped.code,
    fault: shaped.fault,
    repairId,
    params: copiedParams,
  };
}

// ---------------------------------------------------------------------------
// Runtime signal correspondence — the loader's half (client-delivery.md, Runtime signal continuity).
// ---------------------------------------------------------------------------

const KST_SIGNAL_STATE_REINITIALIZED = "KST_SIGNAL_STATE_REINITIALIZED";
const KST_SIGNAL_INSTALLATION_INCONSISTENT = "KST_SIGNAL_INSTALLATION_INCONSISTENT";
const KST_ROLLBACK_STATE_REINITIALIZED = "KST_ROLLBACK_STATE_REINITIALIZED";

/**
 * The sentinel `LoaderDiagnostic.repairId` for a registry row whose repair cell is `—`.
 *
 * `LoaderDiagnostic.repairId` is a required string, and the frozen `KST_SIGNAL_STATE_REINITIALIZED` row lists no repair,
 * so the field must say "none" rather than name one. `""` is this repository's existing spelling
 * of that (`browser-shell/src/product-boot.ts` `documentHostDiagnostic` and `bootDiagnosticFor`,
 * which drops the `repair` key entirely when it sees `""`), and every shell hop that carries a
 * loader diagnostic now does the same.
 *
 * Naming a repair instead would be a fabrication with real consequences: the registry has
 * `repairId: null` for KST_SIGNAL_STATE_REINITIALIZED, `authoring-surface/src/authoring-results-v2.ts` THROWS "has no registered
 * repair" when a repair is supplied for such a row, and `atlas/src/client-boot.ts` documents
 * exactly this guess as the defect required attribution exists to prevent.
 */
const NO_REPAIR = "";

/**
 * One line per reset row: the authored address, then the reason.
 *
 * The address is spelled the way the project service's own roster helpers spell it, so a row printed here
 * and a row printed beside the roster name the same site. It is NOT the roster id — that is the
 * same for every row of one report and would only make the payload bigger.
 */
function authoredSiteText(ref: AuthoredSiteRef): string {
  const container = ref.container;
  if (container.kind === "module") return `${container.modulePath}/${ref.siteId}`;
  const declaration = container.declaration;
  const local =
    declaration.scope === "component"
      ? `${declaration.componentName}.${declaration.localName}`
      : declaration.localName;
  return `${declaration.modulePath}#${local}/${ref.siteId}`;
}

/**
 * The non-blocking rows a successful install publishes from its continuity report.
 *
 * NON-BLOCKING MEANS EXACTLY THIS: they are emitted after `installedImageId` has advanced and
 * `policy.commit()` has run, so nothing downstream can read them as a failed install. They travel
 * on the same channel as every other loader row (`report` plus `ClientPatchHandle.failed`) because
 * no caller anywhere treats a non-empty `failed` as failure — it is the delivery-diagnostic list,
 * and `commit()`/`abort()` are what decide the transaction.
 */
function continuityNotices(report: SignalContinuityReportV1): readonly LoaderDiagnostic[] {
  const rows: LoaderDiagnostic[] = [];
  if (report.totalResets > 0) {
    rows.push({
      code: KST_SIGNAL_STATE_REINITIALIZED,
      fault: "user",
      repairId: NO_REPAIR,
      params: Object.freeze({
        transferred: String(report.transferred),
        totalResets: String(report.totalResets),
        // WHY `listed` IS PUBLISHED BESIDE `totalResets`. Not every reset has an authored
        // address to print. `untagged-creation` is the ordinary case: the creation is missing
        // from `origins` precisely because the compiler could not tag it, and the key plan's
        // `untagged` rows carry `site: null` for a wrapped-but-unaddressed creation — so a real
        // plan routinely produces `listed: "0", totalResets: "2", truncated: "true"`. Printing
        // the listed count makes that an ordinary, readable report instead of a list that looks
        // truncated for no visible reason. `truncated` keeps its frozen meaning: this list is
        // not every reset.
        listed: String(report.resets.length),
        truncated: String(report.truncated),
        contradictions: String(report.contradictions),
        // Already canonically ordered and capped at 64 by the report itself.
        resets: Object.freeze(
          report.resets.map((row) => `${authoredSiteText(row.declaration.ref)}|${row.reason}`),
        ),
      }),
    });
  }
  // One row per second claimant of an already transferred group (`single-shot-contradicted`). The
  // params are the frozen row's `{kind}` and nothing else, so the rows are indistinguishable and
  // the count is what carries — but each contradiction is its own diagnostic. `report-system-fault`
  // here is the KST_SIGNAL_INSTALLATION_INCONSISTENT row's OWN registered repair, not a default.
  for (let index = 0; index < report.contradictions; index += 1) {
    rows.push({
      code: KST_SIGNAL_INSTALLATION_INCONSISTENT,
      fault: "system",
      repairId: "report-system-fault",
      params: Object.freeze({ kind: "single-shot-contradicted" }),
    });
  }
  return rows;
}

/**
 * One KST_CLIENT_STATE_RESET row per context provider the reveal mounted again because its run
 * passed another `value` (`collectProviderRemounts`): the children it passes restarted their state.
 * Fields follow the interpreted client's reset row; `index` counts that declaration's remounted
 * providers in this reveal, and `binding` is absent because a site record carries no tag name.
 */
function providerRemountNotices(rows: readonly ProviderRemount[]): readonly LoaderDiagnostic[] {
  const counts = new Map<string, number>();
  return rows.map(({ declaration, site }) => {
    const index = counts.get(declaration) ?? 0;
    counts.set(declaration, index + 1);
    return {
      code: "KST_CLIENT_STATE_RESET",
      fault: "user",
      repairId: "inspect-state-reset",
      params: Object.freeze({
        declaration,
        primitive: "context-provider",
        index,
        derived: false,
        site,
      }),
    };
  });
}

/**
 * The rollback row a failed reveal publishes beside its failure: which predecessor cells came back
 * on their authored initializers instead of their pre-attempt values.
 *
 * Its own code, not KST_SIGNAL_STATE_REINITIALIZED: that row is success metadata on an installed result, and this one
 * rides on a failed install. Same informational, repair-less shape, and nothing when every
 * re-created cell was restored.
 */
function rollbackNotices(report: SignalContinuityReportV1): readonly LoaderDiagnostic[] {
  if (report.totalResets === 0) return [];
  return [
    {
      code: KST_ROLLBACK_STATE_REINITIALIZED,
      fault: "user",
      repairId: NO_REPAIR,
      params: Object.freeze({
        restored: String(report.transferred),
        totalResets: String(report.totalResets),
        listed: String(report.resets.length),
        truncated: String(report.truncated),
        resets: Object.freeze(
          report.resets.map((row) => `${authoredSiteText(row.declaration.ref)}|${row.reason}`),
        ),
      }),
    },
  ];
}

type SiteApplicationPlan = MigrationRows;

/**
 * The site plan to run a retry against when it was derived against a failed image B whose own
 * migration was rolled back, so this document still holds the installed image A's occupancy.
 *
 * WHY THE RETRY'S PLAN ALONE IS WRONG. It names B's runtime paths. When B's plan renamed or
 * disposed anything, A's live instances sit at other paths: a failed edit of `App` that dropped
 * two usages renames `<Stable />` from `s6` to `s4` in B, and the retry renames it back from `s4`
 * to `s6`. Applied to A, that retry moves A's `s4` (another component) onto A's live `s6`.
 *
 * WHAT RUNS INSTEAD. Every A chain that B's plan disposes or renames is disposed; every other A
 * chain is where B had it, so the retry's own rows apply to it unchanged. That is B-then-retry on
 * each chain, except that a chain B would have renamed gets a fresh instance rather than a
 * two-step translation. The signal plan on this lineage already resets every origin
 * (`retainedChainResetPlan`), so the only extra reset is DOM state of those renamed chains. A
 * retry target stays free: its B occupant is A's same-path chain, which the retry moves or
 * disposes, or a chain B renamed in, whose A source is disposed here.
 */
function retainedChainApplicationPlan(
  failed: SiteApplicationPlan,
  retry: SiteApplicationPlan,
): SiteApplicationPlan {
  const disposals = new Map<string, SiteApplicationPlan["disposals"][number]>();
  for (const row of [
    ...failed.disposals,
    ...failed.renames.map((rename) => ({
      path: rename.from,
      declarationSlot: rename.declarationSlot,
    })),
    ...retry.disposals,
  ]) {
    disposals.set(JSON.stringify([row.declarationSlot, row.path]), Object.freeze(row));
  }
  // Both plans are anchored at the entry's root; carry that domain, which the bindings no longer do.
  return Object.freeze({
    renames: retry.renames,
    disposals: Object.freeze([...disposals.values()]),
    anchors: new Set([...migrationAnchors(failed), ...migrationAnchors(retry)]),
  });
}

/**
 * The plan to validate and run an install against when this document's installed image is NOT
 * the manifest's predecessor.
 *
 * WHEN THAT HAPPENS. `applicability()` admits a manifest whose predecessor is `failedSuccessorId`
 * — a covering retry that heals a partly-landed image in place — and one whose `retryOfImageId`
 * is the installed image. Such a plan was derived against the FAILED image B while this document
 * is still running A. Two things then have to give:
 *
 *   1. its `preserved` references name B's inventory, which A's installed plan does not list, so
 *      validating them would refuse the retry outright and every later manifest on that lineage
 *      with it. Nothing about state preservation may cancel an update.
 *   2. nothing may actually transfer. `_$origin` tokens are positional ordinals per declaration,
 *      so A's live tokens carry no guarantee of meaning the same authored signals as a plan
 *      written for B — the same permuted-token hazard the rollback has.
 *
 * Rewriting every predecessor to `none` / `retained-chain-reset` answers both with one object:
 * there is no `preserved` reference left to refuse, the matcher resets every origin instead of
 * transferring, and the reset is REPORTED rather than silent. The frozen reason is the right one:
 * the chain from the installed image to this successor runs through an image that failed.
 *
 * The duplicate-origin and `key-plan` refusals are untouched — they are facts about the plan
 * itself, not about which image it was derived against.
 *
 * `installedSignalPlan` still becomes the manifest's REAL plan on success, so the next manifest
 * on the healed lineage preserves normally.
 */
function retainedChainResetPlan(source: RuntimeSignalPlanV1): RuntimeSignalPlanV1 {
  const reset = Object.freeze({
    kind: "none" as const,
    reason: "retained-chain-reset" as const,
  });
  return Object.freeze({
    ...source,
    origins: Object.freeze(
      source.origins.map((row) => Object.freeze({ ...row, predecessor: reset })),
    ),
  });
}

/**
 * A prepared patch, plus the two things a `ClientInstallationResultV1` needs that
 * `ClientPatchHandle` does not carry.
 *
 * `refused` is the preparation arm: nothing executed and the predecessor is untouched.
 * `continuity` is the report of the one reveal, and is defined only after `commit()` returned.
 */
export type PreparedPatchHandle = ClientPatchHandle & {
  /** The authenticated compiler recipe is unchanged on a direct installed successor. */
  readonly retainsExecution?: true;
  /** Preparation refused or never reached a reveal; `commit()` is a no-op. */
  readonly refused: boolean;
  /** The continuity report of the one reveal. `undefined` until `commit()` has succeeded. */
  readonly continuity: () => SignalContinuityReportV1 | undefined;
};

export interface PatchLoader {
  applyPatch(m: PatchManifest): Promise<{ landed: SlotId[]; failed: LoaderDiagnostic[] }>;
  prepareBindingOnlySuccessor(
    input: Readonly<{
      predecessorImageId: ReleaseImageId;
      successorImageId: ReleaseImageId;
      signalPlan: RuntimeSignalPlanV1;
      /** B's server identity table: every retained closure's source keys must exist in it. */
      identities: NativeServerIdentitiesV1;
    }>,
  ): Readonly<{ commit(): void; abort(): void }>;
  dispose(): void;
  readonly slotHashes: ReadonlyMap<SlotId, string>;
  readonly installedImageId: ReleaseImageId | null;
  /**
   * The signal plan published with the installed image. It moves exactly where
   * `installedImageId` moves, so a refused, aborted or failed install leaves the predecessor's
   * plan installed and the next manifest's `preserved` references are validated against it.
   */
  readonly installedSignalPlan: RuntimeSignalPlanV1 | undefined;
  readonly failedSuccessorId: ReleaseImageId | null;
  /**
   * True while `failedSuccessorId` names a prepared reveal that failed and restored the installed
   * image whole: every slot runs its last-good body again, so the installed image is exactly
   * installed although a covering retry is still owed. False after a partly landed live apply.
   */
  readonly predecessorRestored: boolean;
  readonly failedSlots: ReadonlySet<SlotId>;
  /**
   * Last same-project image this document tried to reveal or was refused correspondence
   * for. Prepare and abort do not move it; commit success, a reveal that was
   * actually attempted and threw, and roster-refuse do. A failed or partial
   * prepare that never attempted reveal must not move it or `failedSuccessorId`.
   */
  readonly lastObservedImageId: ReleaseImageId | null;
  /**
   * Count of successor reveals this loader has started: a live apply, a prepared commit, or a
   * binding-only commit. It moves BEFORE any successor body or binding becomes visible, and it
   * never moves back, including when the reveal then fails and rolls back. A reader that must
   * never observe a successor slot through a predecessor binding (the program client binding)
   * compares it; `installedImageId` alone advances only after the reveal succeeded.
   */
  readonly revealGeneration: number;
  /**
   * True while a live `applyPatch` is queued or running: live mode lands successor bodies as their
   * modules resolve, so until it settles the registry holds slots of no single image.
   */
  readonly liveApplyInFlight: boolean;
}

/**
 * The successor a prepared or binding-only reveal starts, for a program client
 * binding that follows it instead of stopping. `changedSlots` are the slots the reveal writes,
 * adds or removes; every other slot keeps its body.
 */
export interface ClientRevealSuccessor {
  readonly imageId: ReleaseImageId;
  /** `revealGeneration` after this reveal started. */
  readonly generation: number;
  readonly changedSlots: ReadonlySet<SlotId>;
}

/** Run one side of a reveal participant; a throw never changes the reveal. */
function settleParticipant(
  participant: ClientRevealParticipant,
  side: "commit" | "settle" | "revert" | "abort",
): void {
  try {
    participant[side]?.();
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
  }
}

/**
 * Whether every project namespace `successor` names is one the document installed, row for row.
 *
 * A namespace thunk (what a project `import()` resolves) is registered by the cold module only,
 * and its text is fixed by its manifest row: the target's path and export list. A patch installs
 * none. So a successor row that is not an installed row (an export added, removed or changed in
 * kind in a dynamically imported file, or a first `import()` of a file) has no correct thunk in
 * this document: the import would resolve the booted export list, or nothing. Such a patch needs
 * the reload a changed library needs. A row the successor dropped keeps its thunk, unused.
 */
export function projectNamespacesInstalled(
  installed: readonly AuthoredProjectNamespace[] | undefined,
  successor: readonly AuthoredProjectNamespace[] | undefined,
): boolean {
  if (successor === undefined || successor.length === 0) return true;
  const key = (row: AuthoredProjectNamespace): string =>
    JSON.stringify([
      row.namespaceId,
      row.path,
      row.exports.map((entry) => [entry.authored, entry.emitted]),
    ]);
  const rows = new Set((installed ?? []).map(key));
  return successor.every((row) => rows.has(key(row)));
}

export const PATCH_LOADER_DEFAULTS = Object.freeze({
  beginPatch,
  installErrorHandler: installClientExecutionErrorHandler,
});

export function createPatchLoader(opts: {
  initialImageId: ReleaseImageId;
  /** Whole-root certified boot supplies this; projected island inputs have no whole-link recipe. */
  initialCompilerExecutionId?: string;
  /**
   * Whether the successor's library would put a second instance of a module in this document;
   * such a successor is an exact replacement.
   */
  libraryReloadRequired: (m: PatchManifest) => boolean;
  /** The booted revision's `manifest.projectNamespaces`: the namespace thunks this document holds. */
  initialProjectNamespaces?: readonly AuthoredProjectNamespace[] | undefined;
  /** The booted revision's `manifest.signalPlan`, if it carried one. */
  initialSignalPlan?: RuntimeSignalPlanV1 | undefined;
  /** Hashes of the modules evaluated at cold boot, for choosing only changed successor bodies. */
  initialSlotHashes?: ReadonlyMap<SlotId, string> | undefined;
  /** The booted image's module scopes that declare a class (`PatchManifest.classScopes`). */
  initialClassScopes?: readonly SlotId[] | undefined;
  moduleBroker: ClientServedModuleBroker;
  patchPolicy?: ClientPatchPolicyPort;
  exactReload?: ClientExactReloadPort;
  report: (d: LoaderDiagnostic) => void;
  failuresHealed?: () => void;
  beginPatch?: typeof beginPatch;
  installErrorHandler?: typeof installClientExecutionErrorHandler;
  admittedServerOperationBinder?: AdmittedServerOperationBinder;
  /** Query references retain their GET transport across warm installation. */
  admittedServerQueryBinder?: AdmittedServerOperationBinder;
  managedRouterActionBinder?: ManagedRouterActionBinder;
  beginManagedRouterActionBindings?: BeginManagedRouterActionBindings;
  beginManagedActionSuccessorBindings?: (
    identities: NativeServerIdentitiesV1,
  ) => ManagedRouterActionBindingTransaction;
  assertNativeQuerySuccessorBindings?: (identities: NativeServerIdentitiesV1) => void;
  beginNativeRouterQueryBindings?: BeginNativeRouterQueryBindings;
  /**
   * Called synchronously when a successor reveal starts (`revealGeneration` moves), before any
   * successor body or binding is visible. The program client binding's supersession signal.
   * A prepared or binding-only commit passes its successor; a live apply passes
   * nothing, because it lands bodies as their modules resolve and no slot set describes it.
   */
  onRevealStart?: (successor?: ClientRevealSuccessor) => void;
  /** Called once a successor is installed, before its reveal participant settles. */
  onInstalled?: (imageId: ReleaseImageId) => void;
  /**
   * The record the document's interpreted graph runs (undefined: none). A release passed
   * without an interpreted successor applies only when this is the record its manifest names.
   */
  runningInterpretedRecord?: () => string | undefined;
}): PatchLoader {
  const ports = {
    beginPatch: opts.beginPatch ?? PATCH_LOADER_DEFAULTS.beginPatch,
    installErrorHandler: opts.installErrorHandler ?? PATCH_LOADER_DEFAULTS.installErrorHandler,
  };
  const slotHashes = new Map<SlotId, string>(opts.initialSlotHashes);
  /** The installed image's class scopes; moves with `installedImageId` on each install. */
  let installedClassScopes: ReadonlySet<SlotId> = new Set(opts.initialClassScopes);
  let installedImageId: ReleaseImageId | null = opts.initialImageId;
  let installedCompilerExecutionId = opts.initialCompilerExecutionId;
  let installedSignalPlan: RuntimeSignalPlanV1 | undefined = opts.initialSignalPlan;
  let failedSuccessorId: ReleaseImageId | null = null;
  /**
   * A successor whose exact reload the host refused because a later release took its place. While
   * it is `failedSuccessorId` the reload stamp leaves it out: a capsule naming it could reach only
   * a later release's document, whose write set need not cover its failed slots, and would be
   * refused there. A covering retry still applies in place.
   */
  let supersededSuccessorId: ReleaseImageId | null = null;
  let predecessorRestored = false;
  let revealGeneration = 0;
  let liveApplies = 0;
  const startReveal = (successor?: Omit<ClientRevealSuccessor, "generation">): void => {
    revealGeneration += 1;
    // Code landed: a server code fault a component meets from here on is reported again.
    endServerCodeFaults();
    opts.onRevealStart?.(
      successor === undefined
        ? undefined
        : Object.freeze({ ...successor, generation: revealGeneration }),
    );
  };
  let failedSlots = new Set<SlotId>();
  /**
   * The site plan the failed successor ran when its migration was rolled back, so the live
   * occupancy is still the installed image's. It is the EFFECTIVE plan, already composed when the
   * failed successor was itself such a retry, so it always maps the installed occupancy. See
   * `retainedChainApplicationPlan`.
   */
  let rolledBackPlan: SiteApplicationPlan | undefined;
  let lastObservedImageId: ReleaseImageId | null = opts.initialImageId;
  let disposed = false;
  let openHandle: ClientPatchHandle | null = null;
  let openBindingOnlyHandle: { abort(): void } | null = null;

  const errorHandler = ports.installErrorHandler({ emit: opts.report });

  function observe(imageId: ReleaseImageId): void {
    lastObservedImageId = imageId;
  }

  function abortOpenHandle(): void {
    const binding = openBindingOnlyHandle;
    openBindingOnlyHandle = null;
    binding?.abort();
    if (openHandle === null) return;
    const handle = openHandle;
    openHandle = null;
    handle.abort();
  }

  function emit(diagnostic: LoaderDiagnostic, into: LoaderDiagnostic[]): void {
    into.push(diagnostic);
    opts.report(diagnostic);
  }

  function deliveryDiagnostic(
    m: { readonly imageId?: ReleaseImageId },
    kind: "reload-required" | "shape" | "fetch" | "evaluate" | "dead-url" | "inapplicable",
    slot?: SlotId,
    delta?: PatchDelta,
    mismatch?: Readonly<{ expected: string; found: string }>,
  ): LoaderDiagnostic {
    return {
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      fault: "system",
      repairId: "report-system-fault",
      params: {
        kind,
        imageId: m.imageId ?? "",
        fault: kind === "evaluate" ? "user" : "client",
        ...(slot === undefined ? {} : { slot }),
        ...(mismatch === undefined ? {} : mismatch),
        ...(delta === undefined
          ? {}
          : {
              url: delta.url,
              hash: delta.hash,
              ...(delta.retryOf === undefined ? {} : { retryOf: delta.retryOf }),
            }),
      },
    };
  }

  function applicability(
    m: PatchManifest,
    interpreted: InterpretedSlotSuccessor | undefined,
  ): "apply" | "cold" | "ignore" {
    if (m.predecessorImageId === null) return "cold";
    if (
      m.predecessorImageId === failedSuccessorId ||
      (m.predecessorImageId === installedImageId && m.retryOfImageId === failedSuccessorId)
    ) {
      // An interpreted successor names every slot of its record, so it covers each of them.
      const covered = new Set<SlotId>([
        ...m.deltas.map((delta) => delta.slot),
        ...m.removed,
        ...(interpreted === undefined ? [] : [...interpreted.slots.keys(), ...interpreted.removed]),
      ]);
      return [...failedSlots].every((slot) => covered.has(slot)) ? "apply" : "cold";
    }
    if (m.predecessorImageId === installedImageId) return "apply";
    if (m.retryOfImageId === installedImageId) return "apply";
    return m.retryOfImageId === undefined ? "cold" : "ignore";
  }

  function failureFor(delta: PatchDelta, kind: LoaderFailure["kind"]): LoaderFailure {
    return new LoaderFailure(delta.slot, delta.url, delta.hash, kind, delta.retryOf);
  }

  const admittedServerOperationBinder: AdmittedServerOperationBinder =
    opts.admittedServerOperationBinder ??
    ((_binding) => {
      throw ADMITTED_SERVER_OPERATION_BINDER_REFUSAL;
    });
  const admittedServerQueryBinder: AdmittedServerOperationBinder =
    opts.admittedServerQueryBinder ??
    ((_binding) => {
      throw ADMITTED_SERVER_OPERATION_BINDER_REFUSAL;
    });
  const managedRouterActionBinder: ManagedRouterActionBinder =
    opts.managedRouterActionBinder ??
    ((_binding) => {
      throw ADMITTED_SERVER_OPERATION_BINDER_REFUSAL;
    });
  const beginManagedRouterActionBindings: BeginManagedRouterActionBindings =
    opts.beginManagedRouterActionBindings ??
    (() =>
      Object.freeze({
        bind: managedRouterActionBinder,
        commit() {
          /* the compatibility binder installs immediately */
        },
        abort() {
          /* the compatibility binder has no transaction */
        },
      }));
  const beginNativeQueryBindings: BeginNativeRouterQueryBindings =
    opts.beginNativeRouterQueryBindings ??
    ((predecessorImageId, successorImageId, affectedSlots) =>
      beginNativeRouterQueryBindings(
        currentClient(),
        admittedServerQueryBinder,
        predecessorImageId,
        successorImageId,
        affectedSlots,
      ));

  function moduleEntry(
    module: unknown,
    delta: PatchDelta,
  ): (client: ClientModuleExecutionContext) => void {
    try {
      if (
        module === null ||
        (typeof module !== "object" && typeof module !== "function") ||
        !Object.hasOwn(module, "default")
      ) {
        throw failureFor(delta, "shape");
      }
      const entry = (module as { readonly default?: unknown }).default;
      if (typeof entry !== "function") throw failureFor(delta, "shape");
      return entry as (client: ClientModuleExecutionContext) => void;
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      if (error instanceof LoaderFailure) throw error;
      throw failureFor(delta, "shape");
    }
  }

  function landModule(
    tx: PatchTransaction,
    delta: PatchDelta,
    module: unknown,
    mode: "live" | "prepare",
    preparedManagedBindings: ManagedRouterActionBindingTransaction[],
    nativeQueryBinder: NativeRouterQueryBinder,
    successorSiteTables: Map<SlotId, SiteTable>,
  ): void {
    const entry = moduleEntry(module, delta);
    const managedBindings = beginManagedRouterActionBindings();
    let retainManagedBindings = false;
    const definitions: Array<{ readonly slot: SlotId; readonly body: unknown }> = [];
    const siteTables: Array<{ readonly slot: SlotId; readonly table: SiteTable }> = [];
    const view: ClientModuleExecutionContext = Object.freeze({
      ...tx.view,
      _$define(slot: SlotId, body: unknown) {
        definitions.push({ slot, body });
      },
      _$sites(slot: SlotId, table: SiteTable) {
        siteTables.push({ slot, table });
      },
      [ADMITTED_SERVER_OPERATION_BINDER]: admittedServerOperationBinder,
      [MANAGED_ROUTER_ACTION_BINDER]: managedBindings.bind,
      [MANAGED_QUERY_READ_BINDER]: managedQueryReadBinderFor(currentClient()),
      [NATIVE_ROUTER_QUERY_BINDER]: nativeQueryBinder,
      [GENERATED_ROOT_FAULT_PORT]: containGeneratedRootFault,
      [GENERATED_ROOT_CLIENT_ONLY]: ClientOnlyAfterHydration,
    });

    setSiteModuleUrl(delta.url);
    try {
      try {
        entry(view);
      } catch (error) {
        if (isPermanentReactiveHalt(error)) throw error;
        if (isAdmittedServerOperationBinderRefusal(error)) throw error;
        if (error instanceof ClientExecutionError && error.code === "KST_QUERY_CAPABILITY_INVALID")
          throw error;
        throw failureFor(delta, "evaluate");
      }
      if (definitions.length !== 1 || definitions[0]?.slot !== delta.slot) {
        throw failureFor(delta, "shape");
      }
      if (siteTables.length > 1 || siteTables.some(({ slot }) => slot !== delta.slot)) {
        throw failureFor(delta, "shape");
      }
      try {
        for (const { table } of siteTables) assertSiteTable(table);
      } catch (error) {
        if (isPermanentReactiveHalt(error)) throw error;
        throw failureFor(delta, "shape");
      }
      try {
        if (mode === "live") managedBindings.commit();
        for (const { slot, table } of siteTables) {
          // The successor table this install WILL make current. In prepare mode `_$sites` only
          // stages it, so the registry still holds the predecessor's; the signal plan must be
          // validated against what lands, not against what is live right now.
          successorSiteTables.set(slot, table);
          tx.view._$sites(slot, table);
        }
        tx.land(delta.slot, definitions[0].body);
        if (mode === "prepare") preparedManagedBindings.push(managedBindings);
        retainManagedBindings = true;
      } catch (error) {
        if (isPermanentReactiveHalt(error)) throw error;
        throw failureFor(delta, "shape");
      }
    } finally {
      if (!retainManagedBindings) managedBindings.abort();
      setSiteModuleUrl(undefined);
    }
  }

  /**
   * Land one interpreted slot without a module import: its registration
   * builds the body and its cross-host stubs through the same loader-owned binders a generated
   * slot module reads, and the body is staged in the transaction like an imported one.
   */
  function landInterpreted(
    tx: PatchTransaction,
    delta: PatchDelta,
    registration: InterpretedSlotRegistration,
    mode: "live" | "prepare",
    preparedManagedBindings: ManagedRouterActionBindingTransaction[],
    nativeQueryBinder: NativeRouterQueryBinder,
    m: PatchManifest,
    diagnostics: LoaderDiagnostic[],
  ): boolean {
    const managedBindings = beginManagedRouterActionBindings();
    let body: unknown;
    try {
      body = registration.register(
        interpretedSlotPorts(
          {
            bindServerOperation: admittedServerOperationBinder,
            bindManagedRouterAction: managedBindings.bind,
            bindNativeRouterQuery: nativeQueryBinder,
          },
          m.serverIdentities,
        ),
      );
    } catch (error) {
      managedBindings.abort();
      if (isPermanentReactiveHalt(error)) throw error;
      emit(
        moduleBrokerDiagnostic(error) ?? deliveryDiagnostic(m, "evaluate", delta.slot, delta),
        diagnostics,
      );
      tx.fail(delta.slot, failureFor(delta, "evaluate"));
      return false;
    }
    if (typeof body !== "function") {
      managedBindings.abort();
      emit(deliveryDiagnostic(m, "shape", delta.slot, delta), diagnostics);
      tx.fail(delta.slot, failureFor(delta, "shape"));
      return false;
    }
    if (mode === "live") managedBindings.commit();
    else preparedManagedBindings.push(managedBindings);
    tx.land(delta.slot, body);
    return true;
  }

  /**
   * Admit the interpreted half of a release before anything is staged. A successor for another
   * NF record is inapplicable to this release: the client requests the successor again
   * (KST_CLIENT_REVISION_DELIVERY_REFUSED `inapplicable` with `expected`/`found`).
   *
   * Without a successor the document's interpreted record must already be the one the manifest
   * names (`opts.runningInterpretedRecord`): an ESM-only release over an unchanged record moves
   * no interpreted slot. A release that names no record over a running interpreter instance needs
   * the retirement successor (record null), or its interpreted slots would outlive the instance.
   *
   * A slot has one owner per image. Each half lists what it writes and what it no longer owns, so
   * a module that changes executor appears in both halves: written by one, removed by the other.
   * That is a handover, not a conflict; only a slot that both halves write is malformed.
   */
  function interpretedRefusal(
    m: PatchManifest,
    successor: InterpretedSlotSuccessor | undefined,
  ): LoaderDiagnostic | undefined {
    const expected = m.interpreted?.record.hash ?? "";
    if (successor === undefined) {
      const running = opts.runningInterpretedRecord?.();
      if (expected === "" ? running === undefined : running === expected) return undefined;
      // Naming a record without its successor would land only the ESM half.
      return deliveryDiagnostic(m, "inapplicable", undefined, undefined, {
        expected,
        found: running ?? "",
      });
    }
    const found =
      successor.recordId === null
        ? ""
        : typeof successor.recordId === "string"
          ? successor.recordId
          : undefined;
    if (found !== expected) {
      return deliveryDiagnostic(m, "inapplicable", undefined, undefined, {
        expected,
        found: found ?? "",
      });
    }
    if (
      typeof successor.graph !== "function" ||
      (successor.recordId === null && successor.slots.size !== 0)
    ) {
      return deliveryDiagnostic(m, "shape");
    }
    const esmWrites = new Set<SlotId>(m.deltas.map((delta) => delta.slot));
    for (const [slot, registration] of successor.slots) {
      if (
        esmWrites.has(slot) ||
        typeof registration.register !== "function" ||
        typeof registration.key !== "string" ||
        registration.key.length === 0 ||
        typeof registration.bindsTransport !== "boolean"
      )
        return deliveryDiagnostic(m, "shape", slot);
    }
    const removed = new Set<SlotId>();
    for (const slot of successor.removed) {
      if (removed.has(slot) || successor.slots.has(slot))
        return deliveryDiagnostic(m, "shape", slot);
      removed.add(slot);
    }
    return undefined;
  }

  function closedHandle(
    imageId: ReleaseImageId,
    landed: readonly SlotId[] = [],
    failed: readonly LoaderDiagnostic[] = [],
    replacementRequested?: true,
  ): PreparedPatchHandle {
    return Object.freeze({
      imageId,
      landed,
      failed,
      ...(replacementRequested === true ? { replacementRequested } : {}),
      refused: true,
      continuity: () => undefined,
      commit() {
        /* already closed: live apply, failed prepare, or inapplicable */
      },
      abort() {
        /* nothing prepared */
      },
    });
  }

  function abortPolicy(policy: ClientPreparedPatchPolicy | undefined): void {
    policy?.abort();
  }

  /**
   * The site table each declaration the plan LINKS will hold after this install.
   *
   * Not "the patched slots": a delta patch carries links for retained declarations too (the
   * chain `App/s1 -> Row` still names `App` when only `Row` changed), and feeding the validator
   * only the written tables would refuse `key-plan` for every one of them. So each linked slot
   * resolves to the successor table this install is about to write, or — when this install does
   * not rewrite that declaration — the one the registry already holds.
   *
   * Keyed by the plan's own link slots rather than by every live declaration because that is
   * exactly the domain `validateRuntimeSignalPlan` looks up: a declaration with no link row has
   * no site for the plan to get wrong. A removed declaration is deliberately absent, so a plan
   * that links one refuses.
   */
  function installedSiteTables(
    plan: RuntimeSignalPlanV1,
    removed: readonly SlotId[],
    successorSiteTables: ReadonlyMap<SlotId, SiteTable>,
  ): ReadonlyMap<SlotId, SiteTable> {
    const registry = registryForStore(currentClient());
    const gone = new Set<SlotId>(removed);
    const tables = new Map<SlotId, SiteTable>();
    for (const link of plan.links) {
      const slot = link.declarationSlot;
      if (tables.has(slot) || gone.has(slot)) continue;
      const successor = successorSiteTables.get(slot);
      if (successor !== undefined) {
        tables.set(slot, successor);
        continue;
      }
      const retained = registry.snapshotSites(slot).table;
      if (retained !== undefined) tables.set(slot, retained);
    }
    return tables;
  }

  /**
   * One row per distinct refusal, in plan order.
   *
   * `LoaderDiagnostic` carries `{kind}` and nothing else, so two refusals of the same kind are
   * the identical row. A plan that lists one origin three times produces five refusals (two
   * duplicates plus three unresolvable `preserved` references) and would otherwise publish five
   * identical `origin-inventory` rows, which teaches the authoring model nothing it did not
   * already learn from the first.
   */
  function distinctRefusals(
    refusals: readonly ClientExecutionError[],
  ): readonly LoaderDiagnostic[] {
    const seen = new Set<string>();
    const rows: LoaderDiagnostic[] = [];
    for (const error of refusals) {
      const row: LoaderDiagnostic = {
        code: error.code,
        fault: error.fault,
        repairId: error.repairId,
        params: error.params,
      };
      const key = `${row.code}\u0000${JSON.stringify(row.params)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(row);
    }
    return rows;
  }

  function exactReloadStamp(): {
    readonly predecessorImageId: ReleaseImageId;
    readonly lineage: ReloadLineage;
  } {
    const installed =
      typeof installedImageId === "string" && installedImageId.length > 0
        ? installedImageId
        : opts.initialImageId;
    const failed =
      typeof failedSuccessorId === "string" &&
      failedSuccessorId.length > 0 &&
      failedSuccessorId !== supersededSuccessorId
        ? failedSuccessorId
        : null;
    const observed =
      typeof lastObservedImageId === "string" && lastObservedImageId.length > 0
        ? lastObservedImageId
        : (failed ?? installed);
    return {
      predecessorImageId: failed ?? installed,
      lineage: Object.freeze({
        installedImageId: installed,
        failedSuccessorId: failed,
        failedSlots: Object.freeze(failed === null ? [] : [...failedSlots]),
        lastObservedImageId: observed,
      }),
    };
  }

  function preparationIntentMatches(
    preparation: {
      readonly intent: {
        readonly reloadScopeId: string;
        readonly predecessorImageId: string;
        readonly successorImageId: string;
      };
    },
    intent: {
      readonly reloadScopeId: string;
      readonly predecessorImageId: string;
      readonly successorImageId: string;
    },
  ): boolean {
    return (
      preparation.intent.reloadScopeId === intent.reloadScopeId &&
      preparation.intent.predecessorImageId === intent.predecessorImageId &&
      preparation.intent.successorImageId === intent.successorImageId
    );
  }

  /**
   * Replace the document with the successor through the exact-reload port. Without a port the
   * document cannot reload and refuses KST_CLIENT_REVISION_DELIVERY_REFUSED `refusal`: `reload-required` for a successor that
   * cannot load in place, `inapplicable` for one this image cannot reach.
   */
  async function requestExactReplacement(
    m: PatchManifest,
    policy: ClientPreparedPatchPolicy | undefined,
    diagnostics: LoaderDiagnostic[],
    refusal: "reload-required" | "inapplicable" = "reload-required",
    stamp = exactReloadStamp(),
  ): Promise<PreparedPatchHandle> {
    const exact = opts.exactReload;
    let policyAborted = false;
    const abortOnce = (): void => {
      if (policyAborted) return;
      policyAborted = true;
      abortPolicy(policy);
    };
    if (exact === undefined) {
      abortOnce();
      emit(deliveryDiagnostic(m, refusal), diagnostics);
      return closedHandle(m.imageId, [], diagnostics);
    }

    const built = buildReloadCapsule({
      projectId: exact.reloadScopeId,
      predecessorImageId: stamp.predecessorImageId,
      lineage: stamp.lineage,
    });
    if (!built.ok) {
      abortOnce();
      emit(built.diagnostic, diagnostics);
      return closedHandle(m.imageId, [], diagnostics);
    }

    const intent = Object.freeze({
      reloadScopeId: exact.reloadScopeId,
      predecessorImageId: stamp.predecessorImageId,
      successorImageId: m.imageId,
    });
    try {
      const resolved = await exact.resolveExactReload(intent);
      if (!resolved.ok) {
        abortOnce();
        emit(resolved.diagnostic, diagnostics);
        return closedHandle(m.imageId, [], diagnostics);
      }
      const prepared = await exact.prepareExactReload({
        intent,
        capsule: built.capsule,
      });
      if (!prepared.ok) {
        abortOnce();
        // A later release took the target's place: nothing failed, and no reload will target it,
        // so the reload stamp stops naming it. The later release's delivery reports its own path.
        if (prepared.superseded === true) supersededSuccessorId = m.imageId;
        else emit(prepared.diagnostic, diagnostics);
        return closedHandle(m.imageId, [], diagnostics);
      }
      if (!preparationIntentMatches(prepared.preparation, intent)) {
        abortOnce();
        emit(
          {
            code: "KST_RELOAD_STATE_REFUSED",
            fault: "system",
            repairId: "report-system-fault",
            params: {
              reason: "preparation-mismatch",
              imageId: m.imageId,
              preparationId: prepared.preparation.preparationId,
            },
          },
          diagnostics,
        );
        return closedHandle(m.imageId, [], diagnostics);
      }
      // The old document must not commit either its broker policy reservation or
      // its installed image. The prepared exact record owns the crossing now.
      abortOnce();
      workMark("client-executor.reload-requested", {
        imageId: m.imageId,
        predecessorImageId: m.predecessorImageId ?? undefined,
      });
      exact.replaceDocument(prepared.preparation);
      return closedHandle(m.imageId, [], diagnostics, true);
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      abortOnce();
      emit(deliveryDiagnostic(m, "fetch"), diagnostics);
      return closedHandle(m.imageId, [], diagnostics);
    }
  }

  async function applyOnce(
    candidate: PatchManifest,
    mode: "live" | "prepare",
    interpreted?: InterpretedSlotSuccessor,
  ): Promise<{
    landed: SlotId[];
    failed: LoaderDiagnostic[];
    handle: PreparedPatchHandle;
  }> {
    const diagnostics: LoaderDiagnostic[] = [];
    abortOpenHandle();
    // Admitted once at its entry boundary (the project revision decode or the authoring wire
    // decoder); the loader trusts its same-process caller and does not admit it again.
    const m = candidate;

    // A served manifest carries the full slot roster. Price and fetch only the bodies this
    // document will actually re-run, including slots of a failed successor that need retry.
    const coveringFailedSuccessor =
      m.predecessorImageId === failedSuccessorId || m.retryOfImageId === failedSuccessorId;
    const retainsExecution =
      interpreted === undefined &&
      installedCompilerExecutionId !== undefined &&
      m.compilerExecutionId === installedCompilerExecutionId &&
      m.predecessorImageId === installedImageId &&
      failedSuccessorId === null &&
      failedSlots.size === 0 &&
      m.removed.length === 0;
    const selected = retainsExecution
      ? []
      : m.deltas.filter((delta) => {
          if (coveringFailedSuccessor && failedSlots.has(delta.slot)) return true;
          const current = slotHashes.get(delta.slot);
          return (
            current !== delta.hash && (delta.retryOf === undefined || current !== delta.retryOf)
          );
        });
    // Interpreted slots re-land when what their body reads changed (`key`) or they failed in a
    // covered successor; any other slot keeps its landed body. A successor that replaces the
    // running instance re-lands every slot: each mounted view must re-run against the fresh instance.
    const selectedInterpreted =
      interpreted === undefined
        ? []
        : [...interpreted.slots].filter(
            ([slot, row]) =>
              interpreted.replacesInstance === true ||
              (coveringFailedSuccessor && failedSlots.has(slot)) ||
              slotHashes.get(slot) !== row.key,
          );
    /**
     * Every slot the transaction removes, ESM and interpreted. A slot one half removes and the
     * other writes changes executor and is written, not removed.
     */
    const removed: readonly SlotId[] =
      interpreted === undefined
        ? m.removed
        : (() => {
            const written = new Set<SlotId>([
              ...m.deltas.map((delta) => delta.slot),
              ...interpreted.slots.keys(),
            ]);
            return [...new Set<SlotId>([...m.removed, ...interpreted.removed])].filter(
              (slot) => !written.has(slot),
            );
          })();
    /** Every slot whose body this install re-lands; with `removed`, the continuity rerun set. */
    const relanded: readonly SlotId[] = [
      ...selected.map((delta) => delta.slot),
      ...selectedInterpreted.map(([slot]) => slot),
    ];
    workCount("client-executor.patch-loader-roster.deltas", m.deltas.length);
    workCount("client-executor.patch-loader-selected.deltas", selected.length);
    // A selected or removed slot that is a class scope on either side recreates, replaces or
    // deletes a class while signals may hold instances of the old one. No value crosses a reload,
    // so the patch replaces the document instead of landing (Reload continuity).
    const successorClassScopes = new Set(m.classScopes ?? []);
    const recreatesClassScope = [...selected.map((delta) => delta.slot), ...removed].some(
      (slot) => installedClassScopes.has(slot) || successorClassScopes.has(slot),
    );

    let policy: ClientPreparedPatchPolicy | undefined;
    if (opts.patchPolicy !== undefined) {
      try {
        policy = opts.patchPolicy.preparePatch({
          imageId: m.imageId,
          exactSuccessor: Object.freeze([
            ...m.library.map((ref) => Object.freeze({ ...ref, kind: "library" as const })),
            Object.freeze({ ...m.cold, kind: "cold-revision" as const }),
          ]),
          deltas: Object.freeze(
            selected.map((delta) =>
              Object.freeze({
                url: delta.url,
                hash: delta.hash,
                kind: "delta" as const,
              }),
            ),
          ),
          ...(recreatesClassScope ? { recreatesClassScope: true as const } : {}),
        });
      } catch (error) {
        if (isPermanentReactiveHalt(error)) throw error;
        const diagnostic = moduleBrokerDiagnostic(error) ?? deliveryDiagnostic(m, "fetch");
        emit(diagnostic, diagnostics);
        return {
          landed: [],
          failed: diagnostics,
          handle: closedHandle(m.imageId, [], diagnostics),
        };
      }
    }

    if (
      opts.libraryReloadRequired(m) ||
      !projectNamespacesInstalled(opts.initialProjectNamespaces, m.projectNamespaces)
    ) {
      const handle = await requestExactReplacement(m, policy, diagnostics);
      return { landed: [], failed: diagnostics, handle };
    }

    const disposition = applicability(m, interpreted);
    // A successor this image cannot reach (it missed a release, or its predecessor is unbound)
    // replaces the document. Same-document identity is the predecessor image, not
    // `RevisionManifest.projectId`, which moves on every accept; the feed carries only this
    // document's project, so no cold successor is ignored as foreign. The exact-reload port
    // reloads plainly (KST_CLIENT_REVISION_DELIVERY_REFUSED `inapplicable`) when the successor's predecessor is not this image.
    // Before the interpreted check: the boot exchanges no successor for such a release.
    if (disposition === "cold") {
      const handle = await requestExactReplacement(m, policy, diagnostics, "inapplicable");
      return { landed: [], failed: diagnostics, handle };
    }
    if (disposition === "ignore") {
      // A retry sibling of an image this document never installed.
      abortPolicy(policy);
      emit(deliveryDiagnostic(m, "inapplicable"), diagnostics);
      return { landed: [], failed: diagnostics, handle: closedHandle(m.imageId, [], diagnostics) };
    }

    // After the library check: a library change reloads the document, whose interpreted half the
    // boot never requests, so reload-required wins over a missing successor.
    {
      const refusal = interpretedRefusal(m, interpreted);
      if (refusal !== undefined) {
        abortPolicy(policy);
        emit(refusal, diagnostics);
        return {
          landed: [],
          failed: diagnostics,
          handle: closedHandle(m.imageId, [], diagnostics),
        };
      }
    }

    if (policy?.disposition === "exact-reload" || recreatesClassScope) {
      const handle = await requestExactReplacement(m, policy, diagnostics);
      return { landed: [], failed: diagnostics, handle };
    }

    const write: SlotId[] = [];
    const add: SlotId[] = [];
    for (const slot of relanded) {
      (entryIsDefined(slot) ? write : add).push(slot);
    }

    let tx!: PatchTransaction;
    let patchBegan = false;
    let nativeQueryBindings!: NativeRouterQueryBindingTransaction;
    const preparedManagedBindings: ManagedRouterActionBindingTransaction[] = [];
    const clientGraphPreparations = new Map<object, () => ClientGraphTransaction>();
    // The install operation's staged graph joins this reveal.
    if (interpreted !== undefined) clientGraphPreparations.set(interpreted, interpreted.graph);
    const clientGraphTransactions: ClientGraphTransaction[] = [];
    const abortClientGraphs = (): void => {
      for (const transaction of [...clientGraphTransactions].reverse()) transaction.abort();
    };
    let liveCause: ReturnType<typeof beginClientReactiveStimulus>;

    // ---- the signal continuity attempt's whole scope ------------------------
    //
    // One place opens it and one place closes it, so there is no path that can leave the port
    // attached: a leaked hook would both wedge the store (a second `beginSignalContinuityAttempt`
    // throws) and keep seeding captured values into bodies that run long after this install.
    //
    // WHICH PLAN THIS INSTALL IS DECIDED BY. The manifest's own plan when it continues the
    // installed image directly; otherwise the all-reset derivation (see
    // `retainedChainResetPlan`). `installedSignalPlan === undefined` takes the same arm: with no
    // inventory there is nothing a `preserved` reference could be checked against, and nothing a
    // live token could be trusted to mean. A served revision manifest always carries a plan
    // (`publication-store.ts` refuses a carrier whose `signalPlan` is absent or disagrees), so
    // that arm is only reachable for a document booted from a manifest that carried no signal plan.
    const directLineage =
      installedSignalPlan !== undefined && m.predecessorImageId === installedImageId;
    const decidingPlan = directLineage ? m.signalPlan : retainedChainResetPlan(m.signalPlan);
    const applicationPlan =
      m.predecessorImageId === failedSuccessorId &&
      rolledBackPlan !== undefined &&
      m.applicationPlan !== undefined
        ? retainedChainApplicationPlan(rolledBackPlan, m.applicationPlan)
        : m.applicationPlan;

    let openAttempt: SignalContinuityAttempt | undefined;
    /** The caller's change joined to the reveal (`commit(participant)`). */
    let revealParticipant: ClientRevealParticipant | undefined;
    /** The reveal's attachment continuity pairing. */
    let revealPairing: AttachmentRevealAttempt | undefined;
    /** What a failed reveal's rollback restored and reset; read before the attempt closes. */
    let rollbackContinuity: SignalContinuityReportV1 | undefined;
    const closeAttempt = (): void => {
      const attempt = openAttempt;
      openAttempt = undefined;
      attempt?.close();
    };
    function withSignalContinuityAttempt<T>(run: (attempt: SignalContinuityAttempt) => T): T {
      const attempt = beginSignalContinuityAttempt({
        store: currentClient(),
        plan: decidingPlan,
        applicationPlan,
        // A removed declaration's instances are re-created too when the reveal rolls back.
        rerunSlots: new Set([...relanded, ...removed]),
        // The running image is what a failed reveal restores, on every lineage.
        predecessorPlan: installedSignalPlan,
      });
      openAttempt = attempt;
      try {
        return run(attempt);
      } finally {
        try {
          rollbackContinuity = attempt.rollbackReport();
        } finally {
          closeAttempt();
        }
      }
    }

    try {
      const begin = () =>
        ports.beginPatch(
          { write, add, remove: removed },
          {
            store: currentClient(),
            applicationPlan,
            projectId: m.projectId,
            ...(opts.failuresHealed === undefined ? {} : { failuresHealed: opts.failuresHealed }),
            // The default attribution, not an override: a diagnostic that carries its own fault and
            // repair keeps them.
            report: (diagnostic) =>
              emit(
                {
                  fault: "system",
                  repairId: "report-system-fault",
                  ...diagnostic,
                },
                diagnostics,
              ),
            mode,
            // A failed reveal restores last-good by re-running PREDECESSOR bodies, whose `_$origin`
            // tokens are the predecessor image's. `_$origin` is a positional ordinal per
            // declaration, so an edit that deletes one `createSignal` renumbers the rest and a
            // predecessor `o1` is the successor's `o0`. Leaving the forward hook attached through the
            // rollback would resolve those predecessor tokens against the SUCCESSOR plan and seed
            // one authored signal from a different one — measured as a number landing in a string
            // signal. The transaction fires this before the first such body runs, and the attempt
            // switches to rollback capture, which seeds by the predecessor's own identity once
            // `onLastGoodRestored` says every executing body is the predecessor's.
            onRevealFailure: () => {
              openAttempt?.rollback();
              revealPairing?.rollback();
              abortClientGraphs();
              // The transaction replays predecessor bodies immediately after this callback.
              // Their native query factories must see predecessor bindings again first.
              nativeQueryBindings?.abort();
              for (const bindings of [...preparedManagedBindings].reverse()) bindings.abort();
              if (revealParticipant !== undefined) settleParticipant(revealParticipant, "revert");
            },
            onLastGoodRestored: () => {
              openAttempt?.lastGoodRestored();
              revealPairing?.lastGoodRestored();
            },
          },
        );
      if (mode === "live") {
        // Live mode reveals the complete write set synchronously, then streams module bodies.
        // Retain this closed token as the causal parent of each later admitted delivery callback;
        // never hold the document-global transaction across network awaits.
        liveCause = beginClientReactiveStimulus("accepted-revision");
        let terminalBegin = false;
        try {
          startReveal();
          tx = begin();
          patchBegan = true;
        } catch (error) {
          if (isPermanentReactiveHalt(error)) terminalBegin = true;
          throw error;
        } finally {
          if (!terminalBegin) endClientReactiveStimulus(liveCause);
        }
      } else {
        tx = begin();
        patchBegan = true;
      }
      // A re-landed interpreted slot that keeps its unit's transport cells keeps its query
      // adapters: only slots that bind new cells, re-landed ESM slots and removed slots lose theirs.
      nativeQueryBindings = beginNativeQueryBindings(
        installedImageId ?? opts.initialImageId,
        m.imageId,
        new Set<SlotId>([
          ...selected.map((delta) => delta.slot),
          ...selectedInterpreted.filter(([, row]) => row.bindsTransport).map(([slot]) => slot),
          ...removed,
        ]),
      );
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      if (patchBegan) tx.abort();
      abortPolicy(policy);
      // Preflight/setup threw before any land or reveal. Observing here would
      // persist B while A's DOM and activation state are still last-good.
      const diagnostic: LoaderDiagnostic =
        error instanceof ClientExecutionError
          ? {
              code: error.code,
              fault: error.fault,
              repairId: error.repairId,
              params: error.params,
            }
          : deliveryDiagnostic(m, "shape");
      emit(diagnostic, diagnostics);
      return { landed: [], failed: diagnostics, handle: closedHandle(m.imageId, [], diagnostics) };
    }
    // New artifacts may carry new maps even though their executable recipe stayed installed.
    const pendingHashes = new Map<SlotId, string>(
      retainsExecution ? m.deltas.map((delta) => [delta.slot, delta.hash]) : [],
    );
    const pendingRemoved = removed.slice();
    if (mode === "live") {
      for (const slot of pendingRemoved) slotHashes.delete(slot);
    }

    // Interpreted bodies are data the install operation already holds: they land synchronously,
    // before any ESM import settles, and are revealed by the same commit.
    const recordUrl = m.interpreted?.record.url ?? "";
    for (const [slot, registration] of selectedInterpreted) {
      const delta: PatchDelta = Object.freeze({ slot, url: recordUrl, hash: registration.key });
      if (
        !landInterpreted(
          tx,
          delta,
          registration,
          mode,
          preparedManagedBindings,
          nativeQueryBindings.binderFor(slot),
          m,
          diagnostics,
        )
      )
        continue;
      if (mode === "live") slotHashes.set(slot, registration.key);
      else pendingHashes.set(slot, registration.key);
    }

    const imports: Promise<void>[] = [];
    /** Every `_$sites` table a landed successor module registered, by declaration slot. */
    const successorSiteTables = new Map<SlotId, SiteTable>();
    let terminalImportHalt: unknown;
    const throwIfImportHalted = (): void => {
      if (terminalImportHalt !== undefined) throw terminalImportHalt;
    };
    const retainTerminalImportHalt = (error: unknown): void => {
      if (!isPermanentReactiveHalt(error)) return;
      terminalImportHalt = error;
      throw error;
    };
    for (const delta of selected) {
      const failDelta = (error: unknown): void => {
        retainTerminalImportHalt(error);
        throwIfImportHalted();
        const importedDiagnostic = moduleBrokerDiagnostic(error);
        if (importedDiagnostic !== undefined) {
          emit(importedDiagnostic, diagnostics);
          const kind = importedDiagnostic.params.kind === "dead-url" ? "dead-url" : "fetch";
          tx.fail(delta.slot, failureFor(delta, kind));
          return;
        }
        const failure = error instanceof LoaderFailure ? error : failureFor(delta, "evaluate");
        const kind = failure.kind === "removed" ? "shape" : failure.kind;
        emit(deliveryDiagnostic(m, kind, delta.slot, delta), diagnostics);
        tx.fail(delta.slot, failure);
      };
      const continueLive = (fn: () => void): void => {
        throwIfImportHalted();
        if (mode === "live") withClientReactiveSuccessor(liveCause, fn);
        else fn();
      };
      const loaded = Promise.resolve()
        .then(() => {
          throwIfImportHalted();
          return opts.moduleBroker.importServed(
            {
              url: delta.url,
              hash: delta.hash,
              kind: "delta",
            },
            { imageId: m.imageId, slot: delta.slot },
          );
        })
        .then(
          (module) => {
            throwIfImportHalted();
            try {
              continueLive(() => {
                try {
                  landModule(
                    tx,
                    delta,
                    module,
                    mode,
                    preparedManagedBindings,
                    nativeQueryBindings.binderFor(delta.slot),
                    successorSiteTables,
                  );
                  if (mode === "live") slotHashes.set(delta.slot, delta.hash);
                  else pendingHashes.set(delta.slot, delta.hash);
                } catch (error) {
                  retainTerminalImportHalt(error);
                  failDelta(error);
                }
              });
            } catch (error) {
              retainTerminalImportHalt(error);
              throw error;
            }
          },
          (error: unknown) => {
            retainTerminalImportHalt(error);
            throwIfImportHalted();
            try {
              continueLive(() => {
                const diagnostic = moduleBrokerDiagnostic(error);
                failDelta(diagnostic ?? failureFor(delta, "fetch"));
              });
            } catch (continuationError) {
              retainTerminalImportHalt(continuationError);
              throw continuationError;
            }
          },
        );
      imports.push(loaded);
    }

    const importSettlements = await Promise.allSettled(imports);
    for (const settlement of importSettlements) {
      if (settlement.status === "rejected" && isPermanentReactiveHalt(settlement.reason)) {
        throw settlement.reason;
      }
    }
    const settled = await tx.settled;
    if (mode === "live") {
      // NO SIGNAL CONTINUITY ATTEMPT IN LIVE MODE, and no production caller reaches here:
      // `bootClientRevision.applyPatch` always prepares. Live apply IS `beginPatch`, so each
      // successor body runs as its module resolves, ACROSS the awaits above. An attempt opened
      // before those awaits would capture values that later predecessor writes have already
      // made stale, and one opened after them would have nothing left to capture — which is
      // precisely the stale-capture machinery that was removed. The installed plan still advances on
      // a whole live install, so a following prepare validates against the right inventory.
      //
      // Live apply is the reveal. A partial live land records the successor so a
      // covering retry can heal in place. Prepare must not: last-good is still
      // the predecessor until commit actually attempts revealApply.
      if (settled.failed.length !== 0) {
        nativeQueryBindings.abort();
        failedSuccessorId = m.imageId;
        predecessorRestored = false;
        rolledBackPlan = applicationPlan;
        failedSlots = new Set([...settled.failed, ...nativeQueryBindings.touchedSlots, ...removed]);
      }
      observe(m.imageId);
      if (settled.failed.length === 0) {
        try {
          nativeQueryBindings.commit();
          installedImageId = m.imageId;
          installedClassScopes = successorClassScopes;
          installedCompilerExecutionId = m.compilerExecutionId;
          if (retainsExecution)
            for (const [slot, hash] of pendingHashes) slotHashes.set(slot, hash);
          installedSignalPlan = m.signalPlan;
          failedSuccessorId = null;
          predecessorRestored = false;
          rolledBackPlan = undefined;
          failedSlots = new Set();
        } catch (error) {
          nativeQueryBindings.abort();
          if (isPermanentReactiveHalt(error)) throw error;
          failedSuccessorId = m.imageId;
          predecessorRestored = false;
          // The structural transaction already landed, and its site migration with it.
          rolledBackPlan = undefined;
          failedSlots = new Set([...write, ...add, ...removed]);
          const diagnostic: LoaderDiagnostic =
            error instanceof ClientExecutionError
              ? {
                  code: error.code,
                  fault: error.fault,
                  repairId: error.repairId,
                  params: error.params,
                }
              : deliveryDiagnostic(m, "shape");
          emit(diagnostic, diagnostics);
        }
      }
      if (settled.failed.length === 0 && installedImageId === m.imageId) policy?.commit();
      else policy?.abort();
      return {
        landed: settled.landed,
        failed: diagnostics,
        handle: closedHandle(m.imageId, settled.landed, diagnostics),
      };
    }
    // PREPARATION VALIDATION, after the successor tables are known and
    // before anything mutates. Admission (`admitPatchManifest`) already bound the plan's
    // `sourceTarget`/`imageId`/`predecessorImageId`; these are the three refusals it does not
    // own. Prepare mode has landed no body and revealed nothing, so a refusal here leaves the
    // predecessor exactly as it was: no `observe`, no `installedImageId`, no installed plan.
    // A delta that failed to load already refused this successor with its own KST_CLIENT_REVISION_DELIVERY_REFUSED, and its
    // site table was never read, so validating links into it would report a false `key-plan`
    // contradiction on top of the real refusal.
    const signalRefusals =
      settled.failed.length !== 0
        ? []
        : distinctRefusals(
            validateRuntimeSignalPlan({
              plan: decidingPlan,
              installedPlan: installedSignalPlan,
              siteTables: installedSiteTables(decidingPlan, removed, successorSiteTables),
            }),
          );
    if (signalRefusals.length > 0) {
      for (const refusal of signalRefusals) emit(refusal, diagnostics);
      tx.abort();
      for (const bindings of preparedManagedBindings) bindings.abort();
      nativeQueryBindings.abort();
      policy?.abort();
      return {
        landed: [],
        failed: diagnostics,
        handle: closedHandle(m.imageId, [], diagnostics),
      };
    }

    let closed = false;
    /** The report of the one reveal. Published only when `commit()` returned. */
    let continuity: SignalContinuityReportV1 | undefined;
    const handle: PreparedPatchHandle = {
      ...(retainsExecution ? { retainsExecution: true as const } : {}),
      imageId: m.imageId,
      landed: settled.landed,
      failed: diagnostics,
      refused:
        settled.failed.length !== 0 ||
        [...write, ...add].some((slot) => !settled.landed.includes(slot)),
      continuity: () => continuity,
      commit(participant) {
        if (closed) return;
        closed = true;
        if (openHandle === handle) openHandle = null;
        const expected = new Set([...write, ...add]);
        const incomplete =
          settled.failed.length !== 0 || [...expected].some((id) => !settled.landed.includes(id));
        if (incomplete) {
          // Never revealed: keep predecessor admission identity. Recording this
          // image as failedSuccessorId would let a covering retry apply B's
          // site tables onto A's still-mounted tree.
          tx.abort();
          for (const bindings of preparedManagedBindings) bindings.abort();
          nativeQueryBindings.abort();
          policy?.abort();
          throw new ClientExecutionError(
            KST_ACTIVATION_TRANSACTION_FAILED,
            "structural apply failure",
            "system",
            Object.freeze({
              component: "patch-transaction",
              phase: "apply",
              ...(typeof m.projectId === "string" && m.projectId.length > 0
                ? { projectId: m.projectId }
                : {}),
            }),
            "report-system-fault",
          );
        }
        // THE ONE SYNCHRONOUS REVEAL, and the only window the continuity attempt is open for.
        //
        // It opens immediately before the existing commit sequence, so the capture reads the
        // predecessor's live values with no successor body run yet, and it cannot outlive
        // `withSignalContinuityAttempt`. On a failed reveal the transaction switches it to
        // rollback capture through `onRevealFailure`, before the first predecessor body re-runs;
        // the forward report is then discarded, `continuity` stays `undefined`, and only the
        // rollback's resets are published (KST_ROLLBACK_STATE_REINITIALIZED).
        //
        // Attachment continuity pairs native owners across the same reveal: opened before
        // any successor body registers, closed before the participant settles or aborts.
        revealPairing = beginAttachmentReveal(currentClient(), applicationPlan, decidingPlan.moves);
        const observing = compiledObservationOf(currentClient());
        let observed: ReturnType<NonNullable<typeof observing>["begin"]> | undefined;
        startReveal({
          imageId: m.imageId,
          changedSlots: Object.freeze(new Set<SlotId>([...write, ...add, ...removed])),
        });
        // The caller's change joins this reveal (the attachment selection the release carries):
        // committed before any successor body runs,
        // settled once the successor is installed with its final native state, or aborted below
        // after the restore and before the failure is raised, so it never outlives a failed reveal.
        revealParticipant = participant;
        if (participant !== undefined) settleParticipant(participant, "commit");
        // Providers this reveal mounts again for another `value`; a failed reveal drops them with
        // its rollback's.
        const closeRemounts = collectProviderRemounts();
        try {
          // Runtime tracking: what the reveal renders is pending until it commits or reverts. Opened
          // inside the `try`, so every failure past this point closes it.
          observed = observing?.begin();
          withSignalContinuityAttempt((attempt) => {
            for (const bindings of preparedManagedBindings) bindings.commit();
            nativeQueryBindings.commit();
            // The graph moves before the slot bodies land: an interpreted Router that gains a
            // page matching the open URL renders it here, so its slot must already exist.
            if (clientGraphPreparations.size > 0) tx.reserveAdded();
            for (const prepare of clientGraphPreparations.values()) {
              const transaction = prepare();
              clientGraphTransactions.push(transaction);
              transaction.apply();
            }
            tx.commit();
            for (const transaction of clientGraphTransactions) transaction.commit();
            continuity = attempt.report();
          });
        } catch (error) {
          closeRemounts();
          continuity = undefined;
          revealPairing?.close();
          if (observed !== undefined) observing!.reverted(observed);
          abortClientGraphs();
          nativeQueryBindings.abort();
          for (const bindings of [...preparedManagedBindings].reverse()) bindings.abort();
          tx.abort();
          if (isPermanentReactiveHalt(error)) {
            if (participant !== undefined) settleParticipant(participant, "abort");
            throw error;
          }
          policy?.abort();
          // The running interpreted instance could not take the successor in place after all (its
          // update guard stopped the re-run, KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE): with the predecessor restored, the document
          // reloads exactly into the successor, a fresh mount, from the restored lineage (stamped
          // before the failure is recorded). It queues behind work already queued and is dropped
          // when a newer reveal starts first. Without an exact reload port the failure stands.
          if (
            opts.exactReload !== undefined &&
            isClientExecutionError(error) &&
            error.code === "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE"
          ) {
            const stamp = exactReloadStamp();
            const generation = revealGeneration;
            enqueueClientTask(async () => {
              if (revealGeneration === generation && !disposed)
                await requestExactReplacement(m, undefined, diagnostics, "reload-required", stamp);
            }).catch(() => undefined);
          }
          observe(m.imageId);
          failedSuccessorId = m.imageId;
          predecessorRestored = true;
          rolledBackPlan = applicationPlan;
          failedSlots = new Set([...write, ...add, ...removed]);
          // After the restore and its rollback seeding, with the restored image installed again.
          if (participant !== undefined) settleParticipant(participant, "abort");
          // Guarded like the success notices: a hostile `report` port must not replace the
          // failure being raised.
          if (rollbackContinuity !== undefined) {
            try {
              for (const notice of rollbackNotices(rollbackContinuity)) emit(notice, diagnostics);
            } catch (reportError) {
              if (isPermanentReactiveHalt(reportError)) throw reportError;
            }
          }
          throw error;
        }
        const remounted = closeRemounts();
        revealPairing?.close();
        if (observed !== undefined) observing!.commit(observed);
        observe(m.imageId);
        if (settled.failed.length !== 0) return;
        for (const slot of pendingRemoved) slotHashes.delete(slot);
        for (const [slot, hash] of pendingHashes) slotHashes.set(slot, hash);
        installedImageId = m.imageId;
        installedClassScopes = successorClassScopes;
        installedCompilerExecutionId = m.compilerExecutionId;
        installedSignalPlan = m.signalPlan;
        failedSuccessorId = null;
        predecessorRestored = false;
        rolledBackPlan = undefined;
        failedSlots = new Set();
        opts.onInstalled?.(m.imageId);
        // Native state origins are final and the successor is installed: the caller settles what
        // joined this reveal before anything reads it.
        if (participant !== undefined) settleParticipant(participant, "settle");
        try {
          policy?.commit();
        } catch (error) {
          if (isPermanentReactiveHalt(error)) throw error;
          const settlement = new ClientCommitSettlementError(error);
          try {
            emit(
              {
                code: settlement.code,
                fault: settlement.fault,
                repairId: settlement.repairId,
                params: settlement.params,
              },
              diagnostics,
            );
          } catch (reportError) {
            if (isPermanentReactiveHalt(reportError)) throw reportError;
          }
          throw settlement;
        }
        // The reveal ran; the successor is installed in the live DOM.
        workMark("client-executor.patch-applied", {
          imageId: m.imageId,
          predecessorImageId: m.predecessorImageId ?? undefined,
        });
        // Last, on purpose: the install is already whole, so these rows cannot be read as, or
        // turned into, a failure by anything downstream.
        //
        // AND GUARDED, for the same reason. `emit` calls the host's `report` port. If that port
        // throws, an unguarded emit would make `commit()` throw for an image whose
        // `installedImageId`, installed plan and policy reservation have all already advanced —
        // and `installClientPatch` would then report `failed` / `halted` for a running install.
        // Same disposition as `publishCleanupFault` in `patch-transaction.ts`: a permanent
        // reactive halt is terminal and propagates; nothing else may re-open a committed reveal.
        try {
          if (continuity !== undefined)
            for (const notice of continuityNotices(continuity)) emit(notice, diagnostics);
          for (const notice of providerRemountNotices(remounted)) emit(notice, diagnostics);
        } catch (error) {
          if (isPermanentReactiveHalt(error)) throw error;
        }
      },
      abort() {
        if (closed) return;
        closed = true;
        if (openHandle === handle) openHandle = null;
        tx.abort();
        nativeQueryBindings.abort();
        for (const bindings of preparedManagedBindings) bindings.abort();
        policy?.abort();
      },
    };
    openHandle = handle;
    return { landed: settled.landed, failed: diagnostics, handle };
  }

  const loader: PatchLoader & {
    readonly [APPLY_RESERVED]: (
      m: PatchManifest,
      interpreted: InterpretedSlotSuccessor | undefined,
    ) => Promise<{
      landed: SlotId[];
      failed: LoaderDiagnostic[];
      handle: PreparedPatchHandle;
    }>;
  } = {
    prepareBindingOnlySuccessor(input) {
      abortOpenHandle();
      if (
        disposed ||
        installedImageId !== input.predecessorImageId ||
        input.successorImageId === input.predecessorImageId ||
        input.signalPlan.imageId !== input.successorImageId ||
        input.signalPlan.predecessorImageId !== input.predecessorImageId ||
        opts.beginManagedActionSuccessorBindings === undefined
      ) {
        throw new ClientExecutionError(
          "KST_QUERY_CAPABILITY_INVALID",
          "binding-only successor is inapplicable",
          "system",
          { reason: "image-mismatch" },
          "report-system-fault",
        );
      }
      (
        opts.assertNativeQuerySuccessorBindings ??
        ((identities) => assertRetainedNativeRouterQueryBindings(currentClient(), identities))
      )(input.identities);
      const actions = opts.beginManagedActionSuccessorBindings(input.identities);
      let queries: NativeRouterQueryBindingTransaction;
      try {
        queries = beginNativeQueryBindings(
          input.predecessorImageId,
          input.successorImageId,
          new Set(),
        );
      } catch (error) {
        actions.abort();
        throw error;
      }
      let closed = false;
      const handle = Object.freeze({
        commit() {
          if (closed) return;
          if (installedImageId !== input.predecessorImageId) {
            handle.abort();
            throw new ClientExecutionError(
              "KST_QUERY_CAPABILITY_INVALID",
              "binding-only predecessor changed",
              "system",
              { reason: "image-mismatch" },
              "report-system-fault",
            );
          }
          // No slot body changes: only bindings and the signal plan move.
          startReveal({
            imageId: input.successorImageId,
            changedSlots: Object.freeze(new Set<SlotId>()),
          });
          try {
            actions.commit();
            queries.commit();
            installedImageId = input.successorImageId;
            // A projected binding-only successor supplies no whole-link compiler recipe.
            installedCompilerExecutionId = undefined;
            installedSignalPlan = input.signalPlan;
            observe(input.successorImageId);
            failedSuccessorId = null;
            predecessorRestored = false;
            failedSlots = new Set();
            rolledBackPlan = undefined;
            closed = true;
            if (openBindingOnlyHandle === handle) openBindingOnlyHandle = null;
          } catch (error) {
            closed = true;
            if (openBindingOnlyHandle === handle) openBindingOnlyHandle = null;
            try {
              queries.abort();
            } finally {
              actions.abort();
            }
            throw error;
          }
        },
        abort() {
          if (closed) return;
          closed = true;
          if (openBindingOnlyHandle === handle) openBindingOnlyHandle = null;
          try {
            queries.abort();
          } finally {
            actions.abort();
          }
        },
      });
      openBindingOnlyHandle = handle;
      return handle;
    },
    applyPatch(m) {
      liveApplies += 1;
      const run = enqueueClientTask(async () => {
        const result = await applyOnce(m, "live");
        return { landed: result.landed, failed: result.failed };
      });
      // Settles also when a halted queue never runs the task.
      const settle = (): void => {
        liveApplies -= 1;
      };
      run.then(settle, settle);
      return run;
    },
    [APPLY_RESERVED](m, interpreted) {
      return applyOnce(m, "prepare", interpreted);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      abortOpenHandle();
      errorHandler.uninstall();
    },
    slotHashes,
    get installedImageId() {
      return installedImageId;
    },
    get installedSignalPlan() {
      return installedSignalPlan;
    },
    get failedSuccessorId() {
      return failedSuccessorId;
    },
    get predecessorRestored() {
      return predecessorRestored;
    },
    get failedSlots() {
      return failedSlots;
    },
    get lastObservedImageId() {
      return lastObservedImageId;
    },
    get revealGeneration() {
      return revealGeneration;
    },
    get liveApplyInFlight() {
      return liveApplies > 0;
    },
  };
  return loader;
}

const APPLY_RESERVED = Symbol("apply-reserved-patch");

/**
 * Runs only inside a queue position already reserved by `bootClientRevision.applyPatch`.
 *
 * `interpreted` is the release's interpreted successor. It joins the same
 * prepared transaction as the ESM patch: one commit reveals both and a failure aborts both. It
 * applies only when `manifest.interpreted.record.hash` names its record; otherwise the handle is
 * refused with KST_CLIENT_REVISION_DELIVERY_REFUSED `inapplicable` and the client requests the successor again.
 */
export function applyReservedPatch(
  loader: PatchLoader,
  manifest: PatchManifest,
  interpreted?: InterpretedSlotSuccessor,
): Promise<PreparedPatchHandle> {
  return (
    loader as PatchLoader & {
      readonly [APPLY_RESERVED]: (
        m: PatchManifest,
        interpreted: InterpretedSlotSuccessor | undefined,
      ) => Promise<{
        landed: SlotId[];
        failed: LoaderDiagnostic[];
        handle: PreparedPatchHandle;
      }>;
    }
  )
    [APPLY_RESERVED](manifest, interpreted)
    .then((result) => result.handle);
}
