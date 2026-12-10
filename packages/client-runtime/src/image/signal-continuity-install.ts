// The installing half of signal correspondence, and native rollback capture.
// One small stateful object per install attempt.
//
// The problem it solves, concretely. An edited `Editor` re-runs its body, `createSignal("")` makes
// a fresh native pair, and the draft the user typed is gone. The value may be copied only when it
// is provably the same, single signal, and only BEFORE the successor body reads the new pair --
// after the first read, a copy would be a visible jump.
//
// The signal capture has four responsibilities:
//
//   1. at attempt entry, read signal values and snapshot stores under `untrack`: preserved stores
//      in re-run slots for the successor, and every store of a re-run slot whose origin the
//      predecessor plan lists as transferable, for a rollback;
//   2. inside `_$origin`, for each target, ask the pure matcher and — on `transfer` — write the
//      captured value into the still-unobserved node before the port returns the pair;
//   3. if the reveal fails, seed the re-run PREDECESSOR bodies from the same capture;
//   4. keep the decisions, and build `SignalContinuityReportV1` from them, one report per path.
//
// Capture has no second matcher pass, metering, or values that outlive synchronous reveal. This
// module also brackets the native `For` row retention attempt using the same certified plan. A
// target whose `_$origin` runs after `close()` initializes normally and is not reported;
// carried values are never a cache for later mounts.
//
// ROLLBACK IS KEYED BY THE PREDECESSOR'S OWN IDENTITY. When a successor body throws, the landed
// transaction restores last-good and re-runs the PREDECESSOR body inside the same reveal. Those
// calls carry the predecessor image's `_$origin` tokens, which are positional ordinals per
// declaration: deleting one `createSignal` renumbers the rest, so predecessor `o1` can be the
// successor's `o0`. Resolving them against the SUCCESSOR plan could seed one authored signal from
// another, so the forward hook is detached through the transaction's `onRevealFailure` before any
// last-good body re-runs. Rollback seeding instead joins each re-run creation to the value its own
// `(root, declaration slot, origin token, chain text)` held at attempt entry — the live index's
// key, untranslated — and checks policy against the PREDECESSOR plan. The successor plan is not
// consulted. Between `onRevealFailure` and `onLastGoodRestored` a successor body can still run (a
// fresh node of a re-written slot takes the registry's current body), so nothing is seeded in that
// window; every body re-run after the restore is the predecessor's. A cell that cannot be restored
// initializes from its authored initializer and is reported (KST_ROLLBACK_STATE_REINITIALIZED), never silently.

import { beginNativeListAttempt } from "./native-list";
import type { MigrationRowsForTranslation } from "./site-migration";
import { snapshot, untrack } from "solid-js";
import { seedUnobservedSignal, seedUnobservedStore } from "solid-js/instrument";

import {
  SIGNAL_CONTINUITY_MAX_RESETS,
  compareAuthoredSiteAddresses,
  type AuthoredSiteAddress,
  type RuntimeSignalPlanV1,
  type SignalContinuityReportV1,
  type SignalOriginV1,
  type SlotId,
} from "@karst/atlas";

import {
  capturedSourceKey,
  capturedSourceOf,
  decideSignalContinuity,
  isLinkSingleShot,
  type CapturedSignalSource,
} from "./signal-continuity";
import {
  liveSignalOrigins,
  setSignalOriginAttempt,
  signalInstallationContradiction,
  type LiveSignalOrigin,
  type SignalOriginPort,
} from "./signal-origin";

/** The store fields this module touches. `PatchTransaction.view` spreads the store, so it fits. */
type OriginStore = { readonly _$origin: SignalOriginPort };

