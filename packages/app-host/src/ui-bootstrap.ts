/**
 * Server half of `UiDelivery.bootstrap` selection and identity
 * (docs/specs/client-delivery.md#server-rendering).
 *
 * The gateway names one logical release and an attempt id it minted; this module selects exactly
 * that release's live image (never "whatever is current"), creates the attempt's lease, derives the
 * query scope once and invokes the injected render port. It answers with host-owned facts only;
 * the gateway assembles the browser records (grant, witness) around them.
 *
 * Routes (bearer-authenticated, POST, JSON body) under {@link UI_BOOTSTRAP_ROUTE_PREFIX}:
 *   open    → NDJSON frames, streamed as the render writes (progressive release)
 *   reserve → lease for a host-authorized exact reload target, before its document exists
 *   settle  → gateway ends the lease: `transferred` (browser installed) or `released`
 */

import { uiPlanImageDigestV1, type BoundUiPlanV1, type ReleaseImageId } from "@karst/atlas";

import type { HostRequest, HostResponse } from "./http-exchange.js";
import { readBoundedBody } from "./json-body.js";
import type { PinnedVersion } from "./serving-state.js";
import type { AnonymousSessionIncarnation } from "./server-operation-transport.js";
import {
  UI_BOOTSTRAP_BOUNDS_V1,
  UI_BOOTSTRAP_HYDRATION_SCRIPT_V1,
  UI_BOOTSTRAP_PATHS_V1,
  UI_BOOTSTRAP_RETENTION_MS,
  encodeUiBootstrapFrameV1,
  ownUiBootstrapAttemptIdV1,
  ownUiBootstrapRequestV1,
  uiBootstrapAttemptRefused,
  uiBootstrapReloadTargetUnavailable,
  uiBootstrapRenderDeadline,
  uiBootstrapUnavailable,
  type UiBootstrapAttemptIdV1,
  type UiBootstrapBoundaryV1,
  type UiBootstrapDiagnosticV1,
  type UiBootstrapFailedFragmentV1,
  type UiBootstrapFrameV1,
  type UiBootstrapHandledErrorV1,
  type UiBootstrapHydrationV1,
  type UiBootstrapOpenRequestV1,
  type UiBootstrapReserveRequestV1,
  type UiBootstrapReserveResultV1,
  type UiBootstrapSettleRequestV1,
  type UiBootstrapSettleResultV1,
} from "./ui-bootstrap-protocol.js";
import {
  UiBootstrapLease,
  type UiBootstrapLeaseRelease,
  type UiBootstrapScopeSource,
} from "./ui-bootstrap-lease.js";
import type { CtxMe } from "./me-stage.js";
import type { UiRenderPortV1, UiRenderResultV1 } from "./ui-render-port.js";

export interface UiBootstrapHostOptions {
  readonly tenantId: string;
  readonly serving: {
    releaseImageIdFor(versionId: string): ReleaseImageId | undefined;
    pinImage(releaseImageId: ReleaseImageId): PinnedVersion;
    currentReleaseImageId(): ReleaseImageId | null;
  };
  /** The host session source; read once per lease. */
  currentSession(): AnonymousSessionIncarnation | undefined;
  /** The query-scope source of the pinned image's operation/query declarations. */
  scopeSource(pinned: PinnedVersion): UiBootstrapScopeSource;
  retainPending(releaseImageId: ReleaseImageId, handle: string): () => void;
  /** Absent until the admitted UI worker is installed; open then answers KST_SSR_BOOTSTRAP_UNAVAILABLE `renderer-unavailable`. */
  readonly renderPort?: UiRenderPortV1;
  /** Idle-lease deadline timer; tests inject a controlled one. Returns a cancel function. */
  readonly schedule?: (ms: number, run: () => void) => () => void;
}

/**
 * Host upper bound on an idle lease (reserved, or its document answered) that the gateway has not
 * settled: the retention bound plus a grace, so the gateway's own retention always fires first and a lost settle still
 * cannot leak the exact-image pin.
 */
