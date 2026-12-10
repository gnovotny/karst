/**
 * Closed owner/occurrence invocation state machine.
 * idle → pending → succeeded | failed; reset() clears only terminal presentation.
 * Single-flight: a second run on a nonterminal occurrence is ignored without
 * minting another identity. Disposal is end-of-life. Stored envelopes are
 * copied and frozen. Inputs are already host-validated transport values —
 * copy+freeze is not the validation authority. InvocationId is host-minted
 * fresh per run; reuse is ignored fail-closed.
 */

import type { InvocationId } from "./identity";
import type { SanitizedFault } from "./failure";
import { validateAndSanitizePublishedFault } from "./failure";
import { isInvocationId } from "./identity";
import { StructuralCopyError, structuralCopyAndFreeze } from "./transport-value";

export type InvocationStatus = "idle" | "pending" | "succeeded" | "failed";

export type InvocationState =
  | { readonly status: "idle" }
  | {
      readonly status: "pending";
      readonly input: unknown;
      readonly invocationId: InvocationId;
    }
  | {
      readonly status: "succeeded";
      readonly input: unknown;
      readonly result: unknown;
      readonly invocationId: InvocationId;
    }
  | {
      readonly status: "failed";
      readonly input: unknown;
      readonly fault: SanitizedFault;
      readonly invocationId: InvocationId;
    };

export type InvocationStateListener = (state: InvocationState) => void;

export type SettleRefusal = {
  readonly refused: true;
  readonly reason:
    | "not-pending"
    | "identity-mismatch"
    | "disposed-no-late-settlement"
    | "already-terminal"
    | "cycle"
    | "exotic"
    | "invalid-fault";
};

function mapStructuralCopyRefusal(err: unknown): SettleRefusal | undefined {
  if (!(err instanceof StructuralCopyError)) return undefined;
  if (err.code === "structural-copy-cycle") {
    return { refused: true, reason: "cycle" };
  }
  return { refused: true, reason: "exotic" };
}

function freezeEnvelope<T extends InvocationState>(state: T): T {
  return Object.freeze(state);
}

/**
 * One exact owner/occurrence handle projection. Multi-owner wiring is out of scope here;
 * single-flight is enforced at this state/occurrence level.
 */
export class InvocationOccurrence {
  #state: InvocationState = freezeEnvelope({ status: "idle" });
  #listeners = new Set<InvocationStateListener>();
  #transitionQueue: InvocationState[] = [];
  #publishing = false;
  #disposed = false;
  /** After acceptance, disposal detaches the observer but durable work continues. */
  #observing = true;
  /** Prevents reentrant claim/mint while input validation or minting runs. */
  #claiming = false;
  /**
   * Host-mints-fresh: every InvocationId ever accepted (or seen terminal) on
   * this occurrence. Reuse is a host-contract violation.
   */
  #seenIds = new Set<string>();

  /**
   * Presented state. The returned envelope is frozen; mutating it cannot
   * corrupt the machine (single-flight / terminal presentation).
   */
  get state(): InvocationState {
    return this.#state;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /** True while this handle should receive settlement projection. */
  get observing(): boolean {
    return this.#observing && !this.#disposed;
  }

  /**
   * Host-only transition observation. Registration does not replay the current
   * state; callers that need an initial value read {@link state} directly.
   */
  onStateChange(listener: InvocationStateListener): () => void {
    if (this.#disposed) return () => undefined;
    this.#listeners.add(listener);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      this.#listeners.delete(listener);
    };
  }

  /**
   * Guard state includes a transition already requested by a reentrant
   * listener but not yet assigned for publication. Presented {@link state}
   * remains the envelope currently being published.
   */
  #logicalState(): InvocationState {
    return this.#transitionQueue[this.#transitionQueue.length - 1] ?? this.#state;
  }