export interface SignalContinuityAttempt {
  /**
   * The report for the decisions made so far.
   *
   * Valid before and after {@link SignalContinuityAttempt.close}: closing drops the capture, not
   * the decisions. `resets` is in canonical order (see {@link canonicalResets}), so it does not
   * follow the order `_$origin` ran.
   */
  readonly report: () => SignalContinuityReportV1;
  /**
   * The reveal failed: detach the forward hook before any last-good body re-runs. Idempotent.
   *
   * Creations from here until {@link SignalContinuityAttempt.lastGoodRestored} are not seeded:
   * either image's body may be running, and the tokens cannot say which. They are reported only
   * if the restore never comes.
   */
  readonly rollback: () => void;
  /**
   * The transaction put every last-good body back in the registry; the bodies re-run after this
   * are the predecessor's. From here each creation is seeded from its own captured value. Only
   * meaningful after {@link SignalContinuityAttempt.rollback}; idempotent.
   */
  readonly lastGoodRestored: () => void;
  /**
   * What the rollback restored and reset, or `undefined` when the reveal did not fail.
   *
   * `transferred` counts restored identities; each reset row names one predecessor identity whose
   * last re-created instance initialized from its authored initializer. Valid after `close()`.
   */
  readonly rollbackReport: () => SignalContinuityReportV1 | undefined;
  /**
   * Detach from the port and drop the capture and the claimed set. Idempotent.
   *
   * After this an `_$origin` call only registers. Nothing here survives the attempt: the
   * rollback capture is discarded with the forward one, so it never seeds a later mount.
   */
  readonly close: () => void;
}

export interface SignalContinuityAttemptInput {
  readonly store: OriginStore;
  /** The SUCCESSOR plan: the image whose bodies this attempt is about to execute. */
  readonly plan: RuntimeSignalPlanV1;
  /**
   * The successor's runtime renames. Together with the signal plan's own `moves` they translate
   * each captured source's chain forward; see `translateSourceChain`.
   */
  readonly applicationPlan?: MigrationRowsForTranslation | undefined;
  /**
   * Slots whose bodies this install re-runs or removes; only their stores need deep capture:
   * preserved ones for the successor, and the predecessor's own for a rollback, which re-creates
   * a removed declaration's instances as well.
   */
  readonly rerunSlots?: ReadonlySet<SlotId> | undefined;
  /**
   * The INSTALLED plan: the image a failed reveal restores. Its origin rows are the only policy a
   * rollback seeds under. Absent, nothing is restored and every re-created origin is reported.
   */
  readonly predecessorPlan?: RuntimeSignalPlanV1 | undefined;
}

// A 5k-property walk admits roughly 1,000 ordinary todo rows and bounds the deep snapshot.
const STORE_CAPTURE_MAX_KEYS = 5_000;
const CAPTURE_BUDGET_EXCEEDED = Symbol("store-capture-budget-exceeded");
// A function value is a closure over the predecessor instance: a getter, a cleanup or a callback.
// Copying it would hand the successor live references into the retired instance, so the target
// initializes from its own authored initializer, as a fresh load does (published callbacks
// have no predecessor transfer authority).
const FUNCTION_VALUE = Symbol("signal-function-value");

function withinStoreCaptureBound(value: unknown): boolean {
  const seen = new WeakSet<object>();
  const pending: object[] = [value as object];
  let remaining = STORE_CAPTURE_MAX_KEYS;
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    if (Array.isArray(current) && current.length > remaining) return false;
    const keys = Reflect.ownKeys(current);
    remaining -= keys.length;
    if (remaining < 0) return false;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (descriptor === undefined || !("value" in descriptor)) return false;
      // Read through the proxy so a child whose backing was privatized after the parent was
      // created is counted at its current size, the same view `snapshot` will traverse.
      const child = Reflect.get(current, key);
      if (child !== null && typeof child === "object") pending.push(child);
    }
  }
  return true;
}

const TYPED_ARRAY_PROTOTYPE = Object.getPrototypeOf(Uint8Array.prototype) as object;

/**
 * Whether `structuredClone` copies a store snapshot faithfully.
 *
 * A store wraps a class instance in a proxy that reports `Object.prototype`, and `snapshot`
 * returns the instance itself. `structuredClone` then copies its own fields into a PLAIN object
 * without throwing: methods, getters and `instanceof` are gone, and seeding that would silently
 * hand the body a different kind of value. So the snapshot is checked before it is cloned.
 *
 * Built-ins the store serves raw and `structuredClone` reproduces exactly — `Date`, `RegExp`,
 * `ArrayBuffer`, typed arrays and `DataView` — are leaves. `Map` and `Set` are accepted too, and
 * their entries are walked so a class instance inside one is still refused; their entries count
 * against the same bound as object keys, since the proxy walk cannot see them. Subclasses of any
 * of these are refused: the clone would lose the subclass.
 */
