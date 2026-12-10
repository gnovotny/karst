import { type as operatingSystemType } from "node:os";
import { isAbsolute } from "node:path";

import { watch, type ChokidarOptions, type FSWatcher } from "chokidar";

import {
  isSelectedSavedProjectAssetPathV2,
  isSelectedSavedProjectSourcePathV2,
} from "./project-preparation-foundation.js";
import { createNativeWorkspaceBindingV2 } from "./native-workspace-binding.js";
import type {
  NativeWorkspaceBindingDependenciesV2,
  NativeWorkspaceBindingStatusV2,
  NativeWorkspaceBindingV2,
  NativeWorkspaceSnapshotterV2,
} from "./native-workspace-binding-contracts.js";

const AUDIT_INTERVAL_MS = 30_000;
/**
 * Chokidar drops a `change` of a path within 50 ms of the last one it emitted for that path
 * (`_throttle(EV.CHANGE, path, 50)`): a save right after another write would wait for the audit.
 * One refresh this long after a burst's last `change` sees any write it dropped.
 */
const CHANGE_TRAILING_REFRESH_MS = 75;

export interface ManagedNativeWorkspaceBindingV2 extends NativeWorkspaceBindingV2 {}

/**
 * Whether a watched physical path is project content. Its project path follows the snapshotter's
 * rule: the lease root whose real path holds it (the innermost), then the rest under that root's
 * prefix. Roots are real paths, so a symlinked `public/` is judged as `public/...`.
 */
function projectContentPathTest(
  leaseRoots: NativeWorkspaceBindingDependenciesV2["lease"]["roots"],
): (path: string) => boolean {
  const roots = [...leaseRoots].sort((a, b) => b.realPath.length - a.realPath.length);
  return (path) => {
    const root = roots.find((candidate) => path.startsWith(`${candidate.realPath}/`));
    if (root === undefined) return false;
    const rest = path.slice(root.realPath.length + 1);
    const projectPath = root.projectPathPrefix === "" ? rest : `${root.projectPathPrefix}/${rest}`;
    return (
      isSelectedSavedProjectSourcePathV2(projectPath) ||
      isSelectedSavedProjectAssetPathV2(projectPath)
    );
  };
}

const WATCH_OPTIONS = Object.freeze({
  persistent: true,
  ignoreInitial: true,
  followSymlinks: false,
  usePolling: false,
  atomic: false,
  awaitWriteFinish: false,
  ignorePermissionErrors: false,
} satisfies ChokidarOptions);

function watchedRoots(dependencies: NativeWorkspaceBindingDependenciesV2): readonly string[] {
  const roots = dependencies.lease.roots.map((root) => root.realPath);
  if (roots.length === 0) {
    throw new TypeError("native Chokidar binding requires at least one lease root");
  }
  const unique = new Set<string>();
  for (const root of roots) {
    if (root.length === 0 || !isAbsolute(root) || unique.has(root)) {
      throw new TypeError("native Chokidar binding roots must be unique absolute paths");
    }
    unique.add(root);
  }
  return Object.freeze(roots);
}

function effectivePollingRequested(): boolean {
  const ambient = process.env.CHOKIDAR_USEPOLLING;
  if (ambient !== undefined) {
    const normalized = ambient.toLowerCase();
    return normalized !== "" && normalized !== "false" && normalized !== "0";
  }
  return operatingSystemType() === "OS400";
}

function continuityAwareSnapshotter(input: {
  readonly delegate: NativeWorkspaceSnapshotterV2;
  readonly continuityLost: () => boolean;
}): NativeWorkspaceSnapshotterV2 {
  return Object.freeze<NativeWorkspaceSnapshotterV2>({
    async captureSavedRevision(signal: AbortSignal) {
      const attempt = await input.delegate.captureSavedRevision(signal);
      if (!input.continuityLost() || attempt.outcome.kind !== "captured") return attempt;
      return Object.freeze({
        outcome: Object.freeze({
          kind: "observation-gap" as const,
          reason: "cursor-lost" as const,
          current: attempt.outcome.revision,
        }),
        work: attempt.work,
      });
    },
    verifyCurrent: (expected, signal) => input.delegate.verifyCurrent(expected, signal),
    close: () => input.delegate.close(),
  });
}

