export interface CallFrame {
  functionName: string;
  url: string;
  lineNumber: number;
  columnNumber: number;
}
export interface ProfileNode {
  id: number;
  callFrame: CallFrame;
  children?: number[];
}
export interface Profile {
  nodes: ProfileNode[];
  startTime: number;
  endTime: number;
  samples?: number[];
  timeDeltas?: number[];
}
interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
  parentId?: string;
  parentFrameId?: string;
}
interface Attached {
  sessionId: string;
  targetInfo: TargetInfo;
  waitingForDebugger: boolean;
}
interface Worker {
  sessionId: string;
  url: string;
  type: string;
  startWallMs?: number;
}
interface PageTarget extends Worker {
  targetId: string;
  parentTargetId?: string;
  parentFrameId?: string;
  attachedWallMs: number;
  urlAtStart: string;
  startRequestedWallMs?: number;
  stopRequestedWallMs?: number;
  stoppedWallMs?: number;
  detachedWallMs?: number;
  startError?: string;
  stopError?: string;
  duplicateOfSessionId?: string;
  resumeRequestedWallMs?: number;
  resumedWallMs?: number;
  resumeError?: string;
}
interface PageProfile {
  target: PageTarget;
  profile?: Profile;
}
type WorkerTarget = PageTarget;

export interface CpuProfileOptions {
  port: number;
  samplingIntervalUs: number;
  profilePages: boolean;
  stringBridgePrefix?: string;
}

