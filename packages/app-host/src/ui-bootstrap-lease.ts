/**
 * Host half of one issued bootstrap lifetime (docs/specs/client-delivery.md#server-rendering).
 *
 * A lease owns, for one attempt: an exact-image serving pin, the anonymous session captured once
 * when the lease is created, a hold on the attempt's query scope, the pending query bindings the
 * render retained, and the render abort. It has no timers: the gateway owns the render and retention deadlines and
 * settles the lease; the host releases it only for host-side causes (pin-width shedding, host close,
 * request cancellation, or the idle bound that covers a lost settle).
 *
 * Why the session is captured: every activation advances the anonymous session, and query scope
 * narrowing includes it. A binding minted for A and attached after B activated would fail
 * `scope-narrowing-mismatch` unless every exchange of the attempt reuses the captured session.
 */

import { hashCanonicalId } from "@karst/crypto";
import type { ReleaseImageId } from "@karst/atlas";
import type { QueryScopeId, QueryVersionId } from "@karst/server-operation/query";

import type { ArtifactPins } from "./artifact.js";
import type { CtxMe } from "./me-stage.js";
import {
  authorizeQueryScopeAttachment,
  holdQueryScope,
  mintQueryScope,
  retireQueryScope,
  type QueryScopeHold,
  type QueryScopeRetirementRuntime,
} from "./query-scope.js";
import type { PinnedVersion } from "./serving-state.js";
import type { AnonymousSessionIncarnation } from "./server-operation-transport.js";
import type {
  UiBootstrapAttemptIdV1,
  UiBootstrapDiagnosticV1,
  UiBootstrapHostReleaseCause,
} from "./ui-bootstrap-protocol.js";

export interface UiBootstrapLeasePorts {
  /** Exact-image pin for one request of the attempt (`ServingState.pinImage`). */
  pinImage(releaseImageId: ReleaseImageId): PinnedVersion;
  /** `QueryRefreshRecovery.retainPending` of the image's snapshot producer. */
  retainPending(releaseImageId: ReleaseImageId, handle: string): () => void;
}

export type UiBootstrapLeaseState = "reserved" | "open" | "released";
export type UiBootstrapLeaseRelease = "transferred" | "released" | UiBootstrapHostReleaseCause;

/**
 * The scope hold spans every query version of the image, so the attachment authorization's
 * version half is a fixed lease token rather than one query's version.
 */
const LEASE_SCOPE_VERSION = "ui-bootstrap-lease" as QueryVersionId;

/**
 * The query-scope source of a pinned image. `none`: the image declares no server operations, so it
 * has no managed reads and needs no scope. `operations`: it does; `pins` is absent when their
 * program/activation coordinates are missing or disagree, and the scope mint then refuses coded.
 */
export type UiBootstrapScopeSource =
  | { readonly kind: "none" }
  | { readonly kind: "operations"; readonly pins: ArtifactPins | undefined };

/** One opaque epoch per host-minted scope object; derived from random bytes, never from scope material. */
const scopeEpochs = new WeakMap<object, `cse1_b3:${string}`>();

function freshEpoch(): `cse1_b3:${string}` {
  return hashCanonicalId("cse1_b3:", globalThis.crypto.getRandomValues(new Uint8Array(32)));
}

function epochFor(scope: QueryScopeId): `cse1_b3:${string}` {
  let epoch = scopeEpochs.get(scope);
  if (epoch === undefined) {
    epoch = freshEpoch();
    scopeEpochs.set(scope, epoch);
  }
  return epoch;
}

export type UiBootstrapLeaseCreation =
  | { readonly ok: true; readonly lease: UiBootstrapLease }
  | { readonly ok: false; readonly diagnostic: UiBootstrapDiagnosticV1 };

/**
 * What a lease registers on its scope. A lease holds no query state, so retirement has nothing to
 * do. A scope keeps every runtime it was held with until its final retirement, and a session's
 * scope outlives its leases: registering the lease itself kept each released lease, with its
 * pinned image, reachable for as long as the session lasted.
 */
const LEASE_SCOPE_RUNTIME: QueryScopeRetirementRuntime = Object.freeze({ retireScope(): void {} });

export class UiBootstrapLease {
  readonly attemptId: UiBootstrapAttemptIdV1;
  readonly versionId: string;
  readonly releaseImageId: ReleaseImageId;
  /** Creation order; width shedding retires the oldest first. */
  readonly ordinal: number;
  readonly session: AnonymousSessionIncarnation | undefined;
  /** The user captured at open. A request on this lease as anyone else finds nothing. */
  readonly me: CtxMe | null;
  readonly scope: QueryScopeId | null;
  /** Opaque digest; equal for two leases exactly when they share one host-minted scope. */
  readonly clientScopeEpoch: `cse1_b3:${string}`;
  readonly #abort = new AbortController();
  readonly #pinned: PinnedVersion;
  readonly #ports: UiBootstrapLeasePorts;
  readonly #bindings = new Map<string, () => void>();
  #scopeHold: QueryScopeHold | undefined;
  #state: UiBootstrapLeaseState;
  #releasedBy: UiBootstrapLeaseRelease | undefined;