  #transition(next: InvocationState): void {
    this.#transitionQueue.push(next);
    if (this.#publishing) return;
    this.#publishing = true;
    try {
      for (
        let pending = this.#transitionQueue.shift();
        pending !== undefined;
        pending = this.#transitionQueue.shift()
      ) {
        this.#state = pending;
        for (const listener of [...this.#listeners]) {
          try {
            listener(pending);
          } catch {
            // State is already committed. A host observer cannot corrupt the
            // occurrence or prevent sibling observers from seeing it.
          }
        }
      }
    } finally {
      this.#publishing = false;
    }
  }

  /**
   * Command semantics: always returns void. Ineligible/invalid runs leave state
   * unchanged; the runtime owns diagnostic projection outside this occurrence.
   * Argument validation is the caller's duty before durable acceptance.
   * A disposed occurrence ignores every run (end-of-life for this handle).
   *
   * Identity minting is lazy: `mintInvocationId` is called only after the
   * occurrence has claimed an eligible slot and structurally copied input.
   * A pending/disposed/invalid run therefore cannot mint another identity.
   */
  run(input: unknown, mintInvocationId: () => InvocationId): void {
    if (this.#disposed || this.#logicalState().status === "pending" || this.#claiming) {
      return;
    }
    let pending: InvocationState | undefined;
    this.#claiming = true;
    try {
      // Copy/freeze before minting or mutating state. Cyclic/exotic input leaves
      // the machine unchanged and consumes no host identity.
      const frozenInput = structuralCopyAndFreeze(input);
      const invocationId = mintInvocationId();
      if (!isInvocationId(invocationId)) return;
      const idKey = String(invocationId);
      if (this.#seenIds.has(idKey)) return;
      // A trusted mint callback is synchronous, but re-check in case it caused
      // disposal or another state transition through reentrant host code.
      if (this.#disposed) return;
      this.#seenIds.add(idKey);
      pending = freezeEnvelope({
        status: "pending",
        input: frozenInput,
        invocationId,
      });
    } catch {
      // Command boundary: structural/mint/provider details never throw into
      // the semantic event handler.
      return;
    } finally {
      this.#claiming = false;
    }
    if (pending === undefined || this.#disposed) return;
    this.#observing = true;
    this.#transition(pending);
  }

  settleSucceeded(invocationId: InvocationId, result: unknown): void | SettleRefusal {
    if (!this.#observing || this.#disposed) {
      // Detached observer: no late settlement on the handle.
      return { refused: true, reason: "disposed-no-late-settlement" };
    }
    let pending = this.#logicalState();
    if (pending.status !== "pending") {
      return {
        refused: true,
        reason: pending.status === "idle" ? "not-pending" : "already-terminal",
      };
    }
    if (pending.invocationId !== invocationId) {
      return { refused: true, reason: "identity-mismatch" };
    }
    // Copy/freeze before committing terminal so a cyclic/exotic result cannot
    // leave half-applied succeeded state.
    let frozenResult: unknown;
    try {
      frozenResult = structuralCopyAndFreeze(result);
    } catch (err) {
      const refusal = mapStructuralCopyRefusal(err);
      if (refusal) return refusal as SettleRefusal;
      // A hostile time-of-check/time-of-use Proxy can pass the walker and
      // throw during the subsequent copy. Raw provider payloads never cross
      // the occurrence boundary.
      return { refused: true, reason: "exotic" };
    }
    pending = this.#logicalState();
    if (pending.status !== "pending") {
      return {
        refused: true,
        reason: pending.status === "idle" ? "not-pending" : "already-terminal",
      };
    }
    if (pending.invocationId !== invocationId) {
      return { refused: true, reason: "identity-mismatch" };
    }
    this.#transition(
      freezeEnvelope({
        status: "succeeded",
        input: pending.input,
        result: frozenResult,
        invocationId,
      }),
    );
    return undefined;
  }

  settleFailed(invocationId: InvocationId, fault: unknown): void | SettleRefusal {
    if (!this.#observing || this.#disposed) {
      return { refused: true, reason: "disposed-no-late-settlement" };
    }
    let pending = this.#logicalState();
    if (pending.status !== "pending") {
      return {
        refused: true,
        reason: pending.status === "idle" ? "not-pending" : "already-terminal",
      };
    }
    if (pending.invocationId !== invocationId) {
      return { refused: true, reason: "identity-mismatch" };
    }
    let frozenFault: SanitizedFault;
    try {
      const checked = validateAndSanitizePublishedFault(fault, {
        invocationId: String(invocationId),
      });
      if (!checked.ok) {
        return { refused: true, reason: "invalid-fault" };
      }
      frozenFault = checked.fault;
    } catch {
      return { refused: true, reason: "invalid-fault" };
    }
    pending = this.#logicalState();
    if (pending.status !== "pending") {
      return {
        refused: true,
        reason: pending.status === "idle" ? "not-pending" : "already-terminal",
      };
    }
    if (pending.invocationId !== invocationId) {
      return { refused: true, reason: "identity-mismatch" };
    }
    this.#transition(
      freezeEnvelope({
        status: "failed",
        input: pending.input,
        fault: frozenFault,
        invocationId,
      }),
    );
    return undefined;
  }

  /**
   * Clears only the presented terminal input/result/fault. Does not cancel,
   * retry, erase durable work, or gate the next explicit run.
   */
  reset(): void {
    if (this.#disposed) return;
    const state = this.#logicalState();
    if (state.status === "succeeded" || state.status === "failed") {
      this.#transition(freezeEnvelope({ status: "idle" }));
    }
  }

  /**
   * Exact-owner disposal. Disposal is end-of-life for this handle: further
   * `run`s are ignored. A recreated owner owns a fresh idle occurrence.
   * After acceptance (pending), durable execution may still continue; no late
   * settlement is projected onto this handle.
   */
  dispose(): void {
    this.#disposed = true;
    this.#observing = false;
    this.#transitionQueue.length = 0;
    this.#listeners.clear();
  }

  /** Detach observer without full dispose flag (post-accept recovery tests). */
  detachObserver(): void {
    this.#observing = false;
  }
}