function isCloneableSnapshot(value: object): boolean {
  const seen = new WeakSet<object>();
  const pending: object[] = [value];
  let remaining = STORE_CAPTURE_MAX_KEYS;
  const visit = (child: unknown): void => {
    if (child !== null && typeof child === "object") pending.push(child);
  };
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    const proto = Object.getPrototypeOf(current) as object | null;
    if (
      proto === Date.prototype ||
      proto === RegExp.prototype ||
      proto === ArrayBuffer.prototype ||
      proto === DataView.prototype ||
      (proto !== null && Object.getPrototypeOf(proto) === TYPED_ARRAY_PROTOTYPE)
    )
      continue;
    if (proto === Map.prototype || proto === Set.prototype) {
      const collection = current as Map<unknown, unknown> | Set<unknown>;
      // Own properties on a collection are not cloned at all.
      if (Reflect.ownKeys(current).length > 0) return false;
      remaining -= collection.size;
      if (remaining < 0) return false;
      if (collection instanceof Map) {
        for (const [key, entry] of collection) {
          visit(key);
          visit(entry);
        }
      } else {
        for (const entry of collection) visit(entry);
      }
      continue;
    }
    if (proto !== Object.prototype && proto !== Array.prototype && proto !== null) return false;
    for (const key of Reflect.ownKeys(current))
      visit((current as Record<PropertyKey, unknown>)[key]);
  }
  return true;
}

function captureStore(proxy: unknown): unknown {
  try {
    if (proxy === null || typeof proxy !== "object" || !withinStoreCaptureBound(proxy))
      return CAPTURE_BUDGET_EXCEEDED;
    const plain = snapshot(proxy) as object;
    // Not copied as what it is: the same reset as a function value `structuredClone` refuses.
    if (!isCloneableSnapshot(plain)) return CAPTURE_BUDGET_EXCEEDED;
    return structuredClone(plain);
  } catch {
    return CAPTURE_BUDGET_EXCEEDED;
  }
}

/**
 * One attempt is open per store at a time. A second open would silently share one port with two
 * capture sets and two claimed sets, and the decisions of both would be wrong. That is an internal
 * sequencing bug in the caller, not an authored or certified-input condition, so it is a plain
 * `Error` and not a coded diagnostic.
 */
const openPorts = new WeakSet<SignalOriginPort>();

type ResetDecision = {
  /** `null` when nothing in the plan gives this reset an authored address; see {@link declarationOf}. */
  readonly declaration: AuthoredSiteAddress | null;
  readonly reason: string;
};

