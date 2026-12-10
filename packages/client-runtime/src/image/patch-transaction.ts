import {
  flush,
  onSettled,
  resetErrorHalt,
  retryHydratedErrors,
  runWithOwner,
  swapSlotBody,
  type SlotNode,
} from "solid-js";
import { NotASlotNodeError } from "@solidjs/signals";
import { isPermanentReactiveHalt } from "solid-js/instrument";
import { withComponentErrorPropagation } from "../shared-client-adapter";
import { isManagedQueryFailure } from "../execution-error";

import { type ClientDiagnosticParams, type SiteTable, type SlotId } from "@karst/atlas";

import {
  applyChildMigration,
  bindChildRetirementJournal,
  planChildMigration,
  enterLastGoodRun,
  sweepChildOwners,
} from "./child-owner";
import { anySlotFailing, ClientExecutionError, uncodedDetail } from "./faults";
import type { ClientExecutionContext } from "./install";
import { LoaderFailure } from "./patch-loader";
import { beginManagedQuerySubscriberReplacement } from "./managed-query-read";
import { pendingNativeListDepth } from "./native-list";
import {
  KST_SITE_IDENTITY_CORRESPONDENCE_INVALID,
  KST_ACTIVATION_TRANSACTION_FAILED,
} from "./patch-codes";
import {
  bodyForSlotNode,
  registryForStore,
  slotOfNode as registrySlotOfNode,
  type RegistryEntry,
  type Registry,
  type RegistrySiteSnapshot,
} from "./registry";
import {
  createMigrationJournal,
  migrationAnchors,
  type MigrationJournal,
  type MigrationRows,
} from "./site-migration";
import { isModuleScopeSlot } from "../image-shared/module-scope-slot";
import {
  activateHostReclaims,
  applyHostMigration,
  clearHostReclaims,
  deferHostSweep,
  expireUnclaimedHostMovesAfterReveal,
  planHostMigration,
  protectLastGoodHosts,
  resumeHostSweep,
  sealHostSweep,
  type HostSweepToken,
} from "./stable-host";
import { currentSiteModuleUrl, setSiteModuleUrl } from "./sites";
import { withClientReactiveStimulus } from "./reactive-journal";

export interface PatchWriteSet {
  readonly write: readonly SlotId[];
  readonly add: readonly SlotId[];
  readonly remove: readonly SlotId[];
}

export interface PatchTransaction {
  readonly view: ClientExecutionContext;
  land(id: SlotId, body: unknown): void;
  fail(id: SlotId, error: LoaderFailure): void;
  readonly pending: ReadonlySet<SlotId>;
  readonly settled: Promise<{ landed: SlotId[]; failed: SlotId[] }>;
  /**
   * Prepare mode: define each added slot with its pending placeholder ahead of `commit`. A client
   * graph that moves before `commit` (an interpreted Router whose new page matches the open URL)
   * renders the added slot then and waits on it instead of reading a missing slot; `commit` lands
   * its body and `abort` retires the placeholder.
   */
  reserveAdded(): void;
  /** Reveal a prepared successor. No-op in `mode: "live"` after settle. */
  commit(): void;
  /** Drop a prepared successor. Live last-good is unchanged when nothing was revealed. */
  abort(): void;
}

/** One diagnostic row. The channel is injected; there is no global no-op fallback. */
export type PatchReport = (diagnostic: {
  readonly code: string;
  readonly params: ClientDiagnosticParams;
  readonly fault?: "user" | "system";
  readonly repairId?: string;
}) => void;

/**
 * Production options for {@link beginPatch}. `report` is required on the function signature so a
 * rollback or cleanup KST_ACTIVATION_TRANSACTION_FAILED row cannot disappear: apply throws the coded error (the loader
 * republishes it); rollback and post-finalization cleanup report on this channel and still settle.
 */
export type BeginPatchOptions = {
  readonly store: ClientExecutionContext;
  /** Certified predecessor -> successor runtime identity operations for this image. */
  readonly applicationPlan?: MigrationRows;
  readonly report: PatchReport;
  /** A patch landed code and no slot's latest run threw: a failure notice on the page is stale. */
  readonly failuresHealed?: () => void;
  /** Included on KST_ACTIVATION_TRANSACTION_FAILED when the caller knows the running project. Empty string is omitted. */
  readonly projectId?: string;
  /**
   * `"live"` (default) applies at `beginPatch` so existing unit tests keep
   * today's semantics. `"prepare"` imports and shape-checks without mutating
   * last-good; `commit` is the reveal.
   */
  readonly mode?: "live" | "prepare";
  /**
   * Invoked at most once, BEFORE the first predecessor body re-runs because this reveal failed.
   *
   * WHY THIS EXISTS. A failed reveal restores last-good by re-executing PREDECESSOR bodies
   * inside the same `commit()`. Those bodies carry the predecessor image's `_$origin` tokens,
   * which are positional ordinals per declaration: deleting one `createSignal` renumbers the
   * rest, so predecessor `o1` and successor `o0` can be the same authored signal. Any hook that
   * resolves a creation against the SUCCESSOR plan must therefore be detached before the
   * rollback runs, or it resolves a predecessor token against a successor row and can write one
   * signal's value into another. The transaction is the only thing that knows when the rollback
   * starts, so it says so; it does not know or care what the listener does.
   *
   * It fires on every path that re-executes a predecessor body inside or after a failed reveal:
   * the per-slot last-good fallback, the land-time restore, `failReveal`, `restoreLastGood`, and
   * the settled-with-failures rollback. A listener that throws is swallowed — the failure being
   * handled is the one that must survive.
   */
  readonly onRevealFailure?: () => void;
  /**
   * Invoked at most once, after a failed reveal has put every last-good body back in the registry
   * and before the drain re-runs them. Always preceded by `onRevealFailure`.
   *
   * WHY A SECOND EVENT. Between the two, a successor body can still run: the per-slot fallback
   * runs last-good on the node that threw, but a FRESH node of a re-written slot still takes the
   * registry's successor body. Only after this point is every executing body the predecessor's,
   * which is what native rollback capture needs before it seeds by predecessor identity. A
   * listener that throws is swallowed, as above.
   */
  readonly onLastGoodRestored?: () => void;
};

type SlotSnapshot = {
  readonly id: SlotId;
  readonly existed: boolean;
  readonly definition: unknown;
  readonly body: unknown;
  readonly retainComponentResult: boolean;
  readonly removed: boolean;
  readonly live: readonly SlotNode<unknown>[];
  readonly sites: RegistrySiteSnapshot;
};