  private constructor(input: {
    readonly attemptId: UiBootstrapAttemptIdV1;
    readonly versionId: string;
    readonly ordinal: number;
    readonly pinned: PinnedVersion;
    readonly session: AnonymousSessionIncarnation | undefined;
    readonly me: CtxMe | null;
    readonly scope: QueryScopeId | null;
    readonly state: "reserved" | "open";
    readonly ports: UiBootstrapLeasePorts;
  }) {
    this.attemptId = input.attemptId;
    this.versionId = input.versionId;
    this.releaseImageId = input.pinned.releaseImageId;
    this.ordinal = input.ordinal;
    this.session = input.session;
    this.me = input.me;
    this.scope = input.scope;
    this.clientScopeEpoch = input.scope === null ? freshEpoch() : epochFor(input.scope);
    this.#pinned = input.pinned;
    this.#ports = input.ports;
    this.#state = input.state;
  }

  /**
   * Take ownership of `pinned` (released on every failure path) and derive the scope through the
   * sole `mintQueryScope` chokepoint with the session captured now.
   */
  static create(input: {
    readonly attemptId: UiBootstrapAttemptIdV1;
    readonly versionId: string;
    readonly ordinal: number;
    readonly pinned: PinnedVersion;
    readonly tenantId: string;
    readonly session: AnonymousSessionIncarnation | undefined;
    readonly me: CtxMe | null;
    readonly scopeSource: UiBootstrapScopeSource;
    readonly state: "reserved" | "open";
    readonly ports: UiBootstrapLeasePorts;
  }): UiBootstrapLeaseCreation {
    if (input.scopeSource.kind === "none") {
      return {
        ok: true,
        lease: new UiBootstrapLease({ ...input, scope: null }),
      };
    }
    const pins = input.scopeSource.pins;
    const request = Object.freeze({
      tenantId: input.tenantId,
      me: input.me,
      requestId: input.attemptId,
    });
    // Absent or inconsistent pins refuse here (KST_QUERY_HOST_AUTHORITY_FAILED source-unavailable), as on the HTTP path.
    const minted = mintQueryScope(request, pins, input.session);
    if (!minted.ok) {
      input.pinned.release();
      return {
        ok: false,
        diagnostic: Object.freeze({
          code: minted.refusal.code,
          fault: minted.refusal.fault,
          repairId: minted.refusal.repair.id,
          params: Object.freeze({ ...minted.refusal.repair.params }),
        }),
      };
    }
    const lease = new UiBootstrapLease({ ...input, scope: minted.scope });
    const authorization = authorizeQueryScopeAttachment(
      minted.scope,
      request,
      pins,
      input.session,
      LEASE_SCOPE_VERSION,
      LEASE_SCOPE_VERSION,
    );
    if (!authorization.ok) {
      input.pinned.release();
      return {
        ok: false,
        diagnostic: Object.freeze({
          code: authorization.refusal.code,
          fault: authorization.refusal.fault,
          repairId: authorization.refusal.repair.id,
          params: Object.freeze({ ...authorization.refusal.repair.params }),
        }),
      };
    }
    // The scope hold owns the serving pin's release: retiring the final hold quarantines the
    // scope, retires every runtime that observed it, then releases the pin.
    const held = holdQueryScope(authorization.authorization, LEASE_SCOPE_RUNTIME, () =>
      input.pinned.release(),
    );
    if (!held.ok) {
      const fault = held.faults[0]!;
      return {
        ok: false,
        diagnostic: Object.freeze({
          code: fault.code,
          fault: fault.fault,
          repairId: fault.repair.id,
          params: Object.freeze({ ...fault.repair.params }),
        }),
      };
    }
    lease.#scopeHold = held.hold;
    return { ok: true, lease };
  }

  get state(): UiBootstrapLeaseState {
    return this.#state;
  }
  get live(): boolean {
    return this.#state !== "released";
  }
  get releasedBy(): UiBootstrapLeaseRelease | undefined {
    return this.#releasedBy;
  }
  get signal(): AbortSignal {
    return this.#abort.signal;
  }
  /** The lease's own pin, lent to the render. Callers must not release it. */
  get pinned(): PinnedVersion {
    return this.#pinned;
  }

  markOpen(): void {
    if (this.#state === "reserved") this.#state = "open";
  }

  /** A per-request hold on the lease's exact image. Throws when the lease is released. */
  pinExact(): PinnedVersion {
    if (!this.live) throw new Error(`bootstrap lease ${this.attemptId} is released`);
    return this.#ports.pinImage(this.releaseImageId);
  }

  retainBinding(handle: string): void {
    if (!this.live) throw new Error(`bootstrap lease ${this.attemptId} is released`);
    if (this.#bindings.has(handle)) return;
    this.#bindings.set(handle, this.#ports.retainPending(this.releaseImageId, handle));
  }

  /**
   * Idempotent. Aborts the render, hands retained bindings back to the normal attachment grace
   * (the browser attaches them after a transfer; otherwise they expire), then releases the scope
   * hold and with it the serving pin.
   */
  release(by: UiBootstrapLeaseRelease): void {
    if (this.#state === "released") return;
    this.#state = "released";
    this.#releasedBy = by;
    this.#abort.abort();
    for (const releaseBinding of this.#bindings.values()) {
      try {
        releaseBinding();
      } catch {
        /* the binding owner already disposed it */
      }
    }
    this.#bindings.clear();
    const hold = this.#scopeHold;
    this.#scopeHold = undefined;
    if (hold !== undefined) retireQueryScope(hold);
    // Idempotent; covers a hold whose paired release faulted and the scope-less lease.
    this.#pinned.release();
  }
}