export const UI_BOOTSTRAP_SETTLE_DEADLINE_MS = UI_BOOTSTRAP_RETENTION_MS + 5_000;

function scheduleUnref(ms: number, run: () => void): () => void {
  const timer = setTimeout(run, ms);
  timer.unref();
  return () => clearTimeout(timer);
}

export type UiBootstrapAttemptResolution =
  | { readonly ok: true; readonly lease: UiBootstrapLease }
  | { readonly ok: false; readonly diagnostic: UiBootstrapDiagnosticV1 };

const TOMBSTONES = 256;

/** Plan-derived hydration lowering list; the browser applies the same list. */
export function uiBootstrapHydrationFor(plan: BoundUiPlanV1): UiBootstrapHydrationV1 {
  const clientOnlySlots = [
    ...new Set(
      plan.plan.sites
        .filter((site) => site.initial === "client-only" && site.client !== null)
        .map((site) => site.client!.declarationSlot),
    ),
  ].sort();
  const regions = new Map<string, UiBootstrapBoundaryV1>();
  for (const region of plan.plan.regions) {
    if (region.kind !== "derived") continue;
    const boundary = Object.freeze({
      declarationSlot: region.occurrence.declarationSlot,
      siteId: region.occurrence.siteId,
    });
    regions.set(`${boundary.declarationSlot}\u0000${boundary.siteId}`, boundary);
  }
  const derivedRegions = [...regions.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, boundary]) => boundary);
  return Object.freeze({
    renderId: "t",
    clientOnlySlots: Object.freeze(clientOnlySlots),
    derivedRegions: Object.freeze(derivedRegions),
  });
}

function boundaryKey(boundary: UiBootstrapBoundaryV1): string {
  return `${boundary.declarationSlot}\u0000${boundary.siteId}`;
}

function copyBoundary(boundary: UiBootstrapBoundaryV1): UiBootstrapBoundaryV1 {
  return Object.freeze({ declarationSlot: boundary.declarationSlot, siteId: boundary.siteId });
}

function planRegions(
  uiPlan: BoundUiPlanV1,
): ReadonlyMap<string, BoundUiPlanV1["plan"]["regions"][number]["kind"]> {
  return new Map(
    uiPlan.plan.regions.map((region) => [boundaryKey(region.occurrence), region.kind]),
  );
}

export class UiBootstrapHost {
  readonly #options: UiBootstrapHostOptions;
  readonly #leases = new Map<UiBootstrapAttemptIdV1, UiBootstrapLease>();
  /** Bounded memory of ended attempts so a late exchange refuses with its reason, not `not-issued`. */
  readonly #ended = new Map<UiBootstrapAttemptIdV1, UiBootstrapLeaseRelease>();
  /** Idle deadline per lease; cleared while its render runs and when it ends. */
  readonly #idle = new Map<UiBootstrapAttemptIdV1, () => void>();
  /** Successful streamed documents available for whole-root mount attachment before attempt transfer. */
  readonly #documents = new Map<
    UiBootstrapAttemptIdV1,
    Readonly<{
      url: string;
      route: Readonly<{ pathname: string; search: string; routeId: string | null }>;
    }>
  >();
  #ordinal = 0;
  #closed = false;

  constructor(options: UiBootstrapHostOptions) {
    this.#options = options;
  }

  lease(attemptId: UiBootstrapAttemptIdV1): UiBootstrapLease | undefined {
    const lease = this.#leases.get(attemptId);
    return lease?.live === true ? lease : undefined;
  }

  mountedDocument(attemptId: UiBootstrapAttemptIdV1):
    | Readonly<{
        lease: UiBootstrapLease;
        url: string;
        route: Readonly<{ pathname: string; search: string; routeId: string | null }>;
      }>
    | undefined {
    const lease = this.lease(attemptId);
    const document = this.#documents.get(attemptId);
    return lease === undefined || document === undefined
      ? undefined
      : Object.freeze({ lease, ...document });
  }