export function beginSignalContinuityAttempt(
  input: SignalContinuityAttemptInput,
): SignalContinuityAttempt {
  const port = input.store._$origin;
  if (openPorts.has(port)) {
    throw new Error("beginSignalContinuityAttempt: an attempt is already open on this store");
  }

  // ---- 1. Capture, synchronously, at entry ---------------------------------
  //
  // UNTRACKED: a tracked read of a predecessor accessor subscribes whatever
  // computation is reading, and the one thing that must never happen is the successor's body
  // becoming a subscriber of the predecessor's signal.
  //
  // AT ENTRY: the measured order inside the reveal is register(predecessor)
  // -> decide and seed -> register(successor) -> cleanup(predecessor). Reading the live index at
  // decision time would work here by accident; reading a snapshot taken before any body ran works
  // whichever way the disposal falls.
  //
  // PLAIN VALUES ONLY: no node, owner, accessor or pair is retained. Several live origins may share
  // one key (a twice-read `props.children` produces two live signals under one
  // chain), and all of them are kept: the matcher counts them and refuses a key with two.
  //
  // ONE READ, TWO INDEXES. `values` is keyed by the translated successor chain, for the forward
  // matcher. `restorable` is keyed by the predecessor's own live identity, for a rollback, and holds
  // only origins the predecessor plan lists as transferable: policy known, never inferred from a
  // name. Stores enter it only from re-run slots, the same scope the forward capture uses.
  const sources: CapturedSignalSource[] = [];
  const values = new Map<string, unknown[]>();
  const restorable = new Map<string, unknown[]>();
  const predecessorRows = new Map(
    (input.predecessorPlan?.origins ?? []).map(
      (row) => [`${row.declarationSlot}\u0000${row.originId}`, row] as const,
    ),
  );
  const policyOf = (origin: LiveSignalOrigin): SignalOriginV1 | undefined =>
    predecessorRows.get(`${origin.declarationSlot}\u0000${origin.originId}`);
  const rerun = (slot: SlotId): boolean =>
    input.rerunSlots === undefined || input.rerunSlots.has(slot);
  const preservedStores = new Set(
    input.plan.origins.flatMap((row) =>
      row.predecessor.kind === "preserved" && rerun(row.declarationSlot)
        ? [`${row.predecessor.declarationSlot}\u0000${row.predecessor.originId}`]
        : [],
    ),
  );
  for (const live of liveSignalOrigins(input.store).values()) {
    for (const origin of live) {
      const forward =
        origin.kind === "signal" ||
        preservedStores.has(`${origin.declarationSlot}\u0000${origin.originId}`);
      const restore =
        policyOf(origin)?.transferable === true &&
        (origin.kind === "signal" || rerun(origin.declarationSlot));
      // A retired placement (a signal-plan move `to: null`) has no successor chain text at all, so
      // its value is never captured forward: no target can join it and the target resets with its
      // own no-source reason. Its predecessor identity is still what a rollback re-creates.
      const source = forward
        ? capturedSourceOf(origin, input.applicationPlan, input.plan.moves)
        : null;
      if (source === null && !restore) continue;
      const value = untrack(() => {
        if (origin.kind === "store") return captureStore(origin.read());
        const read = origin.read();
        return typeof read === "function" ? FUNCTION_VALUE : read;
      });
      if (restore) pushValue(restorable, identityKey(origin), value);
      if (source === null) continue;
      sources.push(source);
      pushValue(values, capturedSourceKey(source), value);
    }
  }

  const claimed = new Set<string>();
  const resets: ResetDecision[] = [];
  let transferred = 0;
  let contradictions = 0;
  let closed = false;

  // ---- 2. Decide and seed inside the port ---------------------------------
  const decide = (origin: LiveSignalOrigin): void => {
    const decision = decideSignalContinuity({
      plan: input.plan,
      target: origin,
      sources,
      claimed,
    });
    if (decision.kind === "reset") {
      resets.push({
        declaration: declarationOf(input.plan, origin),
        reason: decision.reason,
      });
      return;
    }
    if (decision.kind === "contradiction") {
      // The supplier's single-shot fact was false. The first claimant keeps its seeded value,
      // this twin initializes normally from its own authored initializer, and the update lands.
      // Seeding it too would hand two live signals one value; resetting the first is impossible,
      // it has already been decided and may already have been read.
      contradictions += 1;
      return;
    }
    const captured = values.get(decision.sourceKey);
    if (captured === undefined || captured.length !== 1) {
      // The matcher only returns `transfer` after counting exactly one captured source under this
      // key, and both counts come from the same capture loop. A disagreement is a bug in this file.
      throw new Error(
        "signal continuity: transfer decided for a key with no single captured value",
      );
    }
    if (captured[0] === CAPTURE_BUDGET_EXCEEDED || captured[0] === FUNCTION_VALUE) {
      resets.push({
        declaration: declarationOf(input.plan, origin),
        reason: captured[0] === FUNCTION_VALUE ? "function-value" : "capture-budget-exceeded",
      });
      return;
    }
    // WHY A REFUSED SEED THROWS. A new signal or store is seeded before its pair leaves the
    // emitted `_$origin` expression. An `observed` result means the endpoint has already been
    // observed, written, or is not the plain state the plan selected. That is not a state-preservation
    // condition, which may never fail an update; it is a contradiction in Karst's own binding
    // proof, which is the `endpoint-binding` kind, and the frozen row's disposition for a
    // contradiction found during the reveal is halt (only `single-shot-contradicted` is exempted
    // as non-blocking).
    //
    // Throwing from here is exactly the landed transaction's successor-failure path: the body
    // wrapper in `patch-transaction.ts` catches it, runs last-good, and `commit()` re-raises this
    // coded error after restoring. No new machinery, and the originating diagnostic survives.
    // Nothing is counted as transferred and nothing is claimed.
    //
    // A store's `shape` result is a state-preservation condition instead: the new backing does not
    // fit the captured value (an object against an array, or a class instance), so the store keeps
    // its authored initializer and the reset is reported.
    const seeded =
      origin.kind === "store"
        ? seedUnobservedStore(origin.read(), captured[0])
        : seedUnobservedSignal(origin.read, captured[0])
          ? "seeded"
          : "observed";
    if (seeded === "shape") {
      resets.push({ declaration: declarationOf(input.plan, origin), reason: "state-incompatible" });
      return;
    }
    if (seeded !== "seeded") {
      throw signalInstallationContradiction(
        "endpoint-binding",
        `state origin ${origin.originId} of ${origin.declarationSlot} is not unobserved plain ` +
          "state at its creation port",
      );
    }
    claimed.add(decision.sourceKey);
    transferred += 1;
  };

  // ---- 3. Seed the re-run predecessor after a failed reveal ----------------
  //
  // One outcome per predecessor identity, the LAST one: the transaction may re-run one last-good
  // body more than once, and only the instance that stays live says whether the cell came back.
  // `null` means restored.
  //
  // Creations before the restore are kept apart. They include successor bodies, whose tokens may
  // exist only in the successor (`o2` of a body that gained a signal) and would otherwise report a
  // reset no predecessor cell suffered. Every re-written slot is re-run after the restore, so its
  // rows are discarded then and the restored rows are the report. They are the report only when
  // the restore never comes (a torn identity rollback), and then every one of them is a reset.
  const restored = new Map<string, ResetDecision | null>();
  const unrestored = new Map<string, ResetDecision>();
  let rollbackPhase: "none" | "unrestored" | "restored" = "none";

  const restoreOne = (origin: LiveSignalOrigin, key: string): string | null => {
    const plan = input.predecessorPlan;
    const row = policyOf(origin);
    if (plan === undefined || row === undefined) return "untagged-creation";
    if (!row.transferable) return "kind-incompatible";
    // The same single-shot rule as forward, against the plan this body was compiled with.
    if (!origin.chain.every((link) => isLinkSingleShot(plan.links, link)))
      return "ambiguous-origin";
    const captured = restorable.get(key);
    if (captured === undefined) return "unmatched-source";
    if (captured.length !== 1) return "non-bijective-origin";
    const value = captured[0];
    if (value === FUNCTION_VALUE) return "function-value";
    if (value === CAPTURE_BUDGET_EXCEEDED) return "capture-budget-exceeded";
    // Unlike forward, a refused seed never throws: the reveal has already failed and nothing may
    // interrupt the restore. The pair keeps its authored initializer and the reset is reported.
    // The store snapshot may already back a successor store, or an earlier re-run of this body.
    // A store's raw is its identity, and a store wraps each nested object once for all stores, so
    // each seed takes its own copy.
    const seeded =
      origin.kind === "store"
        ? seedUnobservedStore(origin.read(), structuredClone(value)) === "seeded"
        : seedUnobservedSignal(origin.read, value);
    return seeded ? null : "state-incompatible";
  };

  const restore = (origin: LiveSignalOrigin): void => {
    const key = identityKey(origin);
    const declaration = declarationOf(input.predecessorPlan, origin);
    // Before the registry is restored a successor body can still run, and its tokens would join a
    // different authored signal's value, so nothing is seeded.
    if (rollbackPhase !== "restored") {
      unrestored.set(key, { declaration, reason: "ambiguous-origin" });
      return;
    }
    const reason = restoreOne(origin, key);
    restored.set(key, reason === null ? null : { declaration, reason });
  };

  const closeLists = beginNativeListAttempt(port, input.plan, input.applicationPlan);
  setSignalOriginAttempt(input.store, decide);
  openPorts.add(port);

  return Object.freeze({
    report: (): SignalContinuityReportV1 => reportOf(transferred, resets, contradictions),
    rollback: (): void => {
      if (closed || rollbackPhase !== "none") return;
      rollbackPhase = "unrestored";
      setSignalOriginAttempt(input.store, restore);
      sources.length = 0;
      values.clear();
      claimed.clear();
      closeLists();
    },
    lastGoodRestored: (): void => {
      if (closed || rollbackPhase !== "unrestored") return;
      rollbackPhase = "restored";
      unrestored.clear();
    },
    rollbackReport: (): SignalContinuityReportV1 | undefined => {
      if (rollbackPhase === "none") return undefined;
      if (rollbackPhase === "unrestored") return reportOf(0, [...unrestored.values()], 0);
      const rows = [...restored.values()];
      const resetRows = rows.filter((row): row is ResetDecision => row !== null);
      return reportOf(rows.length - resetRows.length, resetRows, 0);
    },
    close: (): void => {
      if (closed) return;
      closed = true;
      setSignalOriginAttempt(input.store, null);
      openPorts.delete(port);
      sources.length = 0;
      values.clear();
      restorable.clear();
      claimed.clear();
      closeLists();
    },
  });
}