function snapshotSlots(registry: Registry, ws: PatchWriteSet): readonly SlotSnapshot[] {
  const ids: SlotId[] = [];
  const seen = new Set<SlotId>();
  for (const id of [...ws.write, ...ws.remove, ...ws.add]) {
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids.map((id) => {
    const entry = registry.get(id);
    // A preview's own slot is not last-good: a failed reveal leaves it removed.
    if (entry === undefined || entry.previewOwned !== undefined) {
      return {
        id,
        existed: false,
        definition: undefined,
        body: undefined,
        retainComponentResult: true,
        removed: false,
        live: [],
        sites: registry.snapshotSites(id),
      };
    }
    return {
      id,
      existed: true,
      definition: entry.definition,
      body: entry.body,
      retainComponentResult: entry.retainComponentResult,
      removed: entry.removed,
      live: [...entry.live],
      sites: registry.snapshotSites(id),
    };
  });
}

function restoreSlots(registry: Registry, rows: readonly SlotSnapshot[]): void {
  for (const row of rows) {
    registry.restoreSites(row.id, row.sites);
    const entry = registry.get(row.id);
    if (entry === undefined) continue;
    if (!row.existed) {
      // Phase 1 may have created an add. Last-good did not have this slot.
      entry.definition = row.definition;
      entry.body = row.body;
      entry.retainComponentResult = row.retainComponentResult;
      entry.removed = true;
      continue;
    }
    entry.definition = row.definition;
    entry.body = row.body;
    entry.retainComponentResult = row.retainComponentResult;
    entry.removed = row.removed;
    // A throwing first-run can drop the node from `entry.live` via owner cleanup
    // before restore. Swap the snapshotted nodes or last-good never lands on them.
    for (const node of row.live) entry.live.add(node);
    swapEntry(row.id, entry);
  }
}

type Deferred = {
  readonly promise: Promise<unknown>;
  readonly reject: (error: LoaderFailure) => void;
  failure?: LoaderFailure;
};

function pendingBody(item: Deferred): () => unknown {
  const error = item.failure;
  if (error !== undefined)
    return () => {
      throw error;
    };
  return () => item.promise;
}

function deferred(): Deferred {
  let reject!: (error: LoaderFailure) => void;
  const promise = new Promise<unknown>((_resolve, rejectPromise) => {
    reject = rejectPromise;
  });
  // A failed add may have no reader yet. Mark the promise handled here while
  // retaining the original rejecting promise as the slot body's value.
  void promise.catch(() => undefined);
  return { promise, reject };
}

function missingPatchSlot(id: SlotId): never {
  throw new ClientExecutionError(
    "KST_SLOT_NOT_DEFINED",
    `patch names a missing slot: ${id}`,
    "system",
    {
      slot: id,
    },
  );
}

function wrongPatchDefinition(id: SlotId): never {
  throw new ClientExecutionError(
    "KST_DUPLICATE_SLOT_DEFINITION",
    `patch chunk defined a slot outside its write/add set: ${id}`,
    "system",
    { slot: id },
  );
}

function shapeFailure(id: SlotId): LoaderFailure {
  return new LoaderFailure(id, "<delta>", "<delta>", "shape");
}

/**
 * Two live instance chains rewritten onto one, or a rename onto a chain that is live and is not
 * itself renamed away. Either way two owner sets would claim one identity, so the patch is refused
 * before flush and the last-good tree keeps everything it has.
 *
 * A well-formed application plan cannot produce one: its `to` paths are injective. So this names
 * malformed or hostile certified input and remains a system-axis refusal.
 *
 * Diagnostic: `site-rename-collision` is a NEW member of KST_SITE_IDENTITY_CORRESPONDENCE_INVALID's closed `reason` vocabulary. Client D
 * owns `docs/specs/diagnostics.md`; the code, fault and repair id are unchanged.
 *
 * The colliding chains stay OUT of both the message and the params. A `<For>` row's chain
 * link carries the client's own row key, which is authored data; the roster the project service already
 * holds is where the colliding paths are read from.
 */
function refuseChainCollision(count: number): never {
  throw new ClientExecutionError(
    KST_SITE_IDENTITY_CORRESPONDENCE_INVALID,
    "site roster renames two live instance chains onto one identity",
    "system",
    { reason: "site-rename-collision", count: String(count) },
  );
}

type StructuralPhase = "apply" | "rollback" | "cleanup";

/**
 * KST_ACTIVATION_TRANSACTION_FAILED — generic exception after preflight at the structural apply, rollback, or cleanup
 * boundary.
 *
 * Coded refusals stay themselves: preflight KST_DUPLICATE_SLOT_DEFINITION/KST_SLOT_NOT_DEFINED, collision KST_SITE_IDENTITY_CORRESPONDENCE_INVALID, and per-slot
 * LoaderFailure. Those are named verdicts, not a torn transaction, and they
 * fire before any last-good mutation. `apply` and `rollback` restore predecessor bodies, removed
 * flags, site/host/child identity and last-good invocation, then raise this row. `cleanup` means
 * the successor already committed and was retained; cleanup was incomplete. Params keep the
 * registry shape `{component,phase,projectId?,slot?,detail?}`: a failed reveal names the uncoded
 * exception it ran into, and the slot whose successor body threw it when one did.
 */
function structuralTransactionFailure(
  phase: StructuralPhase,
  projectId: string | undefined,
  cause?: { readonly slot: SlotId | undefined; readonly error: unknown },
): ClientExecutionError {
  const params = Object.freeze({
    component: "patch-transaction",
    phase,
    ...(typeof projectId === "string" && projectId.length > 0 ? { projectId } : {}),
    ...(cause?.slot === undefined ? {} : { slot: cause.slot }),
    ...(cause === undefined ? {} : { detail: uncodedDetail(cause.error) }),
  });
  return new ClientExecutionError(
    KST_ACTIVATION_TRANSACTION_FAILED,
    phase === "cleanup"
      ? "structural cleanup failure; successor already committed"
      : `structural ${phase} failure`,
    "system",
    params,
    "report-system-fault",
  );
}

function swap(id: SlotId, node: SlotNode<unknown>, body: (prev?: unknown) => unknown): void {
  try {
    swapSlotBody(node, body);
  } catch (error) {
    if (error instanceof NotASlotNodeError) {
      throw new ClientExecutionError(
        "KST_SLOT_NOT_DEFINED",
        `registry contains a non-slot node: ${id}`,
        "system",
        { slot: id },
      );
    }
    throw error;
  }
}

function slotNodeBody(node: SlotNode<unknown>, id: SlotId, entry: RegistryEntry) {
  return bodyForSlotNode(node, id, entry.body, undefined, entry.retainComponentResult);
}

function swapEntry(id: SlotId, entry: RegistryEntry): void {
  for (const node of entry.live) swap(id, node, slotNodeBody(node, id, entry));
}

/**
 * Define an agent preview's added entry slots (`ClientStore.previewSlots`): each is written with
 * its body as a patch lands an added slot, but one the displaced preview handed over (its end left
 * it defined), which stays as it is, its views live: an entry body reads the instance's entry by
 * id, which this preview's update moves. The result withdraws each slot this preview still owns,
 * as phase 1 removes one: its tombstone retires what it owns, and a reader left on it ends coded
 * (KST_STALE_SLOT_READ) rather than rendering the candidate's page. A release that reserved or
 * landed the slot owns it, as does a successor preview that took it.
 */
export function definePreviewSlots(
  registry: Registry,
  bodies: ReadonlyMap<SlotId, unknown>,
): () => void {
  for (const id of bodies.keys())
    if (registry.has(id) && registry.get(id)?.previewOwned === undefined)
      throw new ClientExecutionError(
        "KST_DUPLICATE_SLOT_DEFINITION",
        `preview adds a live slot: ${id}`,
        "system",
        {
          slot: id,
        },
      );
  const owner = {};
  for (const [id, body] of bodies) {
    if (registry.has(id)) registry.get(id)!.previewOwned = owner;
    else registry.write(id, body).previewOwned = owner;
  }
  return () => {
    for (const id of bodies.keys()) {
      const entry = registry.get(id);
      if (entry?.previewOwned !== owner) continue;
      const tombstone = new LoaderFailure(id, "<removed>", "<removed>", "removed");
      registry.write(
        id,
        () => {
          throw tombstone;
        },
        true,
      );
      swapEntry(id, entry);
    }
  };
}

function preflight(registry: Registry, ws: PatchWriteSet): void {
  for (const id of ws.write) {
    if (!registry.has(id)) missingPatchSlot(id);
  }
  for (const id of ws.remove) {
    // A retry sibling repeats removals from the failed predecessor. The retained tombstone proves
    // that transition already ran, so repeating it is an idempotent no-op rather than KST_SLOT_NOT_DEFINED.
    if (!registry.has(id) && registry.get(id)?.removed !== true) missingPatchSlot(id);
  }
  for (const id of ws.add) {
    if (registry.released(id)) {
      throw new ClientExecutionError(
        "KST_DUPLICATE_SLOT_DEFINITION",
        `patch adds a live slot: ${id}`,
        "system",
        {
          slot: id,
        },
      );
    }
  }
}

export function beginPatch(ws: PatchWriteSet, opts: BeginPatchOptions): PatchTransaction {
  const registry = registryForStore(opts.store);
  const mode = opts.mode ?? "live";
  preflight(registry, ws);
  const slotSnapshot = snapshotSlots(registry, ws);
  /** Commits the site migration's disposals, or reverts its renames. */
  let settleMigration: ((succeeded: boolean) => void) | undefined;
  /** Inverse host/child maps. Identity revert must run even if later restore work throws. */
  let revertMigration: (() => void) | undefined;
  /** Site-map install, deferred until after collision checks so last-good is untouched. */
  let applyMigration: (() => void) | undefined;

  // Hosts and children key off the same instance chain. Plan both before any mutation.
  // The certified plan covers the whole image, including ambiguous sites in unchanged owners.
  // Those owners do not rerun in this patch: disposing their children would erase live UI with
  // no successor invocation to replace it. Project structural operations onto the actual write
  // set; an affected ancestor's operation still covers its complete descendant path.
  const changedSlots = new Set([...ws.write, ...ws.add, ...ws.remove]);
  // The anchors come from the whole plan: the entry's own rows may be filtered out here while a
  // changed nested declaration's rows, anchored at the same root, remain.
  const applicationPlan: MigrationRows | undefined =
    opts.applicationPlan === undefined
      ? undefined
      : {
          renames: opts.applicationPlan.renames.filter((row) =>
            changedSlots.has(row.declarationSlot),
          ),
          disposals: opts.applicationPlan.disposals.filter((row) =>
            changedSlots.has(row.declarationSlot),
          ),
          anchors: migrationAnchors(opts.applicationPlan),
        };
  let journal: MigrationJournal | undefined;
  if (applicationPlan !== undefined) {
    const hostPlan = planHostMigration(applicationPlan, opts.store);
    const childPlan = planChildMigration(applicationPlan, opts.store);
    const colliding = hostPlan.collisions.length + childPlan.collisions.length;
    if (colliding !== 0) refuseChainCollision(colliding);

    const activeJournal = createMigrationJournal();
    journal = activeJournal;
    applyMigration = (): void => {
      if (!applyHostMigration(applicationPlan, hostPlan, opts.store, activeJournal)) {
        throw new ClientExecutionError(
          KST_SITE_IDENTITY_CORRESPONDENCE_INVALID,
          "host migration refused a plan that passed the pre-flush check",
          "system",
          { reason: "migration-plan-unstable", owner: "host" },
          "report-system-fault",
        );
      }
      if (!applyChildMigration(childPlan, activeJournal, opts.store)) {
        throw new ClientExecutionError(
          KST_SITE_IDENTITY_CORRESPONDENCE_INVALID,
          "child migration refused a plan that passed the pre-flush check",
          "system",
          { reason: "migration-plan-unstable", owner: "child" },
          "report-system-fault",
        );
      }
    };

    revertMigration = (): void => {
      activeJournal.rollback();
    };

    settleMigration = (succeeded: boolean): void => {
      if (succeeded) {
        activeJournal.commit();
        return;
      }
      revertMigration?.();
    };
  }

  /**
   * Write-set removals park child owners here so a later reveal failure can restore
   * identity when BeginPatchOptions has no application plan. When a site journal exists,
   * retirement uses that same journal so rollback restores parks then inverts moves.
   */
  const retirementJournal =
    journal === undefined && ws.remove.length > 0 ? createMigrationJournal() : undefined;
  let retirementClosed = false;
  const releaseRetirement = (commit: boolean): void => {
    if (retirementClosed) return;
    retirementClosed = true;
    if (retirementJournal === undefined) return;
    if (commit) retirementJournal.commit();
    else retirementJournal.rollback();
  };
  const bindRetirement = (): (() => void) => {
    const active = journal ?? retirementJournal;
    if (active === undefined) return () => undefined;
    return bindChildRetirementJournal(active, opts.store);
  };

  const pending = new Set<SlotId>([...ws.write, ...ws.add]);
  const deferredBySlot = new Map<SlotId, Deferred>();
  for (const id of pending) deferredBySlot.set(id, deferred());
  const landed: SlotId[] = [];
  const failed: SlotId[] = [];
  /** Every slot phase 1 actually swapped to its placeholder body. See #921 in `landBody`. */
  const phaseOne = new Set<SlotId>();
  const allowed = new Set<SlotId>([...ws.write, ...ws.add]);
  const removed = new Set(ws.remove);
  let settledDone = false;
  const preparedBodies = new Map<SlotId, unknown>();
  const preparedSites = new Map<
    SlotId,
    Array<{
      readonly table: SiteTable;
      readonly url: string | undefined;
    }>
  >();
  let revealed = false;
  let aborted = false;
  /** True while commit drains successor bodies. Migration commit and success settlement wait until after that drain. */
  let drainingReveal = false;
  /** Child sweep, host expire, and successful managed-query finish run once after a successful reveal. */
  let successSettlementScheduled = false;
  /** First successor-body throw during the reveal drain. Commit rethrows KST_ACTIVATION_TRANSACTION_FAILED after restore. */
  let revealError: unknown;
  /** The slot whose successor body threw `revealError`; a boundary-recorded error names none. */
  let revealErrorSlot: SlotId | undefined;
  /** The write and add module scopes a reveal-time read recomputes first (`Registry.pullScopes`). */
  const revealScopes: ReadonlySet<SlotId> = new Set(
    [...ws.write, ...ws.add].filter((id) => isModuleScopeSlot(id)),
  );
  /** Component errors a boundary recorded while `failReveal` drains the restored last good. */
  let rollbackDrainErrors: unknown[] | undefined;
  /** First non-halt identity-rollback failure. Revealed last-good restore must not report only apply. */
  let migrationRollbackError: unknown;
  let hostSweep: HostSweepToken | undefined;
  const revealedNodes: Array<{ id: SlotId; node: SlotNode<unknown> }> = [];
  const deferredRowSwaps: Array<{
    depth: number;
    entry: RegistryEntry;
    node: SlotNode<unknown>;
    run: () => void;
  }> = [];
  let finishManagedQueryReplacement: (() => void) | undefined;
  let resolveSettled!: (result: { landed: SlotId[]; failed: SlotId[] }) => void;
  const settled = new Promise<{ landed: SlotId[]; failed: SlotId[] }>((resolve) => {
    resolveSettled = resolve;
  });

  /** Fires `onRevealFailure` once. See {@link BeginPatchOptions.onRevealFailure}. */
  let revealFailureNotified = false;
  function notifyRevealFailure(): void {
    if (revealFailureNotified) return;
    revealFailureNotified = true;
    try {
      opts.onRevealFailure?.();
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      // A hostile listener must not replace the failure this transaction is already handling.
    }
  }

  /** Fires `onLastGoodRestored` once. See {@link BeginPatchOptions.onLastGoodRestored}. */
  let lastGoodRestoredNotified = false;
  function notifyLastGoodRestored(): void {
    if (lastGoodRestoredNotified) return;
    lastGoodRestoredNotified = true;
    try {
      opts.onLastGoodRestored?.();
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
    }
  }

  function failReveal(error: unknown): never {
    if (isPermanentReactiveHalt(error)) throw error;
    notifyRevealFailure();
    // A throw from the reveal drain is a failed patch. Do not sweep children or expire host
    // moves — those run only after a successful drain. Halt must be cleared BEFORE restore:
    // after haltReactivity, swapSlotBody writes are ignored, so last-good cannot land until
    // scheduling is revived. That reset is transaction-owned; the unclaimed-effect halt is
    // owned separately.
    resetErrorHalt();
    let rollbackTorn = false;
    try {
      restoreLastGood();
    } catch (restoreError) {
      if (isPermanentReactiveHalt(restoreError)) throw restoreError;
      if (restoreError instanceof ClientExecutionError) throw restoreError;
      if (migrationRollbackError === undefined) migrationRollbackError = restoreError;
      rollbackTorn = true;
    }
    // landBody replaced `_fn` on these nodes. Restore via `entry.live` can miss
    // a node whose owner cleanup already dropped it. Put last-good back on the
    // exact nodes that ran the successor so the drain cannot re-execute it.
    for (const revealed of revealedNodes) {
      const row = slotSnapshot.find((slot) => slot.id === revealed.id);
      if (row === undefined || !row.existed) continue;
      const entry = registry.get(revealed.id);
      if (entry === undefined) continue;
      entry.live.add(revealed.node);
      swap(
        revealed.id,
        revealed.node,
        bodyForSlotNode(
          revealed.node,
          revealed.id,
          row.body,
          undefined,
          !isModuleScopeSlot(revealed.id),
        ),
      );
    }
    const leftoverOf = (drainError: unknown): boolean =>
      drainError instanceof Error && error instanceof Error && drainError.message === error.message;
    rollbackDrainErrors = [];
    // The restored bodies read the restored scopes, not the successors the reveal evaluated.
    const outerScopes = registry.pullScopes(revealScopes);
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          flush();
          break;
        } catch (drainError) {
          if (isPermanentReactiveHalt(drainError)) throw drainError;
          resetErrorHalt();
          if (!leftoverOf(drainError)) {
            rollbackTorn = true;
            break;
          }
        }
      }
      // A component boundary recorded a last-good render failure instead of throwing it.
      if (rollbackDrainErrors.some((drainError) => !leftoverOf(drainError))) rollbackTorn = true;
    } finally {
      registry.pullScopes(outerScopes);
      rollbackDrainErrors = undefined;
    }
    try {
      finishManagedQueryReplacement?.();
      finishManagedQueryReplacement = undefined;
    } catch (finishError) {
      if (isPermanentReactiveHalt(finishError)) throw finishError;
      rollbackTorn = true;
    }
    try {
      protectLastGoodHosts(opts.store);
    } catch (protectError) {
      if (isPermanentReactiveHalt(protectError)) throw protectError;
      rollbackTorn = true;
    }
    try {
      releaseHostSweep();
    } catch (releaseError) {
      if (isPermanentReactiveHalt(releaseError)) throw releaseError;
      rollbackTorn = true;
    }
    try {
      clearHostReclaims(hostSweep);
      hostSweep = undefined;
    } catch (expireError) {
      if (isPermanentReactiveHalt(expireError)) throw expireError;
      rollbackTorn = true;
    }
    aborted = true;
    const cause =
      error instanceof ClientExecutionError ? undefined : { slot: revealErrorSlot, error };
    if (rollbackTorn || migrationRollbackError !== undefined) {
      throw reportStructuralFailure("rollback", cause);
    }
    if (cause === undefined) throw error;
    throw reportStructuralFailure("apply", cause);
  }

  function scheduleSuccessSettlement(): void {
    if (!settledDone || failed.length !== 0 || drainingReveal || successSettlementScheduled) return;
    successSettlementScheduled = true;
    // Resume before the settlement flush so a successor `null` is an authoritative vacancy.
    // Prepared reveal must not resume earlier: last-good fallback during the drain would sweep
    // parked hosts while the journal is still open.
    try {
      releaseHostSweep();
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      clearHostReclaims(hostSweep);
      hostSweep = undefined;
      throw reportStructuralFailure("apply");
    }
    // Child sweep cannot run here. A leaving site's onCleanup only HOLDs after this computed
    // returns, so a synchronous sweep sees an empty hold and the next remount resurrects the
    // instance. Host expire cannot either: nested `_$ref` bodies are still queued computeds, and
    // `flush()` is a no-op while a drain is already running. Both wait for `onSettled` after
    // successor bodies and owner cleanups. Zero live nodes must not skip this: the successor is
    // already installed, and owner/host/managed-query settlement is not first-run-gated.
    let cancelled = false;
    let successorFinalized = false;
    let cleanupReported = false;
    const publishCleanupFault = (): void => {
      if (cleanupReported) return;
      cleanupReported = true;
      try {
        reportStructuralFailure("cleanup");
      } catch (reportError) {
        if (isPermanentReactiveHalt(reportError)) throw reportError;
        // A hostile report must not re-open rollback after the successor committed.
      }
    };
    const settleOwners = (): void => {
      if (cancelled) return;
      successorFinalized = true;
      let firstError: unknown;
      const attempt = (step: () => void): void => {
        try {
          step();
        } catch (error) {
          if (isPermanentReactiveHalt(error)) throw error;
          if (firstError === undefined) firstError = error;
        }
      };
      // Drain has succeeded. Commit parked host/child identity only now: an earlier
      // journal.commit() would close the journal so a later reveal throw could not roll back.
      // After this starts, rollback is impossible; generic cleanup faults stay on the successor.
      attempt(() => {
        try {
          settleMigration?.(true);
        } finally {
          settleMigration = undefined;
        }
      });
      attempt(() => {
        releaseRetirement(true);
      });
      attempt(() => {
        sweepChildOwners(opts.store);
      });
      attempt(() => {
        try {
          expireUnclaimedHostMovesAfterReveal(opts.store, journal, hostSweep);
        } finally {
          hostSweep = undefined;
        }
      });
      attempt(() => {
        const finish = finishManagedQueryReplacement;
        finishManagedQueryReplacement = undefined;
        finish?.();
      });
      // The browser holds no record of what a content that never ran reads, so any patch that
      // landed code retries it. A patch of styles alone changed no code. The retry waits for the
      // reveal's error propagation to end: the successor is already final, so nothing could roll
      // back a recorded error, and the content's own boundary would render empty. Out of that
      // scope, an error that throws again reaches its authored `Errored`.
      if (landed.length !== 0) {
        queueMicrotask(() => {
          try {
            withClientReactiveStimulus("accepted-revision", () => {
              retryHydratedErrors();
              registry.retryScopeFailureReaders(landed);
              registry.retryContainedFallbacks();
              flush();
              if (!anySlotFailing()) opts.failuresHealed?.();
            });
          } catch (error) {
            // A permanent halt already published its own diagnostic.
            if (!isPermanentReactiveHalt(error)) publishCleanupFault();
          }
        });
      }
      // After the reveal's caller has committed it (a replaced interpreted instance disposes its
      // views then), a held route level still live is a stale reader: it reads its tombstone.
      const held = heldRouteLevels.splice(0);
      if (held.length !== 0) {
        queueMicrotask(() => {
          try {
            withClientReactiveStimulus("accepted-revision", () => {
              for (const { id, node } of held) {
                const entry = registry.get(id);
                if (entry?.removed === true && entry.live.has(node))
                  swap(id, node, slotNodeBody(node, id, entry));
              }
              flush();
            });
          } catch (error) {
            if (!isPermanentReactiveHalt(error)) publishCleanupFault();
          }
        });
      }
      if (firstError !== undefined) publishCleanupFault();
    };
    runWithOwner(null, () => onSettled(settleOwners));
    try {
      flush();
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      if (successorFinalized) {
        publishCleanupFault();
        return;
      }
      cancelled = true;
      if (mode === "prepare" && revealed) failReveal(error);
      try {
        let rollbackFailed = false;
        try {
          settleMigration?.(false);
        } catch (rollbackError) {
          if (isPermanentReactiveHalt(rollbackError)) throw rollbackError;
          rollbackFailed = true;
          if (migrationRollbackError === undefined) migrationRollbackError = rollbackError;
        }
        settleMigration = undefined;
        try {
          releaseRetirement(true);
        } catch (retirementError) {
          if (isPermanentReactiveHalt(retirementError)) throw retirementError;
        }
        try {
          finishManagedQueryReplacement?.();
        } catch (finishError) {
          if (isPermanentReactiveHalt(finishError)) throw finishError;
          // Finish still runs; identity rollback is the terminal cause when it failed.
        }
        finishManagedQueryReplacement = undefined;
        if (rollbackFailed || migrationRollbackError !== undefined) {
          throw reportStructuralFailure("rollback");
        }
        throw reportStructuralFailure("apply");
      } finally {
        clearHostReclaims(hostSweep);
        hostSweep = undefined;
      }
    }
  }

  function reportStructuralFailure(
    phase: StructuralPhase,
    cause?: { readonly slot: SlotId | undefined; readonly error: unknown },
  ): ClientExecutionError {
    const diagnostic = structuralTransactionFailure(phase, opts.projectId, cause);
    // Injected channel only. `report` is required on the function signature so rollback KST_ACTIVATION_TRANSACTION_FAILED
    // cannot disappear into a missing sink. Apply throws this error from beginPatch (the loader
    // republishes it). Rollback and cleanup report it here and still settle; fail()/land() never
    // rethrow. Cleanup must not claim last-good restoration.
    opts.report({
      code: diagnostic.code,
      params: diagnostic.params,
      fault: diagnostic.fault,
      repairId: diagnostic.repairId,
    });
    return diagnostic;
  }

  function restoreLastGood(): void {
    notifyRevealFailure();
    let identityError: unknown;
    try {
      revertMigration?.();
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      identityError = error;
    }
    revertMigration = undefined;
    settleMigration = undefined;
    try {
      releaseRetirement(false);
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      if (identityError === undefined) identityError = error;
    }
    restoreSlots(registry, slotSnapshot);
    if (identityError !== undefined) throw identityError;
    // Only a whole restore: with identity rollback torn — here or in an earlier per-slot fallback —
    // chain text no longer names the predecessor placements, so nothing may be seeded by it.
    if (migrationRollbackError === undefined) notifyLastGoodRestored();
  }

  function releaseHostSweep(): void {
    resumeHostSweep(opts.store);
  }

  function finishIfSettled(): void {
    if (settledDone || pending.size !== 0) return;
    if (mode === "prepare" && !revealed) {
      settledDone = true;
      resolveSettled({ landed: [...landed], failed: [...failed] });
      return;
    }
    settledDone = true;
    const phase = failed.length === 0 ? "apply" : "rollback";
    // Settlement always completes. A coded or generic throw from revert/commit becomes one
    // KST_ACTIVATION_TRANSACTION_FAILED; fail() must not hang or throw. Apply (beginPatch) throws from the flush catch,
    // not here. Successful migration commit waits for settleOwners after the reveal drain.
    let torn = false;
    let terminal = false;
    try {
      try {
        if (failed.length !== 0) settleMigration?.(false);
      } catch (error) {
        if (isPermanentReactiveHalt(error)) throw error;
        settleMigration = undefined;
        torn = true;
      }
      if (failed.length !== 0) {
        // Everything below re-runs predecessor bodies (restore, then `flush`), so detach first.
        notifyRevealFailure();
        // Identity invert already ran when this patch had a migration journal.
        // A successor that reminted at a vacated source is still installed: the
        // post-fail flush would remint again. Restore every last-good body,
        // including landed successors, so that flush runs the predecessor.
        // Without a journal, failed slots keep their pending body so a retry
        // can consume carry and a LoaderFailure stay pending. A sole failed
        // slot (nothing landed) must stay pending even when a site roster
        // allocated a journal — restoring that write would hide the per-slot
        // fallback 34(d) commits. Removals are different: phase 1 already
        // tombstoned them onto the same journal that rollback just unparked,
        // so restoring those slots is what keeps declaration and child one
        // outcome. Roster-bearing patches have no separate retirement journal
        // to commit, and retry skips an already-removed declaration.
        if (journal !== undefined && (landed.length !== 0 || ws.remove.length !== 0)) {
          try {
            restoreSlots(
              registry,
              landed.length !== 0
                ? slotSnapshot
                : slotSnapshot.filter((row) => removed.has(row.id)),
            );
          } catch (error) {
            if (isPermanentReactiveHalt(error)) throw error;
            torn = true;
          }
          try {
            releaseRetirement(false);
          } catch (error) {
            if (isPermanentReactiveHalt(error)) throw error;
            torn = true;
          }
        } else {
          try {
            releaseRetirement(true);
          } catch (error) {
            if (isPermanentReactiveHalt(error)) throw error;
            torn = true;
          }
        }
        // A sole failed slot must still clear as pending (LoaderFailure). An
        // unlanded sibling after a land is not an authoritative vacancy: arm
        // protection before the drain so the first non-deferred close cannot
        // treat the sibling as empty, and leave it set until the next beginPatch.
        if (landed.length !== 0) protectLastGoodHosts(opts.store);
        // Drain while sweep is still deferred. Then resume exactly once.
        try {
          flush();
        } catch (error) {
          if (isPermanentReactiveHalt(error)) throw error;
          torn = true;
        }
        try {
          finishManagedQueryReplacement?.();
          finishManagedQueryReplacement = undefined;
        } catch (error) {
          if (isPermanentReactiveHalt(error)) throw error;
          torn = true;
        }
        try {
          releaseHostSweep();
        } catch {
          torn = true;
        }
        try {
          clearHostReclaims(hostSweep);
          hostSweep = undefined;
        } catch (error) {
          if (isPermanentReactiveHalt(error)) throw error;
          torn = true;
        }
      }
      // A successful successor that returned null is then an authoritative
      // vacancy on later drains. Prepared reveal holds the window until after
      // the drain so a throw can still roll back an open journal.
      try {
        scheduleSuccessSettlement();
      } catch (error) {
        if (isPermanentReactiveHalt(error)) throw error;
        if (mode === "prepare" && revealed && failed.length === 0) throw error;
        torn = true;
      }
      if (torn) {
        try {
          reportStructuralFailure(phase);
        } catch (error) {
          if (isPermanentReactiveHalt(error)) throw error;
          // A hostile report must not make fail() throw after settlement has begun.
        }
      }
    } catch (error) {
      if (isPermanentReactiveHalt(error)) terminal = true;
      throw error;
    } finally {
      if (!terminal) resolveSettled({ landed: [...landed], failed: [...failed] });
    }
  }

  function requirePending(id: SlotId): Deferred {
    const item = deferredBySlot.get(id);
    if (!item || !pending.has(id)) {
      throw new ClientExecutionError(
        "KST_DUPLICATE_SLOT_DEFINITION",
        `slot is not pending in this patch: ${id}`,
        "system",
        { slot: id },
      );
    }
    return item;
  }

  function capturePreparedSite(id: SlotId, table: SiteTable): void {
    const tables = preparedSites.get(id) ?? [];
    tables.push({ table, url: currentSiteModuleUrl() });
    preparedSites.set(id, tables);
  }

  function installCapturedSites(id: SlotId): void {
    for (const staged of preparedSites.get(id) ?? []) {
      setSiteModuleUrl(staged.url);
      try {
        registry.writeSites(id, staged.table);
      } finally {
        setSiteModuleUrl(undefined);
      }
    }
  }

  function landPrepared(id: SlotId, body: unknown): void {
    requirePending(id);
    if (typeof body !== "function") {
      fail(id, shapeFailure(id));
      return;
    }
    preparedBodies.set(id, body);
    pending.delete(id);
    landed.push(id);
    finishIfSettled();
  }

  /**
   * `awaited` collects a scope a load read asked for before it existed, for the reveal to run once
   * its drain committed the successors; without it, the scope runs here.
   */
  function landBody(id: SlotId, body: unknown, awaited?: SlotId[]): void {
    requirePending(id);
    if (typeof body !== "function") {
      fail(id, shapeFailure(id));
      return;
    }
    // #921 — THE TWO-PHASE ORDERING DEPENDENCY, NAMED AND ASSERTED.
    //
    // Phase 1 (the `flush()` below) swaps every pending slot to a placeholder body before any
    // successor `land`. `swapSlotBody` only SCHEDULES that body, so last-good disposal and
    // successor first-run stay ordered across the write set. A land path that skipped it — a
    // direct tombstone -> add, a future fast path, a `land` racing the flush — fails loudly.
    if (!phaseOne.has(id)) {
      throw new ClientExecutionError(
        "KST_DUPLICATE_SLOT_DEFINITION",
        `patch landed a slot that never ran phase 1: ${id}`,
        "system",
        { slot: id, reason: "phase-one-skipped" },
      );
    }
    try {
      // Site attribution and body become observable at the same swap. Calling
      // the ordinary `_$sites` path here would first re-run the predecessor
      // against successor metadata; landing first would run the successor
      // against predecessor metadata.
      installCapturedSites(id);
      const entry = registry.write(id, body, false);
      const stableBody = entry.body;
      for (const node of [...entry.live]) {
        const lastGoodRow = slotSnapshot.find((slot) => slot.id === id);
        const runLastGood = (props: unknown, error: unknown): unknown => {
          // Before the predecessor's own bytes execute again: see `onRevealFailure`.
          notifyRevealFailure();
          if (
            lastGoodRow === undefined ||
            !lastGoodRow.existed ||
            typeof lastGoodRow.body !== "function"
          )
            throw error;
          // Last-good fallback must see predecessor identity and site metadata. A migrated
          // child table would remint at successor keys and dispose the parked originals.
          // Do not discard a non-halt rollback failure: the journal closes after
          // exhausting callbacks, and failReveal must report phase rollback.
          try {
            revertMigration?.();
          } catch (identityError) {
            if (isPermanentReactiveHalt(identityError)) throw identityError;
            if (migrationRollbackError === undefined) migrationRollbackError = identityError;
          }
          registry.restoreSites(id, lastGoodRow.sites);
          enterLastGoodRun();
          return (lastGoodRow.body as (value: unknown) => unknown)(props);
        };
        const successor = bodyForSlotNode(
          node,
          id,
          (props: unknown) => {
            // The scheduler continues draining sibling mounts after a caught body throw. Once one
            // successor attempt fails, every remaining wrapper must bypass successor code: the first
            // fallback has already restored predecessor metadata for this slot.
            if (mode === "prepare" && revealed && revealError !== undefined) {
              return runLastGood(props, revealError);
            }
            try {
              return (stableBody as (value: unknown) => unknown)(props);
            } catch (error) {
              if (isPermanentReactiveHalt(error)) throw error;
              // Same enterHostRender pass as the successor attempt. Catching outside
              // callBody would exit that pass (and drop hosts) before last-good ran.
              // A managed read's failure is its entry's: the slot's boundary takes it.
              if (!(mode === "prepare" && revealed) || isManagedQueryFailure(error)) throw error;
              if (revealError === undefined) {
                revealError = error;
                revealErrorSlot = id;
              }
              return runLastGood(props, error);
            }
          },
          undefined,
          !isModuleScopeSlot(id),
        );
        const run = (): void => {
          revealedNodes.push({ id, node });
          swap(id, node, successor);
        };
        const depth = drainingReveal
          ? pendingNativeListDepth(opts.store._$origin, node)
          : undefined;
        if (depth === undefined) run();
        else deferredRowSwaps.push({ depth, entry, node, run });
      }
      // A scope code has read re-runs through the root that read opened, and a consumer's read pulls
      // its new record. A scope a load read asked for before it existed opens here, or after the
      // reveal's landing. Any other scope stays unrun, as a fresh load leaves it.
      if (isModuleScopeSlot(id) && registry.scopeAwaited(id)) {
        if (awaited === undefined) (registry.ref(id)({}) as () => unknown)();
        else awaited.push(id);
      }
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      // This restore re-schedules the predecessor body for this slot, so it is a rollback too.
      notifyRevealFailure();
      const row = slotSnapshot.find((slot) => slot.id === id);
      if (row !== undefined) restoreSlots(registry, [row]);
      if (!(error instanceof ClientExecutionError)) {
        try {
          reportStructuralFailure("apply");
        } catch (reportError) {
          if (isPermanentReactiveHalt(reportError)) throw reportError;
          // A hostile report must not hide the land failure.
        }
      }
      if (pending.has(id)) {
        try {
          fail(id, error instanceof LoaderFailure ? error : shapeFailure(id));
        } catch (failError) {
          if (isPermanentReactiveHalt(failError)) throw failError;
          // fail() must not prevent rethrow; production loader catch is then a no-op.
        }
      }
      throw error;
    }
    pending.delete(id);
    landed.push(id);
    finishIfSettled();
  }

  function fail(id: SlotId, error: LoaderFailure): void {
    // Idempotent on an already-failed slot so land-time restore-and-fail plus the loader's catch
    // cannot raise KST_DUPLICATE_SLOT_DEFINITION "not pending" and hang settlement.
    if (!pending.has(id)) {
      if (failed.includes(id)) return;
      requirePending(id);
    }
    const item = requirePending(id);
    item.failure = error;
    item.reject(error);
    pending.delete(id);
    failed.push(id);
    finishIfSettled();
  }

  let capture: Array<{ id: SlotId; body: unknown }> | undefined;
  let siteCapture: Array<{ id: SlotId; table: SiteTable }> | undefined;
  const view: ClientExecutionContext = {
    ...opts.store,
    _$define(id, body) {
      if (!allowed.has(id)) return wrongPatchDefinition(id);
      if (capture) {
        capture.push({ id, body });
        return;
      }
      if (mode === "prepare" && !revealed) {
        landPrepared(id, body);
        return;
      }
      landBody(id, body);
    },
    _$sites(id, table) {
      if (siteCapture) {
        siteCapture.push({ id, table });
        return;
      }
      capturePreparedSite(id, table);
    },
    _$ref: opts.store._$ref,
    _$at: opts.store._$at,
    dispose: opts.store.dispose,
  };

  function land(id: SlotId, moduleOrBody: unknown): void {
    requirePending(id);
    if (typeof moduleOrBody === "function") {
      if (mode === "prepare" && !revealed) {
        landPrepared(id, moduleOrBody);
        return;
      }
      landBody(id, moduleOrBody);
      return;
    }
    const module = moduleOrBody as { default?: unknown } | null;
    if (module === null || typeof module !== "object" || typeof module.default !== "function") {
      fail(id, shapeFailure(id));
      return;
    }

    capture = [];
    siteCapture = [];
    try {
      (module.default as (client: ClientExecutionContext) => void)(view);
      const definitions = capture;
      const sites = siteCapture;
      if (
        definitions.length !== 1 ||
        definitions[0]!.id !== id ||
        sites.some((registration) => registration.id !== id)
      ) {
        fail(id, shapeFailure(id));
        return;
      }
      for (const registration of sites) {
        capturePreparedSite(registration.id, registration.table);
      }
      if (mode === "prepare" && !revealed) {
        landPrepared(id, definitions[0]!.body);
      } else {
        landBody(id, definitions[0]!.body);
      }
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      fail(id, shapeFailure(id));
    } finally {
      capture = undefined;
      siteCapture = undefined;
      setSiteModuleUrl(undefined);
    }
  }

  /**
   * Route levels of removed slots a prepared reveal leaves on their last-good body. A Router mounts
   * a route level in a view its written parent may not own: an interpreted instance replaced
   * because its update was refused keeps its views, and their Routers' levels, live until the
   * reveal's caller commits. Swapped to its tombstone in phase 1, such a level would fail the
   * reveal. One still live after that commit is a stale reader and reads its tombstone then.
   */
  const heldRouteLevels: { readonly id: SlotId; readonly node: SlotNode<unknown> }[] = [];

  /** Phase 1's removals: each removed slot's live nodes swap to its tombstone. */
  function tombstoneRemoved(): void {
    const unbindRetirement = ws.remove.length === 0 ? undefined : bindRetirement();
    try {
      for (const id of ws.remove) {
        const entry = registry.get(id) ?? missingPatchSlot(id);
        if (entry.removed) {
          continue;
        }
        const tombstone = new LoaderFailure(id, "<removed>", "<removed>", "removed");
        const lastGood = entry.body;
        registry.write(
          id,
          () => {
            throw tombstone;
          },
          true,
        );
        for (const node of entry.live) {
          if (mode === "prepare" && registry.routeLevel(node)) {
            heldRouteLevels.push({ id, node });
            // Not swapped, so it does not re-run: a re-run would remount the removed component
            // from fresh state while its old view is still live. Pinned in case it re-runs anyway.
            registry.pin(node, lastGood);
          } else swap(id, node, slotNodeBody(node, id, entry));
        }
      }
    } finally {
      unbindRetirement?.();
    }
  }

  // The placeholder drain and an authoritative `return null` are indistinguishable from inside
  // `exitHostRender`. Hold the orphan sweep for the whole in-flight transaction so a land of one
  // write-set slot plus flush cannot treat an unlanded sibling's pending empty body as vacancy.
  // Rollback and successful settle each release the window exactly once; a successor that
  // returns `null` is then an authoritative vacancy and is swept.
  function revealApply(): void {
    let applyError: unknown;
    finishManagedQueryReplacement = beginManagedQuerySubscriberReplacement(opts.store, [
      ...ws.write,
      ...ws.remove,
    ]);
    hostSweep = deferHostSweep(
      opts.store,
      slotSnapshot.flatMap((row) => row.live),
    );
    try {
      try {
        // One transaction boundary after coded preflight. Host/child apply and
        // phase-1 write/remove/add all restore last-good on a generic throw.
        applyMigration?.();
        flush(() => {
          // Phase 1 is deliberately write → remove → add, the measured order.
          for (const id of ws.write) {
            const entry = registry.get(id) ?? missingPatchSlot(id);
            const item = deferredBySlot.get(id)!;
            registry.write(id, pendingBody(item), false, false);
            swapEntry(id, entry);
            phaseOne.add(id);
          }
          tombstoneRemoved();
          for (const id of ws.add) {
            const item = deferredBySlot.get(id)!;
            const entry = registry.write(id, pendingBody(item), false, false);
            swapEntry(id, entry);
            phaseOne.add(id);
          }
        });
      } catch (error) {
        if (isPermanentReactiveHalt(error)) throw error;
        try {
          restoreLastGood();
          applyError = error;
        } catch (restoreError) {
          if (isPermanentReactiveHalt(restoreError)) throw restoreError;
          applyError =
            restoreError instanceof ClientExecutionError
              ? restoreError
              : structuralTransactionFailure("rollback", opts.projectId);
        }
      }
    } finally {
      sealHostSweep(hostSweep);
      activateHostReclaims(hostSweep);
      // Apply-throw must not leave the window open: there is no transaction to settle.
      // A returned transaction releases at rollback or successful settle, not here.
      if (applyError !== undefined) releaseHostSweep();
    }
    if (applyError !== undefined) {
      try {
        flush();
      } catch (error) {
        if (isPermanentReactiveHalt(error)) throw error;
        // Still raise the primary apply failure.
      }
      try {
        finishManagedQueryReplacement?.();
        finishManagedQueryReplacement = undefined;
      } catch (error) {
        if (isPermanentReactiveHalt(error)) throw error;
        // Preserve the primary apply failure.
      }
      try {
        clearHostReclaims(hostSweep);
        hostSweep = undefined;
      } catch (error) {
        if (isPermanentReactiveHalt(error)) throw error;
        // Preserve the primary apply failure.
      }
      if (applyError instanceof ClientExecutionError) throw applyError;
      throw structuralTransactionFailure("apply", opts.projectId);
    }
    finishIfSettled();
  }

  function prepareIsComplete(): boolean {
    if (failed.length !== 0) return false;
    for (const id of ws.write) {
      if (!preparedBodies.has(id)) return false;
    }
    for (const id of ws.add) {
      if (!preparedBodies.has(id)) return false;
    }
    return true;
  }

  function commit(): void {
    if (mode === "live" || aborted || revealed) return;
    // A successor's expression or effect error reaches a component boundary, not the body
    // wrapper: the boundary records it here, and the drain below fails the reveal with it.
    // During the rollback drain a recorded error tears the rollback instead (`failReveal`).
    const recordRevealError = (error: unknown): void => {
      if (rollbackDrainErrors !== undefined) rollbackDrainErrors.push(error);
      else revealError ??= error;
    };
    withComponentErrorPropagation(
      () =>
        withClientReactiveStimulus("accepted-revision", () => {
          // Incomplete prepare is not a reveal. Calling revealApply would swap write
          // slots onto a throwing pending body and vacate last-good without restore.
          if (!prepareIsComplete()) {
            throw reportStructuralFailure("apply");
          }
          revealed = true;
          settledDone = false;
          const captured = [...preparedBodies.entries()];
          landed.length = 0;
          for (const [id] of captured) pending.add(id);
          revealApply();
          try {
            // Hold success settlement across land and the reveal drain. Successor bodies are only
            // scheduled by landBody; drain them inside commit so a throw restores last-good and
            // escapes. A later external flush must not be the reveal.
            drainingReveal = true;
            // A successor reading an imported write or add scope recomputes it first, as ESM
            // evaluates imports before importers; landing order and heap order are arbitrary.
            const outerScopes = registry.pullScopes(revealScopes);
            let terminalDrain = false;
            try {
              const awaited: SlotId[] = [];
              for (const [id, body] of captured) {
                landBody(id, body, awaited);
              }
              flush();
              // An awaited added scope reads the successors of the scopes it imports, and runs
              // outside the drain: an untracked read there sees committed values, so it runs once
              // the drain committed them. A throw fails the reveal as a successor body's does.
              for (const id of awaited) {
                if (revealError !== undefined) break;
                try {
                  (registry.ref(id)({}) as () => unknown)();
                } catch (error) {
                  if (isPermanentReactiveHalt(error)) throw error;
                  revealError = error;
                  revealErrorSlot = id;
                }
              }
              if (awaited.length !== 0) flush();
              // An updated parent can claim a retained list and rebuild these rows.
              // Only surviving old nodes still need an explicit slot update. Drain
              // outer lists first so their mappers can replace nested list claimants
              // before an inner row consumes its one permitted signal transfer.
              while (deferredRowSwaps.length > 0 && revealError === undefined) {
                const depth = Math.min(...deferredRowSwaps.map((row) => row.depth));
                for (let i = 0; i < deferredRowSwaps.length;) {
                  const row = deferredRowSwaps[i]!;
                  if (row.depth !== depth) {
                    i++;
                    continue;
                  }
                  deferredRowSwaps.splice(i, 1);
                  if (row.entry.live.has(row.node)) row.run();
                }
                flush();
              }
            } catch (error) {
              if (isPermanentReactiveHalt(error)) terminalDrain = true;
              throw error;
            } finally {
              registry.pullScopes(outerScopes);
              if (!terminalDrain) drainingReveal = false;
            }
            if (revealError !== undefined) failReveal(revealError);
            scheduleSuccessSettlement();
          } catch (error) {
            if (isPermanentReactiveHalt(error)) throw error;
            if (
              error instanceof ClientExecutionError &&
              error.code === KST_ACTIVATION_TRANSACTION_FAILED
            )
              throw error;
            failReveal(revealError ?? error);
          }
        }),
      recordRevealError,
    );
  }

  let reserved = false;
  /** Component slots only: a module scope read before commit keeps today's missing-slot refusal. */
  const reservable = ws.add.filter((id) => !isModuleScopeSlot(id));
  function reserveAdded(): void {
    if (mode === "live" || aborted || revealed || reserved) return;
    reserved = true;
    for (const id of reservable)
      registry.write(id, pendingBody(deferredBySlot.get(id)!), false, false);
  }

  function abort(): void {
    if (mode === "live" || aborted) return;
    aborted = true;
    if (revealed) return;
    if (reserved) {
      const added = new Set(reservable);
      restoreSlots(
        registry,
        slotSnapshot.filter((row) => added.has(row.id)),
      );
      // A reader of a reservation ends coded rather than pending for ever.
      for (const id of reservable) {
        const item = deferredBySlot.get(id)!;
        if (item.failure !== undefined) continue;
        const error = new LoaderFailure(id, "<aborted>", "<aborted>", "removed");
        item.failure = error;
        item.reject(error);
      }
    }
    preparedBodies.clear();
    preparedSites.clear();
    try {
      releaseRetirement(true);
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
    }
  }

  if (mode === "live") {
    revealApply();
  } else {
    finishIfSettled();
  }

  return {
    view,
    land,
    fail,
    pending,
    settled,
    reserveAdded,
    commit,
    abort,
  };
}

export function slotOfNode(node: object): SlotId | undefined {
  return registrySlotOfNode(node);
}