  #idleStart(lease: UiBootstrapLease): void {
    this.#idleStop(lease);
    if (!lease.live) return;
    const schedule = this.#options.schedule ?? scheduleUnref;
    this.#idle.set(
      lease.attemptId,
      schedule(UI_BOOTSTRAP_SETTLE_DEADLINE_MS, () => {
        this.#idle.delete(lease.attemptId);
        if (this.#leases.get(lease.attemptId) === lease) this.#forget(lease, "settle-deadline");
      }),
    );
  }

  #idleStop(lease: UiBootstrapLease): void {
    const cancel = this.#idle.get(lease.attemptId);
    this.#idle.delete(lease.attemptId);
    cancel?.();
  }

  #forget(lease: UiBootstrapLease, by: UiBootstrapLeaseRelease): void {
    this.#idleStop(lease);
    lease.release(by);
    if (this.#leases.get(lease.attemptId) === lease) this.#leases.delete(lease.attemptId);
    this.#documents.delete(lease.attemptId);
    this.#ended.set(lease.attemptId, lease.releasedBy ?? by);
    while (this.#ended.size > TOMBSTONES) this.#ended.delete(this.#ended.keys().next().value!);
  }

  #create(
    me: CtxMe | null,
    attemptId: UiBootstrapAttemptIdV1,
    versionId: string,
    state: "reserved" | "open",
    exactImageId?: ReleaseImageId,
  ):
    | { readonly ok: true; readonly lease: UiBootstrapLease }
    | { readonly ok: false; readonly diagnostic: UiBootstrapDiagnosticV1 } {
    if (this.#closed)
      return { ok: false, diagnostic: uiBootstrapAttemptRefused("host-released", "host-closed") };
    if (this.#leases.has(attemptId) || this.#ended.has(attemptId)) {
      return { ok: false, diagnostic: uiBootstrapAttemptRefused("terminal") };
    }
    // Exactly the release the gateway named; never the host's current image by default.
    const image = exactImageId ?? this.#options.serving.releaseImageIdFor(versionId);
    let pinned: PinnedVersion | undefined;
    try {
      if (image === undefined) throw new Error("version is not live");
      pinned = this.#options.serving.pinImage(image);
      if (exactImageId !== undefined && pinned.v !== versionId) {
        pinned.release();
        pinned = undefined;
        throw new Error("image differs from requested version");
      }
    } catch {
      return { ok: false, diagnostic: uiBootstrapUnavailable("selection-moved") };
    }
    const created = UiBootstrapLease.create({
      attemptId,
      versionId,
      ordinal: ++this.#ordinal,
      pinned,
      tenantId: this.#options.tenantId,
      session: this.#options.currentSession(),
      me,
      scopeSource: this.#options.scopeSource(pinned),
      state,
      ports: {
        pinImage: (releaseImageId) => this.#options.serving.pinImage(releaseImageId),
        retainPending: (releaseImageId, handle) =>
          this.#options.retainPending(releaseImageId, handle),
      },
    });
    if (created.ok) this.#leases.set(attemptId, created.lease);
    return created;
  }

  reserve(
    request: UiBootstrapReserveRequestV1,
    me: CtxMe | null = null,
  ): UiBootstrapReserveResultV1 {
    const created = this.#create(me, request.attemptId, request.versionId, "reserved");
    if (!created.ok) {
      return Object.freeze({
        revision: 1,
        kind: "unavailable",
        attemptId: request.attemptId,
        diagnostic: created.diagnostic,
      });
    }
    this.#idleStart(created.lease);
    return Object.freeze({
      revision: 1,
      kind: "reserved",
      attemptId: request.attemptId,
      releaseImageId: created.lease.releaseImageId,
    });
  }

  /** Host-internal recovery of an image retained by a mounted Frame delivery. */
  reserveExactImage(
    request: UiBootstrapReserveRequestV1,
    imageId: ReleaseImageId,
    me: CtxMe | null,
  ): UiBootstrapReserveResultV1 {
    const created = this.#create(me, request.attemptId, request.versionId, "reserved", imageId);
    if (!created.ok) {
      return Object.freeze({
        revision: 1,
        kind: "unavailable",
        attemptId: request.attemptId,
        diagnostic: created.diagnostic,
      });
    }
    this.#idleStart(created.lease);
    return Object.freeze({
      revision: 1,
      kind: "reserved",
      attemptId: request.attemptId,
      releaseImageId: created.lease.releaseImageId,
    });
  }

  settle(request: UiBootstrapSettleRequestV1): UiBootstrapSettleResultV1 {
    const lease = this.#leases.get(request.attemptId);
    if (lease !== undefined) this.#forget(lease, request.outcome);
    return Object.freeze({
      revision: 1,
      kind: "settled",
      attemptId: request.attemptId,
      known: lease !== undefined,
    });
  }

  /**
   * Attempt-scoped application/query requests: only a live lease resolves; anything else refuses
   * with the recorded reason instead of falling back to the current image.
   */
  resolveAttempt(value: string, me: CtxMe | null = null): UiBootstrapAttemptResolution {
    let attemptId: UiBootstrapAttemptIdV1;
    try {
      attemptId = ownUiBootstrapAttemptIdV1(value);
    } catch {
      return { ok: false, diagnostic: uiBootstrapAttemptRefused("not-issued") };
    }
    const lease = this.lease(attemptId);
    if (lease !== undefined) {
      // A lease belongs to the user it was opened for: to anyone else its id was never issued.
      return (lease.me?.id ?? null) === (me?.id ?? null)
        ? { ok: true, lease }
        : { ok: false, diagnostic: uiBootstrapAttemptRefused("not-issued") };
    }
    const ended = this.#ended.get(attemptId) ?? this.#leases.get(attemptId)?.releasedBy;
    if (ended === undefined)
      return { ok: false, diagnostic: uiBootstrapAttemptRefused("not-issued") };
    return {
      ok: false,
      diagnostic:
        ended === "transferred" || ended === "released"
          ? uiBootstrapAttemptRefused("terminal")
          : uiBootstrapAttemptRefused("host-released", ended),
    };
  }

  /**
   * Open an issued attempt and stream its answer (progressive release). `emit` receives each
   * frame as the render produces it: one pre-shell terminal frame, or the shell, the later chunks
   * and one post-shell terminal frame. Nothing is emitted after the gateway cancels (`signal`).
   *
   * Render deadline (`renderBudgetMs`): before the shell the render is cancelled and the answer is KST_SSR_RENDER_TIMEOUT;
   * after it the render is abandoned and ends with a `deadline` frame listing the pending sections
   * The lease stays live after a terminal frame until the gateway settles it.
   */
  async open(
    request: UiBootstrapOpenRequestV1,
    signal: AbortSignal,
    emit: (frame: UiBootstrapFrameV1) => void,
    me: CtxMe | null = null,
  ): Promise<void> {
    const { attemptId } = request;
    const unavailable = (diagnostic: UiBootstrapDiagnosticV1): void =>
      emit(Object.freeze({ kind: "unavailable" as const, attemptId, diagnostic }));
    let lease: UiBootstrapLease;
    if (request.reserved) {
      const reserved = this.#leases.get(attemptId);
      if (
        reserved === undefined ||
        !reserved.live ||
        reserved.state !== "reserved" ||
        reserved.versionId !== request.versionId ||
        (reserved.me?.id ?? null) !== (me?.id ?? null)
      ) {
        unavailable(
          uiBootstrapReloadTargetUnavailable(
            reserved === undefined && !this.#ended.has(attemptId) ? "missing" : "terminal",
          ),
        );
        return;
      }
      lease = reserved;
      this.#idleStop(lease);
    } else {
      const created = this.#create(me, attemptId, request.versionId, "open");
      if (!created.ok) {
        unavailable(created.diagnostic);
        return;
      }
      lease = created.lease;
    }
    lease.markOpen();
    const uiPlan = lease.pinned.selected?.uiPlan;
    if (uiPlan === undefined) {
      this.#forget(lease, "released");
      unavailable(uiBootstrapUnavailable("ui-plan-absent"));
      return;
    }
    const port = this.#options.renderPort;
    if (port === undefined) {
      this.#forget(lease, "released");
      unavailable(uiBootstrapUnavailable("renderer-unavailable"));
      return;
    }
    const hydration = uiBootstrapHydrationFor(uiPlan);
    const parsed = new URL(request.url);
    const uiPlanDigest = uiPlanImageDigestV1(uiPlan.plan);
    // `stopRender` cancels the render for a host reason: the render deadline before the shell, or render output the
    // host refuses. The gateway's own cancel is `signal`.
    const stopRender = new AbortController();
    const deadline = new AbortController();
    const abort = AbortSignal.any([signal, lease.signal, stopRender.signal]);
    let shellSent = false;
    let acceptedRoute:
      | Readonly<{ pathname: string; search: string; routeId: string | null }>
      | undefined;
    let invalid = false;
    let expiredBeforeShell = false;
    const refuseOutput = (): void => {
      invalid = true;
      stopRender.abort();
    };
    const cancelDeadline = (this.#options.schedule ?? scheduleUnref)(request.renderBudgetMs, () => {
      if (shellSent) {
        deadline.abort();
      } else {
        expiredBeforeShell = true;
        stopRender.abort();
      }
    });
    let result: UiRenderResultV1;
    try {
      result = await port.render({
        attemptId,
        releaseImageId: lease.releaseImageId,
        pinned: lease.pinned,
        uiPlan,
        url: request.url,
        session: lease.session,
        // The request's: a reload target reserved under an ended session opens under a live one.
        me,
        scope: lease.scope,
        hydration,
        signal: abort,
        deadline: deadline.signal,
        emit: {
          shell: (html, facts, observation) => {
            if (abort.aborted || invalid) return;
            const routeIds = uiPlan.plan.routeIds;
            // No route: a plan without routes, or an unmatched path in a server-owned entry's
            // root Frame (a whole-root document renders that path in the browser).
            const routeAdmitted =
              facts.routeId === null
                ? routeIds.length === 0 || uiPlan.plan.entry.client === null
                : routeIds.includes(facts.routeId);
            if (
              shellSent ||
              !routeAdmitted ||
              facts.hydrationScript !== UI_BOOTSTRAP_HYDRATION_SCRIPT_V1 ||
              typeof html !== "string" ||
              html.length > UI_BOOTSTRAP_BOUNDS_V1.htmlBytes ||
              typeof facts.headHtml !== "string" ||
              facts.headHtml.length > UI_BOOTSTRAP_BOUNDS_V1.htmlBytes
            ) {
              refuseOutput();
              return;
            }
            shellSent = true;
            acceptedRoute = Object.freeze({
              pathname: parsed.pathname,
              search: parsed.search,
              routeId: facts.routeId,
            });
            emit(
              Object.freeze({
                kind: "shell" as const,
                attemptId,
                releaseImageId: lease.releaseImageId,
                uiPlanDigest,
                clientScopeEpoch: lease.clientScopeEpoch,
                route: acceptedRoute,
                hydration,
                hydrationScript: facts.hydrationScript,
                headHtml: facts.headHtml,
                html,
                ...(observation === undefined ? {} : { observation }),
              }),
            );
          },
          chunk: (html, observation) => {
            if (abort.aborted || invalid) return;
            if (
              !shellSent ||
              typeof html !== "string" ||
              html.length > UI_BOOTSTRAP_BOUNDS_V1.htmlBytes
            ) {
              refuseOutput();
              return;
            }
            emit(
              Object.freeze({
                kind: "chunk" as const,
                attemptId,
                html,
                ...(observation === undefined ? {} : { observation }),
              }),
            );
          },
        },
        retainQueryBinding: (handle) => lease.retainBinding(handle),
      });
    } catch {
      result = Object.freeze({
        kind: "failed",
        eligible: false,
        diagnostic: uiBootstrapUnavailable("renderer-fault"),
      });
    } finally {
      cancelDeadline();
    }
    if (signal.aborted) {
      // The gateway cancelled (browser close or its backstop): nobody reads an answer and nothing
      // the render retained survives.
      if (lease.live) this.#forget(lease, "cancelled");
      return;
    }
    if (!lease.live || (result.kind === "cancelled" && !invalid && !expiredBeforeShell)) {
      // The host released the lease during the render (width shedding, host close): the gateway
      // still receives a coded answer naming the host cause.
      if (lease.live) this.#forget(lease, "cancelled");
      const cause = lease.releasedBy;
      const diagnostic = uiBootstrapAttemptRefused(
        "host-released",
        cause === undefined || cause === "transferred" || cause === "released"
          ? "cancelled"
          : cause,
      );
      emit(
        shellSent
          ? Object.freeze({ kind: "incomplete" as const, attemptId, diagnostic })
          : Object.freeze({ kind: "unavailable" as const, attemptId, diagnostic }),
      );
      return;
    }
    if (result.kind === "complete" && !invalid && acceptedRoute !== undefined) {
      this.#documents.set(attemptId, Object.freeze({ url: request.url, route: acceptedRoute }));
    }
    emit(
      shellSent
        ? this.#afterShell(attemptId, uiPlan, hydration, invalid ? undefined : result)
        : this.#beforeShell(attemptId, uiPlan, expiredBeforeShell, invalid ? undefined : result),
    );
    this.#idleStart(lease);
  }

  /** The one terminal frame of an answer that sent no document byte. `undefined`: refused output. */
  #beforeShell(
    attemptId: UiBootstrapAttemptIdV1,
    uiPlan: BoundUiPlanV1,
    expired: boolean,
    result: UiRenderResultV1 | undefined,
  ): UiBootstrapFrameV1 {
    const failure = (
      eligible: boolean,
      diagnostic: UiBootstrapDiagnosticV1,
      boundary: UiBootstrapBoundaryV1 | null,
    ): UiBootstrapFrameV1 =>
      Object.freeze({ kind: "failure" as const, attemptId, eligible, diagnostic, boundary });
    if (expired) return failure(false, uiBootstrapRenderDeadline(), null);
    switch (result?.kind) {
      case "unmatched":
        return Object.freeze({
          kind: "csr" as const,
          attemptId,
          reason: "route-unmatched" as const,
        });
      case "refused":
        // A refusal never becomes a recoverable fragment; its boundary must be the plan's.
        return result.boundary !== null && !planRegions(uiPlan).has(boundaryKey(result.boundary))
          ? failure(false, uiBootstrapUnavailable("invalid-render-result"), null)
          : failure(false, result.diagnostic, result.boundary);
      case "failed":
        return failure(result.eligible, result.diagnostic, null);
      default:
        // Refused output, or a post-shell outcome without a shell.
        return failure(false, uiBootstrapUnavailable("invalid-render-result"), null);
    }
  }

  /** The terminal frame after the shell was sent. `undefined`: refused output. */
  #afterShell(
    attemptId: UiBootstrapAttemptIdV1,
    uiPlan: BoundUiPlanV1,
    hydration: UiBootstrapHydrationV1,
    result: UiRenderResultV1 | undefined,
  ): UiBootstrapFrameV1 {
    const incomplete = (diagnostic: UiBootstrapDiagnosticV1): UiBootstrapFrameV1 =>
      Object.freeze({ kind: "incomplete" as const, attemptId, diagnostic });
    const invalidResult = (): UiBootstrapFrameV1 =>
      incomplete(uiBootstrapUnavailable("invalid-render-result"));
    const regions = planRegions(uiPlan);
    const recoverable = (boundary: UiBootstrapBoundaryV1): boolean => {
      const kind = regions.get(boundaryKey(boundary));
      return kind === "derived" || kind === "Loading";
    };
    // Each failed fragment and each pending section is a recoverable plan region under one distinct
    // hydration id of this render; the browser reports its recovery under that id.
    const fragmentsOwned = (
      fragments: readonly {
        readonly hydrationId: string;
        readonly boundary: UiBootstrapBoundaryV1;
      }[],
    ): boolean =>
      Array.isArray(fragments) &&
      fragments.every(
        (fragment) =>
          recoverable(fragment.boundary) &&
          typeof fragment.hydrationId === "string" &&
          fragment.hydrationId.startsWith(hydration.renderId),
      ) &&
      new Set(fragments.map((fragment) => fragment.hydrationId)).size === fragments.length;
    const handledOwned = (handled: readonly UiBootstrapHandledErrorV1[]): boolean =>
      Array.isArray(handled) &&
      handled.every(
        (row) => row.boundary === null || regions.get(boundaryKey(row.boundary)) === "Errored",
      );
    const failedFragments = (
      fragments: readonly UiBootstrapFailedFragmentV1[],
    ): readonly UiBootstrapFailedFragmentV1[] =>
      Object.freeze(
        fragments.map((fragment) =>
          Object.freeze({
            hydrationId: fragment.hydrationId,
            boundary: copyBoundary(fragment.boundary),
            diagnostic: fragment.diagnostic,
          }),
        ),
      );
    const handledErrors = (
      handled: readonly UiBootstrapHandledErrorV1[],
    ): readonly UiBootstrapHandledErrorV1[] =>
      Object.freeze(
        handled.map((row) =>
          Object.freeze({
            boundary: row.boundary === null ? null : copyBoundary(row.boundary),
            diagnostic: row.diagnostic,
          }),
        ),
      );
    switch (result?.kind) {
      case "complete":
        if (!fragmentsOwned(result.failedFragments) || !handledOwned(result.handledErrors))
          return invalidResult();
        return Object.freeze({
          kind: "final" as const,
          attemptId,
          failedFragments: failedFragments(result.failedFragments),
          handledErrors: handledErrors(result.handledErrors),
        });
      case "deadline": {
        const all = [...(result.failedFragments ?? []), ...(result.pendingFragments ?? [])];
        if (!fragmentsOwned(all) || !handledOwned(result.handledErrors)) return invalidResult();
        return Object.freeze({
          kind: "deadline" as const,
          attemptId,
          failedFragments: failedFragments(result.failedFragments),
          handledErrors: handledErrors(result.handledErrors),
          pendingFragments: Object.freeze(
            result.pendingFragments.map((fragment) =>
              Object.freeze({
                hydrationId: fragment.hydrationId,
                boundary: copyBoundary(fragment.boundary),
              }),
            ),
          ),
        });
      }
      case "refused-after-shell":
        if (!fragmentsOwned(result.failedFragments) || !handledOwned(result.handledErrors))
          return invalidResult();
        if (result.boundary !== null && !regions.has(boundaryKey(result.boundary)))
          return invalidResult();
        return Object.freeze({
          kind: "refused" as const,
          attemptId,
          failedFragments: failedFragments(result.failedFragments),
          handledErrors: handledErrors(result.handledErrors),
          diagnostic: result.diagnostic,
          boundary: result.boundary === null ? null : copyBoundary(result.boundary),
        });
      case "incomplete":
      case "refused":
      case "failed":
        // The render could not finish the document it started (its byte bound, the Worker's
        // watchdog or a Worker fault): the answer ends without a completion record.
        return incomplete(result.diagnostic);
      default:
        return invalidResult();
    }
  }

  /**
   * Width shedding: a bootstrap must never block publication. Release every lease on
   * the oldest leased image that is not the current one. Returns whether anything was released.
   */
  shedOldest(): boolean {
    const current = this.#options.serving.currentReleaseImageId();
    let oldest: UiBootstrapLease | undefined;
    for (const lease of this.#leases.values()) {
      if (!lease.live || lease.releaseImageId === current) continue;
      if (oldest === undefined || lease.ordinal < oldest.ordinal) oldest = lease;
    }
    if (oldest === undefined) return false;
    for (const lease of [...this.#leases.values()]) {
      if (lease.releaseImageId === oldest.releaseImageId) this.#forget(lease, "pin-width-shed");
    }
    return true;
  }

  closeAll(): void {
    this.#closed = true;
    for (const lease of [...this.#leases.values()]) this.#forget(lease, "host-closed");
  }

  /**
   * HTTP adapter. `authorized` is the host's bearer check for this request; `me` is its verified
   * user, which a lease this request creates captures.
   */
  async handle(
    req: HostRequest,
    res: HostResponse,
    authorized: boolean,
    me: CtxMe | null = null,
  ): Promise<void> {
    const pathname = req.url.split("?", 1)[0] ?? "";
    const send = (status: number, value: unknown): void => {
      const body = JSON.stringify(value);
      res.respond(
        status,
        {
          "content-type": "application/json; charset=utf-8",
          "content-length": String(Buffer.byteLength(body)),
          "cache-control": "no-store",
        },
        body,
      );
    };
    if (!authorized) {
      send(401, { ok: false, code: "UNAUTHORIZED", fault: "user" });
      return;
    }
    const kind =
      pathname === UI_BOOTSTRAP_PATHS_V1.open
        ? "open"
        : pathname === UI_BOOTSTRAP_PATHS_V1.reserve
          ? "reserve"
          : pathname === UI_BOOTSTRAP_PATHS_V1.settle
            ? "settle"
            : undefined;
    if (kind === undefined) {
      send(404, { ok: false, code: "ui-bootstrap-route-unknown", fault: "system" });
      return;
    }
    if (req.method !== "POST") {
      send(405, { ok: false, code: "ui-bootstrap-method-refused", fault: "system" });
      return;
    }
    let request;
    try {
      const bytes = await readBoundedBody(
        req,
        UI_BOOTSTRAP_BOUNDS_V1.requestBytes,
        () => new RangeError("ui bootstrap request too large"),
      );
      request = ownUiBootstrapRequestV1(JSON.parse(new TextDecoder().decode(bytes)) as unknown);
    } catch {
      send(400, { ok: false, code: "ui-bootstrap-request-invalid", fault: "system" });
      return;
    }
    if (request.kind !== kind) {
      send(400, { ok: false, code: "ui-bootstrap-request-invalid", fault: "system" });
      return;
    }
    if (request.kind === "reserve") {
      send(200, this.reserve(request, me));
      return;
    }
    if (request.kind === "settle") {
      send(200, this.settle(request));
      return;
    }
    const controller = new AbortController();
    const onAbort = (): void => controller.abort();
    res.signal.addEventListener("abort", onAbort, { once: true });
    // Each frame is written as the render produces it. The answer never outgrows its bound:
    // the render's document bound keeps it far below, and a reader that stops draining past it is
    // cut off rather than buffered without limit.
    let headed = false;
    const emit = (frame: UiBootstrapFrameV1): void => {
      if (controller.signal.aborted || res.aborted) return;
      if (!headed) {
        headed = true;
        res.open(200, {
          "content-type": "application/x-ndjson; charset=utf-8",
          "cache-control": "no-store",
        });
      }
      res.write(encodeUiBootstrapFrameV1(frame));
      if (res.bufferedBytes > UI_BOOTSTRAP_BOUNDS_V1.answerBytes) {
        controller.abort();
        res.abort();
      }
    };
    try {
      await this.open(request, controller.signal, emit, me);
      if (!controller.signal.aborted && !res.aborted && headed) res.close();
    } catch (error) {
      if (!headed) throw error;
      res.abort(error);
    } finally {
      res.signal.removeEventListener("abort", onAbort);
    }
  }
}