/** A flat-session CDP client over the browser endpoint that auto-attaches every descendant. */
export async function createCpuProfileCollector(options: CpuProfileOptions) {
  const { port, samplingIntervalUs, profilePages, stringBridgePrefix } = options;
  const observeStringBridge = stringBridgePrefix !== undefined;
  const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as {
    webSocketDebuggerUrl: string;
  };
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let next = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const workers: WorkerTarget[] = [];
  const workerTargets = new Map<string, WorkerTarget>();
  const workerStarts = new Map<string, Promise<void>>();
  const attachedPages = new Map<string, { info: TargetInfo; attachedWallMs: number }>();
  const pageAttachmentWaiters = new Map<string, Set<() => void>>();
  let visitPages = new Map<string, PageTarget>();
  let pageStarts = new Map<string, Promise<void>>();
  let pageTargetSessions = new Map<string, string>();
  let completedPages: PageProfile[] = [];
  const stringBridgeSnapshots: { sessionId: string; receivedWallMs: number; snapshot: unknown }[] =
    [];
  let profiling = false;
  const send = <T,>(
    method: string,
    params: object = {},
    sessionId?: string,
    timeoutMs = 5_000,
  ): Promise<T> => {
    const id = ++next;
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
  };
  const autoAttach = (sessionId?: string) =>
    send(
      "Target.setAutoAttach",
      { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
      sessionId,
    );
  const startPage = (
    sessionId: string,
    info: TargetInfo,
    attachedWallMs: number,
  ): Promise<void> => {
    const pendingStart = pageStarts.get(sessionId);
    if (pendingStart !== undefined) return pendingStart;
    const target: PageTarget = {
      sessionId,
      targetId: info.targetId,
      type: info.type,
      parentTargetId: info.parentId,
      parentFrameId: info.parentFrameId,
      url: info.url,
      urlAtStart: info.url,
      attachedWallMs,
    };
    visitPages.set(sessionId, target);
    const previousSession = pageTargetSessions.get(info.targetId);
    if (
      previousSession !== undefined &&
      visitPages.get(previousSession)?.detachedWallMs === undefined
    ) {
      target.duplicateOfSessionId = previousSession;
      const skipped = Promise.resolve();
      pageStarts.set(sessionId, skipped);
      return skipped;
    }
    pageTargetSessions.set(info.targetId, sessionId);
    const start = (async () => {
      try {
        await send("Profiler.enable", {}, sessionId);
        await send("Profiler.setSamplingInterval", { interval: samplingIntervalUs }, sessionId);
        target.startRequestedWallMs = Date.now();
        await send("Profiler.start", {}, sessionId);
        target.startWallMs = Date.now();
      } catch (error) {
        target.startError = String(error);
      }
    })();
    pageStarts.set(sessionId, start);
    return start;
  };
  const attached = async ({
    sessionId,
    targetInfo,
    waitingForDebugger,
  }: Attached): Promise<void> => {
    const isWorker = targetInfo.type === "worker" || targetInfo.type === "service_worker";
    const worker: WorkerTarget | undefined =
      isWorker && profiling
        ? {
            sessionId,
            targetId: targetInfo.targetId,
            type: targetInfo.type,
            parentTargetId: targetInfo.parentId,
            parentFrameId: targetInfo.parentFrameId,
            url: targetInfo.url,
            urlAtStart: targetInfo.url,
            attachedWallMs: Date.now(),
          }
        : undefined;
    // Legacy profiling recorded only successful starts. Keep each attempted target and drain its
    // complete start/resume task before stopping, so failures and late starts remain visible.
    if (worker !== undefined) {
      workers.push(worker);
      workerTargets.set(sessionId, worker);
    }
    try {
      if (profilePages && (targetInfo.type === "page" || targetInfo.type === "iframe")) {
        const attachedWallMs = Date.now();
        attachedPages.set(sessionId, { info: targetInfo, attachedWallMs });
        for (const ready of pageAttachmentWaiters.get(targetInfo.targetId) ?? []) ready();
        if (profiling) await startPage(sessionId, targetInfo, attachedWallMs);
      }
      if (worker !== undefined) {
        try {
          if (observeStringBridge) await send("Runtime.enable", {}, sessionId);
          await send("Profiler.enable", {}, sessionId);
          await send("Profiler.setSamplingInterval", { interval: samplingIntervalUs }, sessionId);
          worker.startRequestedWallMs = Date.now();
          await send("Profiler.start", {}, sessionId);
          worker.startWallMs = Date.now();
        } catch (error) {
          worker.startError = String(error);
          throw error;
        }
      }
      await autoAttach(sessionId).catch(() => undefined);
    } finally {
      if (waitingForDebugger) {
        if (worker !== undefined) worker.resumeRequestedWallMs = Date.now();
        await send("Runtime.runIfWaitingForDebugger", {}, sessionId)
          .then(() => {
            if (worker !== undefined) worker.resumedWallMs = Date.now();
          })
          .catch((error) => {
            if (worker !== undefined) worker.resumeError = String(error);
          });
      }
    }
  };
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as {
      id?: number;
      method?: string;
      params?: unknown;
      result?: unknown;
      error?: { message: string };
      sessionId?: string;
    };
    if (observeStringBridge && message.method === "Runtime.consoleAPICalled" && message.sessionId) {
      const args = (message.params as { args?: { value?: unknown }[] }).args ?? [];
      const value = args[0]?.value;
      if (typeof value === "string" && value.startsWith(stringBridgePrefix!)) {
        try {
          stringBridgeSnapshots.push({
            sessionId: message.sessionId,
            receivedWallMs: Date.now(),
            snapshot: JSON.parse(value.slice(stringBridgePrefix!.length)),
          });
        } catch {
          /* A missing valid snapshot is refused below, not counted as zero. */
        }
      }
      return;
    }
    if (message.method === "Target.targetInfoChanged") {
      const info = (message.params as { targetInfo: TargetInfo }).targetInfo;
      for (const [sessionId, target] of attachedPages) {
        if (target.info.targetId !== info.targetId) continue;
        target.info = info;
        const row = visitPages.get(sessionId);
        if (row !== undefined) row.url = info.url;
      }
      for (const target of workerTargets.values()) {
        if (target.targetId === info.targetId) target.url = info.url;
      }
      return;
    }
    if (message.method === "Target.detachedFromTarget") {
      const { sessionId } = message.params as { sessionId: string };
      attachedPages.delete(sessionId);
      const row = visitPages.get(sessionId);
      if (row !== undefined) row.detachedWallMs = Date.now();
      const worker = workerTargets.get(sessionId);
      if (worker !== undefined) worker.detachedWallMs = Date.now();
      return;
    }
    if (message.method === "Target.attachedToTarget") {
      const params = message.params as Attached;
      const registerWorker =
        profiling && ["worker", "service_worker"].includes(params.targetInfo.type);
      const task = attached(params).catch((error: unknown) =>
        console.log(`attach failed: ${String(error)}`),
      );
      if (registerWorker) workerStarts.set(params.sessionId, task);
      return;
    }
    if (message.id === undefined) return;
    const waiter = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) waiter?.reject(new Error(message.error.message));
    else waiter?.resolve(message.result);
  };
  await autoAttach();
  return {
    send,
    /** Obtains the actual page target ID before navigation; URL/about:blank is not identity. */
    waitForPageTarget(targetId: string): Promise<void> {
      if ([...attachedPages.values()].some((target) => target.info.targetId === targetId))
        return Promise.resolve();
      return new Promise((resolve, reject) => {
        const waiters = pageAttachmentWaiters.get(targetId) ?? new Set<() => void>();
        const ready = () => {
          clearTimeout(timer);
          waiters.delete(ready);
          resolve();
        };
        const timer = setTimeout(() => {
          waiters.delete(ready);
          reject(new Error(`page target ${targetId} was not attached before navigation`));
        }, 5_000);
        waiters.add(ready);
        pageAttachmentWaiters.set(targetId, waiters);
      });
    },
    /** Profile Workers created from now on; returns and clears the profiled roster on stop. */
    begin(): Promise<void> | undefined {
      profiling = true;
      workers.splice(0);
      workerTargets.clear();
      workerStarts.clear();
      stringBridgeSnapshots.splice(0);
      if (profilePages) {
        visitPages = new Map();
        pageStarts = new Map();
        pageTargetSessions = new Map();
        completedPages = [];
        return Promise.all(
          [...attachedPages].map(([sessionId, target]) =>
            startPage(sessionId, target.info, target.attachedWallMs),
          ),
        ).then(() => undefined);
      }
      return undefined;
    },
    pageProfiles: () => [...completedPages],
    stringBridgeSnapshots: () => [...stringBridgeSnapshots],
    async end(): Promise<{ worker: WorkerTarget; profile?: Profile }[]> {
      profiling = false;
      const rows = workers.splice(0);
      await Promise.all(workerStarts.values());
      const workerProfiles = Promise.all(
        rows.map(async (worker) => {
          if (worker.startRequestedWallMs === undefined) return { worker };
          worker.stopRequestedWallMs = Date.now();
          try {
            const result = await send<{ profile: Profile }>(
              "Profiler.stop",
              {},
              worker.sessionId,
              60_000,
            );
            worker.stoppedWallMs = Date.now();
            return { worker, profile: result.profile };
          } catch (error) {
            worker.stopError = String(error);
            return { worker };
          }
        }),
      );
      if (profilePages) {
        // Close the visit before awaiting in-flight starts. New attachments are resumed normally;
        // every start already registered for this visit is stopped once and retains missing coverage.
        await Promise.all(pageStarts.values());
        completedPages = await Promise.all(
          [...visitPages.values()].map(async (target) => {
            if (target.startRequestedWallMs === undefined) return { target };
            target.stopRequestedWallMs = Date.now();
            try {
              const result = await send<{ profile: Profile }>(
                "Profiler.stop",
                {},
                target.sessionId,
                60_000,
              );
              target.stoppedWallMs = Date.now();
              return { target, profile: result.profile };
            } catch (error) {
              target.stopError = String(error);
              return { target };
            }
          }),
        );
      }
      return workerProfiles;
    },
    close: () => socket.close(),
  };
}
