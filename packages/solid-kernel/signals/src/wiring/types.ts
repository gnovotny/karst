// packages/solid-kernel/signals/src/wiring/types.ts — Karst-authored. Hook surface types.
// (v2 spike). Type-only: nothing here reaches a bundle. The core reads
// the `wiring/slot.ts` binding (null until a session claims it) and calls these; `installJournal`
// claims that slot for one client execution session. The same late-binding the fork uses for
// every optional feature (`GlobalQueue._update`, `_syncCompanions`, …) keeps the journal body
// out of the core floor; a bundle that never claims it pays only the guards.

import type { ReactiveIdentity } from "../core/instrument.js";
import type { CanonicalValueInspection } from "./canonical.js";

export interface WiringNode {
  _nodeId?: number;
  _x?: {
    _error?: unknown;
    _inFlight?: unknown;
  } | null;
  _statusFlags?: number;
  _flags?: number;
  _pendingValue?: unknown;
  _deps?: { _dep: WiringNode; _nextDep: unknown } | null;
  _firstChild?: WiringNode | null;
  _pendingFirstChild?: WiringNode | null;
  _nextSibling?: WiringNode | null;
  _parent?: WiringNode | null;
}

export interface WiringHeap {
  _heap: ({ _nodeId?: number; _nextHeap: unknown } | undefined)[];
  _max: number;
}

export interface Wiring {
  /** Certification mode switch, read at every `link()` when a journal is installed. */
  _certOn: boolean;
  /** `recompute` entry; returns the mark `recomputeExit` needs. Never allocates. */
  _recomputeEnter(el: WiringNode): number;
  /** `recompute` exit (finally). Records the pass; walks `_deps` only if an edge changed. */
  _recomputeExit(el: WiringNode, mark: number): void;
  /** `link()` created a new Link, or `unlinkSubs()` removed one — the only edge mutations. */
  _edge(): void;
  /** Certification mode: every `link()` call (a read). Off by default; costs per read when on. */
  _read(dep: WiringNode, sub: WiringNode): void;
  /** `commitPendingNode` with a `_pendingValue`. */
  _commit(n: WiringNode): void;
  /**
   * Plain `signal()` creation with the creating owner. A plain signal keeps no owner link, so its
   * reactive scope (host or authored) is fixed here.
   */
  _signal(s: object, owner: object | null): void;
  /** `disposeChildren(node, self)` entry/exit; `self` true = this node is disposed now (once). */
  _disposeEnter(node: WiringNode, self: boolean): void;
  _disposeExit(): void;
  /** Executor terminal retirement for a bound signal that Solid does not owner-dispose. */
  _executorRetire(identity: ReactiveIdentity): void;
  /** One inner `GlobalQueue.flush()` pass. */
  _round(): void;
  /** Public `flush()` loop: true when the next round would exceed the settling cap. */
  _overCap(): boolean;
  /** Cap breach: walks the dirty heap for the still-dirty set and emits KST_SETTLING_ROUND_LIMIT_EXCEEDED; the journal also
   *  records the exit state and closes the transaction `breached`. */
  _breach(dirty: WiringHeap, scheduled: boolean): void;
  /** Public `flush()` entry/exit; at exit the journal records whether the dirty heap is empty. */
  _drainOpen(): void;
  _drainClose(dirty: WiringHeap, scheduled: boolean): void;
  /** A Solid transaction (not a lane): 0 opened, 1 a flush parked into it, 2 landed. */
  _transition(kind: 0 | 1 | 2, t: object): void;
  /** `handleAsync` resumption for el: opens the causally-linked successor transaction. */
  _asyncResume(el: WiringNode): void;
  /** Record the final dep list after an async or committed deferred trim. */
  _asyncTrimmed(el: WiringNode): void;
}

/** Opaque handle for one nested-safe explicit stimulus scope. Identity is the authority. */
export interface StimulusToken {
  readonly site: string;
  readonly transaction: number;
}

export interface JournalLimits {
  readonly closedTransactions: number;
  readonly retainedBytes: number;
  readonly activeTransactionBytes: number;
  /** Omitted host input is normalized once to the default of 100. */
  readonly settlingRounds?: number;
}

export interface JournalOverflowDiagnostic {
  readonly code: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED";
  readonly fault: "user";
  readonly repairId: "reduce-reactive-transaction";
  readonly params: {
    readonly transaction: string;
    readonly recordedBytes: string;
    readonly limit: string;
    readonly operation: "stimulus" | "dispose" | "recompute" | "read" | "commit" | "transition" | "async-trim";
    readonly reason: "active-byte-limit" | "scratch-byte-limit" | "operation-too-large" |
      "unrepresentable-size" | "value-hash-budget";
    readonly cause: "explicit" | "unattributed" | "async-resume" | "async-resume-unavailable";
    readonly site?: string;
    readonly siteTruncated?: true;
    readonly identity?: string;
    readonly identityTruncated?: true;
    readonly valueKind?: "null" | "array" | "object" | "string" | "number" | "boolean" |
      "bigint" | "symbol" | "function" | "undefined";
    readonly availableBytes: string;
    readonly attemptedBytes?: string;
    readonly scratchBytesUsed?: string;
    readonly hashBudgetBytes?: string;
  };
}

export interface JournalSettlingCapDiagnostic {
  readonly code: "KST_SETTLING_ROUND_LIMIT_EXCEEDED";
  readonly fault: "user";
  readonly repairId: "break-write-cycle";
  readonly params: {
    readonly transaction: string;
    readonly rounds: number;
    readonly limit: number;
    readonly sites: readonly string[];
    readonly sitesComplete: boolean;
  };
}

export type JournalDiagnostic = JournalOverflowDiagnostic | JournalSettlingCapDiagnostic;

/** Private host configuration. Installation snapshots it once; no limit is mutable afterwards. */
export interface JournalConfig {
  readonly limits: JournalLimits;
  /** Record stable identities for Solid-created internal nodes. Defaults to true. */
  readonly recordFrameworkIdentities?: boolean;
  readonly emit: (diagnostic: JournalDiagnostic) => void;
  /**
   * Host-owned admission for proportional JS inspection results. JavaScript cannot preflight
   * `Reflect.ownKeys` or `String(bigint)` itself, so host inspection scratch is outside journal
   * R/A. Returned vectors/strings cross into journal ownership only after this interface's scalar
   * maximum admits them. A host that also claims a process-memory bound needs stronger metadata.
   */
  readonly canonicalInspection: CanonicalValueInspection;
}

/**
 * Owner of the one client-session journal claim. `dispose` clears only this claim.
 * `withStimulus` is the mount/patch wrapper; `beginStimulus`/`endStimulus` are the
 * split enter/finally-exit pair for delegated dispatch.
 */
export interface JournalSession {
  dispose(): void;
  withStimulus<T>(site: string, fn: () => T): T;
  beginStimulus(site: string): StimulusToken;
  beginSuccessor(parent: StimulusToken): StimulusToken;
  endStimulus(token: StimulusToken): void;
}
