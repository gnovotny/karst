import { workCount, workObserved } from "@karst/crypto/work";
import type { ChangeCursor } from "@karst/server-operation/query";

import type { ProjectChangeWakeHint } from "./physical-database.js";
import type { QueryBindingFenceReason } from "./query-binding-carry.js";
import type { QueryRefreshBindingRecord, QueryRefreshScan } from "./query-refresh-binding.js";
import type { QueryRefreshFrame } from "./query-wire.js";

/** Host-owned backstop interval. Wake remains the low-latency hint. */
export const QUERY_REFRESH_RECOVERY_POLL_INTERVAL_MS = 1_000;

/**
 * Host-owned grace for pending attachment after mint and for reconnect
 * after the exact refresh stream detaches. Production uses this constant. It
 * is not authored or client-selected. Tests may pass a shorter source-only
 * duration into the recovery constructor.
 */
export const QUERY_REFRESH_DISCONNECT_GRACE_MS = 15_000;

/**
 * Host-owned delay before a dirty binding's subscribers are sent `refresh` again
 * with no newer relevant change. A refetch normally replaces the binding first;
 * the repeat recovers a refetch that failed. It doubles up to
 * {@link QUERY_REFRESH_RETRY_MAX_DELAY_MS}.
 */
export const QUERY_REFRESH_RETRY_DELAY_MS = 5_000;
const QUERY_REFRESH_RETRY_MAX_DELAY_MS = 30_000;

type QueryRefreshLivePublish = (event: QueryRefreshFrame) => boolean;

/** The last `refresh` a binding was sent: the dirty position it announced, and when it may repeat. */
interface QueryRefreshAnnounced {
  readonly dirty: string | undefined;
  readonly retryAt: number;
  readonly delayMs: number;
}

/** What a binding a switch carries brings to its successor's recovery ({@link QueryRefreshRecovery.receive}). */
export interface QueryRefreshCarried {
  /**
   * When its lease ends (`Date.now()` ms): the deadline it had here when it was awaiting
   * attachment, none when it was attached (its streams end now, so the grace starts now) or held.
   */
  readonly leaseEndsAt: number | undefined;
  /** A `retainPending` hold owns it; the successor holds it until that call's release runs. */
  readonly held: boolean;
  /** The last `refresh` it was sent here. */
  readonly announced: QueryRefreshAnnounced | undefined;
}

export interface QueryRefreshRecoverySource {
  readonly scanBinding: (handle: string) => Promise<QueryRefreshScan | undefined>;
  readonly lookup: (handle: string) => QueryRefreshBindingRecord | undefined;
  /** Dispose B after the disconnect grace elapses with no exact reconnect. */
  readonly disposeExpired?: (handle: string) => void;
  /** Immediately dispose a producer fenced by a committed shape fact. */
  readonly disposeFenced?: (handle: string) => void;
  /**
   * Mark every binding of the registry dirty, and every binding a read already running mints
   * (`QueryRefreshBindingRegistry.markAllDirty`).
   */
  readonly markAllDirty: () => void;
}

interface QueryRefreshRecoveryFaultInjection {
  /**
   * Throw at the post-commit/pre-wake seam once. The owning write stays
   * committed; the catch around wake swallows the throw.
   */
  crashBeforeWake: boolean;
  /** When false, `wake` does not fan out. Recovery still converges by scan. */
  notificationsEnabled: boolean;
  /** When false, the optional poll timer does not scan. */
  pollingEnabled: boolean;
  readonly failNextScan: (handle: string) => void;
  /** Hold the next recovery scan of this handle until the returned release runs. */
  readonly holdNextScan: (handle: string) => () => void;
}