/** The Chokidar source-and-asset change monitor over the native workspace binding. */
export function createNativeChokidarWorkspaceBindingV2(
  dependencies: NativeWorkspaceBindingDependenciesV2,
): ManagedNativeWorkspaceBindingV2 {
  const roots = watchedRoots(dependencies);
  const projectContentPath = projectContentPathTest(dependencies.lease.roots);
  let continuityLost = false;
  const inner = createNativeWorkspaceBindingV2({
    ...dependencies,
    snapshotter: continuityAwareSnapshotter({
      delegate: dependencies.snapshotter,
      continuityLost: () => continuityLost,
    }),
  });
  let watcher: FSWatcher | null = null;
  let watcherState: "idle" | "awaiting-ready" | "monitoring" | "timer-only" | "closed" = "idle";
  let readyResolve: (() => void) | null = null;
  let audit: NodeJS.Timeout | null = null;
  let trailing: NodeJS.Timeout | null = null;
  let closed = false;
  let hintEpoch = 0;
  /** The latest hint that is not a trailing one: an event, an audit or the polling timer. */
  let fullHintEpoch = 0;
  let coveredHintEpoch = -1;
  let monitorRun: Promise<NativeWorkspaceBindingStatusV2> | null = null;
  let startRun: Promise<NativeWorkspaceBindingStatusV2> | null = null;
  let started = false;
  let detachRun: Promise<NativeWorkspaceBindingStatusV2> | null = null;
  let watcherClose: Promise<void> | null = null;
  const listeners = new Set<(status: NativeWorkspaceBindingStatusV2) => void>();

  const observableStatus = (
    status: NativeWorkspaceBindingStatusV2 = inner.status(),
  ): NativeWorkspaceBindingStatusV2 => {
    if (coveredHintEpoch >= hintEpoch || status.confirmation === null) return status;
    return Object.freeze({
      ...status,
      phase: status.phase === "awaiting-confirmation" ? "assessing" : status.phase,
      confirmation: null,
    });
  };

  const publishCoveredConfirmation = (status: NativeWorkspaceBindingStatusV2): void => {
    if (status.phase !== "awaiting-confirmation" || coveredHintEpoch !== hintEpoch) return;
    for (const listener of listeners) {
      try {
        listener(status);
      } catch {
        /* status observers have no binding authority */
      }
    }
  };

  const runDirectRefresh = async (
    operation: () => Promise<NativeWorkspaceBindingStatusV2>,
  ): Promise<NativeWorkspaceBindingStatusV2> => {
    const coveredEpoch = hintEpoch;
    const status = await operation();
    coveredHintEpoch = Math.max(coveredHintEpoch, coveredEpoch);
    if (coveredEpoch === hintEpoch) publishCoveredConfirmation(status);
    return observableStatus(status);
  };

  const settleReady = (): void => {
    const settle = readyResolve;
    readyResolve = null;
    settle?.();
  };

  const closeWatcher = (): Promise<void> => {
    if (watcherClose !== null) return watcherClose;
    try {
      watcherClose =
        watcher === null
          ? Promise.resolve()
          : Promise.resolve(watcher.close()).catch(() => undefined);
    } catch {
      watcherClose = Promise.resolve();
    }
    return watcherClose;
  };

  const runMonitorRefresh = (): Promise<NativeWorkspaceBindingStatusV2> => {
    if (closed) return Promise.resolve(inner.status());
    if (monitorRun !== null) return monitorRun;
    monitorRun = (async () => {
      for (;;) {
        const coveredEpoch = hintEpoch;
        // Only trailing hints since the last covered refresh: it looks for a dropped write.
        const status = await inner.refresh(undefined, fullHintEpoch <= coveredHintEpoch);
        coveredHintEpoch = Math.max(coveredHintEpoch, coveredEpoch);
        publishCoveredConfirmation(status);
        if (closed || coveredEpoch === hintEpoch) return status;
      }
    })().finally(() => {
      monitorRun = null;
    });
    return monitorRun;
  };

  const hint = (trailingHint: boolean): void => {
    if (closed) return;
    hintEpoch += 1;
    if (!trailingHint) fullHintEpoch = hintEpoch;
    if (started && (watcherState === "monitoring" || watcherState === "timer-only")) {
      void runMonitorRefresh().catch(() => undefined);
    }
  };
  const markDirty = (): void => hint(false);

  /**
   * A `change` hint, and one more after the throttle window, restarted by each `change`. That one
   * refreshes changed-only: it reconciles a capture the status judges only if the folder changed.
   */
  const markChanged = (): void => {
    markDirty();
    if (closed) return;
    if (trailing !== null) clearTimeout(trailing);
    trailing = setTimeout(() => {
      trailing = null;
      hint(true);
    }, CHANGE_TRAILING_REFRESH_MS);
  };

  const degradeWatcher = (): void => {
    if (closed || watcherState === "timer-only" || watcherState === "closed") return;
    continuityLost = true;
    watcherState = "timer-only";
    markDirty();
    settleReady();
    void closeWatcher();
  };

  const detach = (): Promise<NativeWorkspaceBindingStatusV2> => {
    if (detachRun !== null) return detachRun;
    closed = true;
    watcherState = "closed";
    if (audit !== null) {
      clearInterval(audit);
      audit = null;
    }
    if (trailing !== null) {
      clearTimeout(trailing);
      trailing = null;
    }
    try {
      watcher?.removeAllListeners();
    } catch {
      /* callbacks are inert after closed */
    }
    settleReady();
    detachRun = Promise.allSettled([monitorRun, closeWatcher()]).then(() => inner.detach());
    return detachRun;
  };

  const start = (signal?: AbortSignal): Promise<NativeWorkspaceBindingStatusV2> => {
    if (closed) return detach();
    if (started) return Promise.resolve(observableStatus());
    if (startRun !== null) return startRun;
    const pending = (async () => {
      const ready = new Promise<void>((resolve) => {
        readyResolve = resolve;
      });
      watcherState = "awaiting-ready";
      if (effectivePollingRequested()) {
        watcherState = "timer-only";
        markDirty();
        settleReady();
      } else {
        watcher = watch(roots as string[], {
          ...WATCH_OPTIONS,
          ignored: (path, stats) => stats?.isFile() === true && !projectContentPath(path),
        });
        watcher.on("ready", () => {
          if (closed || watcherState !== "awaiting-ready") return;
          watcherState = "monitoring";
          settleReady();
        });
        watcher.on("error", degradeWatcher);
        for (const event of ["add", "change", "unlink"] as const) {
          watcher.on(event, (path) => {
            if (
              (watcherState === "awaiting-ready" || watcherState === "monitoring") &&
              projectContentPath(path)
            )
              (event === "change" ? markChanged : markDirty)();
          });
        }
        for (const event of ["addDir", "unlinkDir"] as const) {
          watcher.on(event, markDirty);
        }
      }
      await ready;
      if (closed) return detach();
      const coveredEpoch = hintEpoch;
      const status = await inner.start(signal);
      coveredHintEpoch = Math.max(coveredHintEpoch, coveredEpoch);
      if (!closed) audit = setInterval(markDirty, AUDIT_INTERVAL_MS);
      const settled = hintEpoch === coveredEpoch ? status : await runMonitorRefresh();
      if (hintEpoch === coveredEpoch) publishCoveredConfirmation(settled);
      started = true;
      return settled;
    })().catch(async (error) => {
      await detach().catch(() => undefined);
      throw error;
    });
    startRun = pending.finally(() => {
      startRun = null;
    });
    return startRun;
  };

  return Object.freeze<ManagedNativeWorkspaceBindingV2>({
    start,
    refresh: (signal) => runDirectRefresh(() => inner.refresh(signal)),
    pause: () => observableStatus(inner.pause()),
    resume: (signal, reconcile = true) =>
      reconcile
        ? runDirectRefresh(() => inner.resume(signal))
        : inner.resume(signal, false).then(observableStatus),
    adoptAdmittedCapture: async (revision) =>
      observableStatus(await inner.adoptAdmittedCapture(revision)),
    confirm: async (confirmation, signal) =>
      observableStatus(await inner.confirm(confirmation, signal)),
    installAccepted: async (input, signal) => {
      const attempt = await inner.installAccepted(input, signal);
      const status = observableStatus(attempt.status);
      return status === attempt.status ? attempt : Object.freeze({ ...attempt, status });
    },
    querySynchronization: async (signal) => {
      const query = await inner.querySynchronization(signal);
      const status = observableStatus(query.status);
      return status === query.status ? query : Object.freeze({ ...query, status });
    },
    status: () => observableStatus(),
    subscribe(listener) {
      listeners.add(listener);
      const unsubscribe = inner.subscribe((status) => listener(observableStatus(status)));
      return () => {
        listeners.delete(listener);
        unsubscribe();
      };
    },
    detach,
  });
}
