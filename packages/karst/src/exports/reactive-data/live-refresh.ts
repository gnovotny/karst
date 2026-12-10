import { revalidate } from "@solidjs/router";
import { getOwner, isDisposed, onCleanup } from "solid-js";
import {
  ReactiveDataContext,
  selectedProvider,
  type QueryReference,
  type RefreshDriverV1,
} from "./provider.js";

const DEFAULT_POLL_INTERVAL_MS = 30_000;

const LIVE_REFRESH_SOURCE = Symbol.for("karst.reactive-data.refresh-source.v1");
interface LiveBinding {
  readonly stop: () => void;
  /** Runs of the owner that read this key and whose cleanup has not run yet. */
  refs: number;
}

const sessions = new WeakMap<object, Map<string, LiveBinding>>();

function requestRevalidation(cacheKey: string): void {
  try {
    revalidate(cacheKey);
  } catch {
    // A failed poll must not publish an error as query data.
  }
}

function resolvedPollIntervalMs(options?: { readonly pollIntervalMs?: number }): number {
  const value = options?.pollIntervalMs;
  if (value === undefined) return DEFAULT_POLL_INTERVAL_MS;
  if (!Number.isFinite(value) || value <= 0) {
    throw new TypeError("withLiveRefresh pollIntervalMs must be a finite positive number");
  }
  return value;
}

function startPolling(cacheKey: string, pollIntervalMs: number): () => void {
  let queued = false;
  let stopped = false;
  const tick = (): void => {
    if (stopped || queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (stopped) return;
      requestRevalidation(cacheKey);
    });
  };
  const timer = setInterval(tick, pollIntervalMs);
  return () => {
    stopped = true;
    queued = false;
    clearInterval(timer);
  };
}

function startProvider(
  driver: RefreshDriverV1,
  queryRef: QueryReference,
  args: readonly unknown[],
  cacheKey: string,
): (() => void) | null {
  const stop = driver.subscribe(queryRef, args, () => {
    requestRevalidation(cacheKey);
  });
  return typeof stop === "function" ? stop : null;
}

function bindLiveRefresh(
  queryRef: QueryReference,
  args: readonly unknown[],
  pollIntervalMs: number,
  driver: RefreshDriverV1 | null,
): void {
  const owner = getOwner();
  if (owner === null) return;
  const cacheKey = Reflect.apply(queryRef.keyFor, queryRef, args as never[]) as string;

  let byQuery = sessions.get(owner);
  if (byQuery === undefined) {
    byQuery = new Map();
    sessions.set(owner, byQuery);
  }
  let binding = byQuery.get(cacheKey);
  if (binding === undefined) {
    // A driver that returns nothing does not own the query, which polls. A
    // driver that throws faults the read: the error reaches the reader and
    // nothing polls.
    const stop =
      (driver === null ? null : startProvider(driver, queryRef, args, cacheKey)) ??
      startPolling(cacheKey, pollIntervalMs);
    binding = { stop, refs: 0 };
    byQuery.set(cacheKey, binding);
  }
  const held = binding;
  const map = byQuery;
  held.refs += 1;

  // Each read holds the key until its run's cleanup. Solid may run that cleanup
  // before the owner's next run or defer it until after (held passes), so a
  // reference count covers both orders: a key the next run reads again stays
  // subscribed; a key it no longer reads reaches zero and stops after a
  // microtask. A re-run later than that microtask stops and resubscribes the
  // key, which is correct, only churn. Disposal stops the key at once; a
  // zombie owner that still reads the key keeps it.
  onCleanup(() => {
    held.refs -= 1;
    if (held.refs > 0) return;
    const release = (): void => {
      if (map.get(cacheKey) !== held) return;
      map.delete(cacheKey);
      held.stop();
    };
    if (isDisposed(owner)) {
      release();
      return;
    }
    queueMicrotask(() => {
      if (held.refs === 0) release();
    });
  });
}

function withLiveRefreshFn<T extends QueryReference>(
  queryRef: T,
  options?: { readonly pollIntervalMs?: number },
): T {
  const pollIntervalMs = resolvedPollIntervalMs(options);
  const wrapped = function liveRefreshQuery(this: unknown, ...args: any[]) {
    const driver = selectedProvider()?.refresh ?? null;
    bindLiveRefresh(queryRef, args, pollIntervalMs, driver);
    const run = () => Reflect.apply(queryRef, this, args);
    return typeof driver?.invoke === "function" ? driver.invoke(queryRef, args, run) : run();
  } as T;
  Object.defineProperties(wrapped, {
    [LIVE_REFRESH_SOURCE]: {
      configurable: false,
      enumerable: false,
      writable: false,
      value: queryRef,
    },
    key: {
      configurable: true,
      enumerable: true,
      get: () => queryRef.key,
    },
    keyFor: {
      configurable: true,
      enumerable: true,
      get: () => queryRef.keyFor,
    },
  });
  return wrapped;
}

/**
 * Portable live-refresh wrapper. The Karst composition root installs a
 * driver through `withLiveRefresh.Context`; that property is not a package
 * export.
 */
export const withLiveRefresh: typeof withLiveRefreshFn & {
  readonly Context: typeof ReactiveDataContext;
} = Object.assign(withLiveRefreshFn, {
  Context: ReactiveDataContext,
});