function reportOf(
  transferred: number,
  resets: readonly ResetDecision[],
  contradictions: number,
): SignalContinuityReportV1 {
  const rows = canonicalResets(resets);
  return Object.freeze({
    transferred,
    resets: rows,
    totalResets: resets.length,
    // `truncated` means "this list is not every reset", which covers both the 64-row cap and a
    // reset with no authored address to name (see `declarationOf`). It never claims a complete
    // list when one is not.
    truncated: rows.length < resets.length,
    contradictions,
  });
}

function pushValue(index: Map<string, unknown[]>, key: string, value: unknown): void {
  const bucket = index.get(key);
  if (bucket === undefined) index.set(key, [value]);
  else bucket.push(value);
}

/**
 * A live origin's own identity: its root, declaration slot, token and UNTRANSLATED chain text —
 * the live index's key plus the root. The predecessor registered under it at entry, and the same
 * predecessor body re-run in the same place registers under it again.
 */
function identityKey(origin: LiveSignalOrigin): string {
  return capturedSourceKey({
    declarationSlot: origin.declarationSlot,
    originId: origin.originId,
    chain: origin.chain.map((link) => link.text),
    ...(origin.rootKey ? { rootKey: origin.rootKey } : {}),
  });
}

/**
 * The authored address a reset is reported against.
 *
 * Every reset but one comes from an origin the plan lists, and that row carries its `declaration`.
 * The exception is `untagged-creation`: the creation is absent from `origins` precisely because the
 * compiler could not tag it, so there is no row to read. The frozen row text says that reason is
 * "listed from the key plan", and `plan.untagged` is that list — but its rows are keyed by
 * declaration slot only, so it names the right site only when the slot has exactly one addressed
 * untagged creation. With two, nothing distinguishes them; with none, there is no address at all.
 * Both cases return `null`: the reset still counts in `totalResets` and sets `truncated`, and the
 * report never guesses which `createSignal` it was. With no plan at all there is no address either.
 */