export interface QueryRefreshRecovery {
  readonly wake: ProjectChangeWakeHint;
  readonly subscribe: (handle: string, publish: QueryRefreshLivePublish) => void;
  readonly unsubscribe: (handle: string, publish: QueryRefreshLivePublish) => void;
  /**
   * Start or restart the host-owned grace before a minted handle can escape.
   * Exact stream attachment cancels it; a later disconnect restarts it.
   */
  readonly armPendingAttachment: (handle: string) => void;
  /**
   * Retain a pending-attachment binding past the normal grace: cancels any running
   * lease and marks the handle held, so `armPendingAttachment`/disconnect expiry cannot dispose it
   * while retained. A committed shape fence still disposes it immediately. Single owner: throws if
   * the handle is already retained. Returns a release function bound to THIS retain — idempotent,
   * and a no-op (never restarts a lease) once the hold it owns has already been removed, whether
   * by this same function running twice, by `retire`/a fence disposing the handle first, or by a
   * later `retainPending` call on the same handle superseding it. When the hold it owns is still
   * current, release drops it and restarts the normal lease unless the handle is already
   * subscribed (attached), in which case ordinary subscription lifecycle governs it. A no-op after
   * `dispose()`.
   */
  readonly retainPending: (handle: string) => () => void;
  /** Send this binding's every subscriber its last frame. The caller then disposes the binding. */
  readonly publishTerminal: (handle: string, frame: QueryRefreshFrame) => void;
  /** Drop every subscriber and cancel a pending disconnect lease. */
  readonly retire: (handle: string) => void;
  /**
   * An image switch: every binding this recovery tracks (attached, retained or awaiting
   * attachment) leaves this image. `decide` names why one is
   * fenced, or nothing to carry it. A carried binding goes to `adopt` first with what it brings
   * (its lease deadline, hold and announced position), then its streams here get `disconnect`, on
   * which the page attaches the same handle to the successor. A fenced one's streams get `close`.
   * Either way this recovery forgets it and the registry disposes it. A hold's release here
   * releases the hold `adopt` returns.
   */
  readonly handOver: (
    decide: (record: QueryRefreshBindingRecord) => QueryBindingFenceReason | undefined,
    adopt: (
      record: QueryRefreshBindingRecord,
      carried: QueryRefreshCarried,
    ) => (() => void) | undefined,
  ) => void;
  /**
   * Track a binding a switch carried here: it keeps its lease deadline (a full grace when it was
   * attached), its hold, whose release this returns, and its announced position.
   */
  readonly receive: (handle: string, carried: QueryRefreshCarried) => (() => void) | undefined;
  /**
   * Every binding reads again, for a change the journal does not record (an environment apply):
   * each is marked dirty, so an attached binding's subscribers get `refresh` now and a binding
   * awaiting attachment answers `refresh` when it attaches. Unlike a fence it disposes nothing:
   * a `close` ends the client's binding with no new read. A binding already dirty is sent nothing
   * new, since its page was told to read again and that read is marked too. Call it once the new
   * values serve: a binding minted from a read that began before the call is dirty.
   */
  readonly markAllDirty: () => void;
  readonly recoverAttached: () => Promise<void>;
  readonly fault: QueryRefreshRecoveryFaultInjection;
  readonly dispose: () => void;
}

/**
 * Durable-reader fan-out for attached refresh streams. Wake, poll, and
 * explicit recovery all scan after each binding's scan position; none of them is
 * required for correctness by itself.
 */