function declarationOf(
  plan: RuntimeSignalPlanV1 | undefined,
  origin: LiveSignalOrigin,
): AuthoredSiteAddress | null {
  if (plan === undefined) return null;
  const row = plan.origins.find(
    (candidate) =>
      candidate.declarationSlot === origin.declarationSlot &&
      candidate.originId === origin.originId,
  );
  if (row !== undefined) return row.declaration;
  const untagged = plan.untagged.filter(
    (candidate) => candidate.declarationSlot === origin.declarationSlot && candidate.site !== null,
  );
  return untagged.length === 1 ? untagged[0]!.site : null;
}

/**
 * The report's canonical reset order: authored address, then reason.
 *
 * It is ADDRESS order, not decision order, because decision order is execution order — which row of
 * a `<For>` ran first, which branch a `<Show>` picked — and two runs of the same edit would then
 * print two different reports. `compareAuthoredSiteAddresses` is the roster's own comparator, so
 * this agrees with every other canonical listing of authored sites. Rows that are equal on both
 * keys are indistinguishable, so no positional tie-break is needed or wanted (positions
 * cannot select or break a tie).
 */
function canonicalResets(
  decisions: readonly ResetDecision[],
): readonly { readonly declaration: AuthoredSiteAddress; readonly reason: string }[] {
  const addressed = decisions.filter(
    (row): row is ResetDecision & { readonly declaration: AuthoredSiteAddress } =>
      row.declaration !== null,
  );
  addressed.sort((left, right) => {
    const byAddress = compareAuthoredSiteAddresses(left.declaration, right.declaration);
    if (byAddress !== 0) return byAddress;
    return left.reason < right.reason ? -1 : left.reason > right.reason ? 1 : 0;
  });
  return Object.freeze(
    addressed
      .slice(0, SIGNAL_CONTINUITY_MAX_RESETS)
      .map((row) => Object.freeze({ declaration: row.declaration, reason: row.reason })),
  );
}