export function createQueryRefreshRecovery(
  source: QueryRefreshRecoverySource,
  pollIntervalMs = 0,
  disconnectGraceMs = 0,
  retryDelayMs = 0,
): QueryRefreshRecovery {
  /**
   * Every attached stream of each binding; an empty set is never stored. A page replaces its stream
   * as its query set grows and aborts the old one, but each stream's attach awaits its own scans, so
   * an older stream can attach after the newer one. Only the client knows which is live: it ignores
   * an aborted stream's frames, so the host sends each frame to all of them.
   */
  const subscribers = new Map<string, Set<QueryRefreshLivePublish>>();
  /**
   * The last `refresh` each binding was sent: the dirty position it announced and when it may be
   * repeated. A newer dirty position is announced at once; the same one only after the delay. It
   * survives a reattach, because the client drops a replayed `refresh` it already acted on.
   *
   * Every current subscriber was offered the announced position: by the fan-out that announced it,
   * or by its attach frame. A position counts as announced once any of them accepted it; a refusal
   * means only that the refusing stream has ended.
   */
  const announced = new Map<string, QueryRefreshAnnounced>();
  const transientScanFailures = new Set<string>();
  const heldScans = new Map<string, Promise<void>>();
  const leases = new Map<
    string,
    { readonly timer: ReturnType<typeof setTimeout>; readonly endsAt: number }
  >();
  /** A carried hold's release on the successor, by the token of the hold it had here. */
  const carriedHolds = new WeakMap<object, () => void>();
  /**
   * Pending-attachment bindings retained past the normal disconnect grace, keyed to an
   * opaque token identifying WHICH `retainPending` call owns the hold. A plain `Set<string>`
   * cannot tell a stale release (from a superseded retain of the same handle) apart from the
   * current one — `release()` must only ever act on the hold it minted, never on a later retain
   * of the same handle string (single-owner semantics). Named distinctly from `heldScans` (the
   * unrelated fault-injection scan hold) and from the `heldScans.get(handle)` local below to
   * avoid a confusing shadow.
   */
  const retainedPending = new Map<string, object>();
  const fault: QueryRefreshRecoveryFaultInjection = {
    crashBeforeWake: false,
    notificationsEnabled: true,
    pollingEnabled: true,
    failNextScan(handle: string) {
      transientScanFailures.add(handle);
    },
    holdNextScan(handle: string) {
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      heldScans.set(handle, held);
      return () => {
        release();
      };
    },
  };
  let pending = false;
  let disposed = false;
  let current: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  const cancelLease = (handle: string): void => {
    const lease = leases.get(handle);
    if (lease === undefined) return;
    clearTimeout(lease.timer);
    leases.delete(handle);
  };

  const expireDisconnected = (handle: string): void => {
    leases.delete(handle);
    if (disposed || retainedPending.has(handle) || subscribers.has(handle)) return;
    announced.delete(handle);
    transientScanFailures.delete(handle);
    heldScans.delete(handle);
    if (workObserved() && source.lookup(handle) !== undefined)
      workCount("server-host.query-binding.released");
    source.disposeExpired?.(handle);
  };

  /** A lease that ends at `endsAt`, a full grace from now unless a carry brought its deadline. */
  const startLease = (handle: string, endsAt?: number): void => {
    cancelLease(handle);
    if (
      disposed ||
      retainedPending.has(handle) ||
      disconnectGraceMs <= 0 ||
      subscribers.has(handle)
    )
      return;
    const at = endsAt ?? Date.now() + disconnectGraceMs;
    const timer = setTimeout(
      () => {
        expireDisconnected(handle);
      },
      Math.max(0, at - Date.now()),
    );
    timer.unref();
    leases.set(handle, { timer, endsAt: at });
  };

  const publishAll = (
    publishers: ReadonlySet<QueryRefreshLivePublish>,
    frame: QueryRefreshFrame,
  ): boolean => {
    let accepted = false;
    for (const publish of publishers) {
      if (publish(frame)) accepted = true;
    }
    return accepted;
  };

  const currentRecord = (
    handle: string,
    generation: number,
  ): QueryRefreshBindingRecord | undefined => {
    const current = source.lookup(handle);
    if (current === undefined) return undefined;
    if (current.identity.generation !== generation) return undefined;
    return current;
  };

  const publishRefresh = (handle: string, record: QueryRefreshBindingRecord): void => {
    const publishers = subscribers.get(handle);
    if (publishers === undefined) return;
    if (currentRecord(handle, record.identity.generation) === undefined) return;
    const dirty = record.dirtyHead?.position;
    const last = announced.get(handle);
    const now = Date.now();
    const repeat = last !== undefined && last.dirty === dirty;
    if (repeat && now < last.retryAt) return;
    const delayMs = repeat
      ? Math.min(last.delayMs * 2, QUERY_REFRESH_RETRY_MAX_DELAY_MS)
      : retryDelayMs;
    if (publishAll(publishers, { type: "refresh", generation: record.identity.generation })) {
      announced.set(handle, { dirty, retryAt: now + delayMs, delayMs });
    }
  };

  const publishShapeFence = (handle: string, record: QueryRefreshBindingRecord): void => {
    const publishers = subscribers.get(handle);
    if (publishers === undefined) return;
    if (currentRecord(handle, record.identity.generation) === undefined) return;
    subscribers.delete(handle);
    announced.delete(handle);
    cancelLease(handle);
    // A handle can be both subscribed AND retained (subscribe arrives before the bootstrap
    // releases its hold) — clear the hold here too, or a later `release()` call would find its
    // token still recorded and wrongly try to restart a lease for an already-disposed handle.
    retainedPending.delete(handle);
    workCount("server-host.query-binding.fenced.shape");
    try {
      publishAll(publishers, { type: "close", generation: record.identity.generation });
    } finally {
      source.disposeFenced?.(handle);
    }
  };

  /**
   * A held handle with no subscriber has no live channel to notify of an ordinary refresh, but a
   * committed shape fence must still dispose it immediately rather than wait for the retention
   * hold to be released ("existing scope/shape fences continue to invalidate bindings
   * immediately").
   */
  const recoverHeldOnce = async (handle: string): Promise<void> => {
    const before = source.lookup(handle);
    if (before === undefined) return;
    const generation = before.identity.generation;
    try {
      // Dirtiness stays on the record for the attachment that follows.
      const scan = await source.scanBinding(handle);
      if (!retainedPending.has(handle) || subscribers.has(handle)) return;
      const after = currentRecord(handle, generation);
      if (after === undefined || scan === undefined) return;
      if (scan.outcome === "fenced") {
        workCount("server-host.query-binding.fenced.shape");
        retainedPending.delete(handle);
        cancelLease(handle);
        transientScanFailures.delete(handle);
        heldScans.delete(handle);
        source.disposeFenced?.(handle);
      }
    } catch {
      // Transient scan failure: the hold keeps the binding alive regardless.
    }
  };

  const recoverOnce = async (): Promise<void> => {
    const handles = [...new Set([...subscribers.keys(), ...retainedPending.keys()])];
    await Promise.all(
      handles.map(async (handle) => {
        if (!subscribers.has(handle)) {
          if (retainedPending.has(handle)) await recoverHeldOnce(handle);
          return;
        }
        const before = source.lookup(handle);
        if (before === undefined) return;
        const generation = before.identity.generation;
        const held = heldScans.get(handle);
        if (held !== undefined) {
          heldScans.delete(handle);
          await held;
          if (disposed || !subscribers.has(handle)) return;
          if (currentRecord(handle, generation) === undefined) return;
        }
        try {
          if (transientScanFailures.delete(handle)) {
            throw Object.freeze({ name: "QueryRefreshTransientScanFailure" });
          }
          // With no subscriber left, the fence and dirtiness stay on the record for the next one.
          const scan = await source.scanBinding(handle);
          if (!subscribers.has(handle)) return;
          const after = currentRecord(handle, generation);
          if (after === undefined || scan === undefined) return;
          if (scan.outcome === "fenced") {
            publishShapeFence(handle, after);
          } else if (scan.outcome === "refresh") {
            publishRefresh(handle, after);
          }
        } catch {
          if (!subscribers.has(handle)) return;
          const retained = currentRecord(handle, generation);
          if (retained !== undefined && retained.dirtyHead !== undefined) {
            publishRefresh(handle, retained);
          }
        }
      }),
    );
  };

  const recoverAttached = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    pending = true;
    if (current !== undefined) return current;
    current = (async () => {
      try {
        while (pending && !disposed) {
          pending = false;
          await recoverOnce();
        }
      } finally {
        current = undefined;
      }
    })();
    return current;
  };

  const wake: ProjectChangeWakeHint = (_cursor: ChangeCursor) => {
    if (disposed) return;
    if (fault.crashBeforeWake) {
      fault.crashBeforeWake = false;
      throw Object.freeze({ name: "QueryRefreshCrashBeforeWake" });
    }
    if (!fault.notificationsEnabled) return;
    queueMicrotask(() => {
      void recoverAttached();
    });
  };

  if (pollIntervalMs > 0) {
    timer = setInterval(() => {
      if (disposed || !fault.pollingEnabled) return;
      if (subscribers.size === 0 && retainedPending.size === 0) return;
      void recoverAttached();
    }, pollIntervalMs);
    timer.unref();
  }

  const retainPending = (handle: string): (() => void) => {
    if (disposed) return () => {};
    if (retainedPending.has(handle)) {
      throw new Error(
        `QueryRefreshRecovery.retainPending(${handle}): already retained — single owner`,
      );
    }
    cancelLease(handle);
    const token = {};
    retainedPending.set(handle, token);
    return () => {
      // Only this call's own token authorizes removing the hold. A stale release from a
      // superseded retain (or one already consumed by a prior release/retire/fence) must be a
      // no-op — it must never clear, and so never restart a lease for, a DIFFERENT retain's hold.
      // A hold a switch carried is released where it went.
      if (retainedPending.get(handle) !== token) {
        const carried = carriedHolds.get(token);
        carriedHolds.delete(token);
        carried?.();
        return;
      }
      retainedPending.delete(handle);
      // No-ops when the handle is already subscribed; ordinary subscription lifecycle governs
      // it from there.
      startLease(handle);
    };
  };

  return Object.freeze({
    wake,
    subscribe(handle: string, publish: QueryRefreshLivePublish) {
      if (disposed) return;
      cancelLease(handle);
      const publishers = subscribers.get(handle) ?? new Set<QueryRefreshLivePublish>();
      publishers.add(publish);
      subscribers.set(handle, publishers);
      // The attach frame (query-wire) already sent this stream `refresh` for dirtiness present now.
      // A reattach to an announced position keeps its retry time, so a dropped replay is not a delay.
      const record = source.lookup(handle);
      const dirty = record?.dirtyHead?.position;
      if (record === undefined || dirty === undefined) {
        announced.delete(handle);
        return;
      }
      if (announced.get(handle)?.dirty === dirty) return;
      announced.set(handle, { dirty, retryAt: Date.now() + retryDelayMs, delayMs: retryDelayMs });
      // This position is news to the other streams, and the attaching one may be an aborted older
      // stream: without this the live stream would wait out the retry delay.
      for (const other of publishers) {
        if (other !== publish) other({ type: "refresh", generation: record.identity.generation });
      }
    },
    unsubscribe(handle: string, publish: QueryRefreshLivePublish) {
      const publishers = subscribers.get(handle);
      if (publishers === undefined || !publishers.delete(publish) || publishers.size > 0) return;
      subscribers.delete(handle);
      startLease(handle);
    },
    armPendingAttachment(handle: string) {
      startLease(handle);
    },
    retainPending,
    publishTerminal(handle: string, frame: QueryRefreshFrame) {
      const publishers = subscribers.get(handle);
      // First: the frame ends each stream's binding, whose unsubscribe must not restart a lease.
      subscribers.delete(handle);
      if (publishers !== undefined) publishAll(publishers, frame);
    },
    retire(handle: string) {
      cancelLease(handle);
      subscribers.delete(handle);
      announced.delete(handle);
      retainedPending.delete(handle);
      transientScanFailures.delete(handle);
      heldScans.delete(handle);
    },
    handOver(
      decide: (record: QueryRefreshBindingRecord) => QueryBindingFenceReason | undefined,
      adopt: (
        record: QueryRefreshBindingRecord,
        carried: QueryRefreshCarried,
      ) => (() => void) | undefined,
    ) {
      if (disposed) return;
      const handles = new Set([...subscribers.keys(), ...retainedPending.keys(), ...leases.keys()]);
      // Frames go out once every binding has moved: a frame can end a stream's response, whose
      // released pin may retire this image and run another switch inside this one.
      const frames: [ReadonlySet<QueryRefreshLivePublish>, QueryRefreshFrame][] = [];
      try {
        for (const handle of handles) {
          const record = source.lookup(handle);
          const publishers = subscribers.get(handle);
          const hold = retainedPending.get(handle);
          const carried: QueryRefreshCarried = {
            leaseEndsAt:
              publishers === undefined && hold === undefined
                ? leases.get(handle)?.endsAt
                : undefined,
            held: hold !== undefined,
            announced: announced.get(handle),
          };
          subscribers.delete(handle);
          announced.delete(handle);
          cancelLease(handle);
          retainedPending.delete(handle);
          transientScanFailures.delete(handle);
          heldScans.delete(handle);
          if (record === undefined) continue;
          const fence = decide(record);
          const generation = record.identity.generation;
          try {
            if (fence === undefined) {
              const release = adopt(record, carried);
              if (hold !== undefined && release !== undefined) carriedHolds.set(hold, release);
              workCount("server-host.query-binding.carried");
              if (publishers !== undefined)
                frames.push([publishers, { type: "disconnect", generation }]);
            } else {
              if (workObserved()) workCount(`server-host.query-binding.fenced.${fence}`);
              if (publishers !== undefined)
                frames.push([publishers, { type: "close", generation }]);
            }
          } finally {
            source.disposeFenced?.(handle);
          }
        }
      } finally {
        for (const [publishers, frame] of frames) publishAll(publishers, frame);
      }
    },
    receive(handle: string, carried: QueryRefreshCarried) {
      if (disposed) return undefined;
      if (carried.announced !== undefined) announced.set(handle, carried.announced);
      if (carried.held) return retainPending(handle);
      startLease(handle, carried.leaseEndsAt);
      return undefined;
    },
    markAllDirty() {
      if (disposed) return;
      source.markAllDirty();
      for (const handle of [...subscribers.keys()]) {
        const record = source.lookup(handle);
        if (record !== undefined && record.fenced !== true) publishRefresh(handle, record);
      }
    },
    recoverAttached,
    fault,
    dispose() {
      if (disposed) return;
      disposed = true;
      // An image's retirement drops its bindings with no frame: each stream ends with its response.
      workCount("server-host.query-binding.retired", subscribers.size);
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      for (const lease of leases.values()) clearTimeout(lease.timer);
      leases.clear();
      subscribers.clear();
      announced.clear();
      retainedPending.clear();
      transientScanFailures.clear();
      heldScans.clear();
    },
  });
}
