/** One document order for server-owned refreshes and promoted releases. */

type ProjectUiDeliveryOutcome = "committed" | "refused" | "retained" | "terminal";
type ProjectUiQueuedOutcome = ProjectUiDeliveryOutcome | "superseded";

export interface ProjectUiDeliveryContext {
  readonly epoch: number;
  readonly signal: AbortSignal;
  /** Check immediately before forwarding a native record or evaluating an island module. */
  assertCurrent(): void;
  /** Call before the first authored execution or live mutation. */
  markApplicationStarted(): void;
}

type ProjectUiDeliveryJob =
  | Readonly<{
      kind: "refresh";
      imageId: string;
      snapshot: number;
      run(context: ProjectUiDeliveryContext): Promise<ProjectUiDeliveryOutcome>;
    }>
  | Readonly<{
      kind: "promotion";
      predecessorImageId: string;
      run(context: ProjectUiDeliveryContext): Promise<ProjectUiDeliveryOutcome>;
    }>;

export interface ProjectUiDeliveryQueue {
  enqueue(job: ProjectUiDeliveryJob): Promise<ProjectUiQueuedOutcome>;
  /** Close admission synchronously; wait for an already painting delivery to settle. */
  drainForNavigation(): Promise<void>;
  readonly terminal: boolean;
}

interface Queued {
  readonly job: ProjectUiDeliveryJob;
  readonly epoch: number;
  readonly controller: AbortController;
  readonly settle: (outcome: ProjectUiQueuedOutcome) => void;
  /** Browser fact: authored execution or live mutation began. Not the host `opened` fact. */
  applicationStarted: boolean;
  retired: boolean;
  superseded: boolean;
}

/**
 * Only unstarted work is cancelled for ordinary supersession. Once a record can paint or authored
 * code can run, the active delivery reaches its own terminal witness before the next job begins.
 */
export function createProjectUiDeliveryQueue(): ProjectUiDeliveryQueue {
  const pending: Queued[] = [];
  let active: Queued | undefined;
  let nextEpoch = 0;
  let closed = false;
  let terminal = false;
  const retiredImages = new Set<string>();
  const drainWaiters: Array<() => void> = [];
  const finishDrain = (): void => {
    for (const resolve of drainWaiters.splice(0)) resolve();
  };

  const retire = (item: Queued, outcome: ProjectUiQueuedOutcome): void => {
    if (item.retired) return;
    item.retired = true;
    item.settle(outcome);
  };
  const cancelBeforeApplication = (item: Queued): void => {
    if (item.applicationStarted || item.retired) return;
    item.superseded = true;
    item.controller.abort();
  };
  const launch = (): void => {
    if (active !== undefined || terminal) return;
    if (closed) {
      for (const item of pending.splice(0)) retire(item, "superseded");
      finishDrain();
      return;
    }
    const item = pending.shift();
    if (item === undefined) return;
    active = item;
    const context: ProjectUiDeliveryContext = Object.freeze({
      epoch: item.epoch,
      signal: item.controller.signal,
      assertCurrent() {
        if (
          active !== item ||
          item.retired ||
          item.controller.signal.aborted ||
          terminal ||
          (closed && !item.applicationStarted)
        ) {
          throw new TypeError("UI delivery epoch retired");
        }
      },
      markApplicationStarted() {
        this.assertCurrent();
        item.applicationStarted = true;
      },
    });
    void Promise.resolve()
      .then(() => (item.controller.signal.aborted ? ("refused" as const) : item.job.run(context)))
      .then(
        (outcome) => {
          if (
            outcome !== "committed" &&
            outcome !== "refused" &&
            outcome !== "retained" &&
            outcome !== "terminal"
          ) {
            outcome = "terminal";
          }
          if (item.controller.signal.aborted && !item.applicationStarted) {
            retire(item, "superseded");
          } else if (outcome === "terminal") {
            terminal = true;
            retire(item, "terminal");
          } else {
            if (item.job.kind === "promotion" && outcome === "committed") {
              retiredImages.add(item.job.predecessorImageId);
            }
            retire(item, item.superseded && outcome === "committed" ? "superseded" : outcome);
          }
        },
        () => {
          if (item.controller.signal.aborted && !item.applicationStarted)
            retire(item, "superseded");
          else {
            terminal = true;
            retire(item, "terminal");
          }
        },
      )
      .finally(() => {
        active = undefined;
        if (terminal) {
          for (const waiting of pending.splice(0)) retire(waiting, "superseded");
          finishDrain();
        } else launch();
      });
  };

  return Object.freeze({
    get terminal() {
      return terminal;
    },
    enqueue(job: ProjectUiDeliveryJob): Promise<ProjectUiQueuedOutcome> {
      if (closed || terminal) return Promise.resolve("terminal");
      if (job.kind === "refresh" && (!Number.isSafeInteger(job.snapshot) || job.snapshot < 0)) {
        throw new TypeError("UI refresh snapshot must be a nonnegative integer");
      }
      const result = new Promise<ProjectUiQueuedOutcome>((settle) => {
        const item: Queued = {
          job,
          epoch: ++nextEpoch,
          controller: new AbortController(),
          settle,
          applicationStarted: false,
          retired: false,
          superseded: false,
        };
        if (job.kind === "refresh") {
          if (
            retiredImages.has(job.imageId) ||
            [active, ...pending].some(
              (candidate) =>
                candidate?.job.kind === "promotion" &&
                candidate.job.predecessorImageId === job.imageId,
            )
          ) {
            retire(item, "superseded");
            return;
          }
          // The host snapshot ordinal is monotone within one image. A stale arrival never replaces
          // a newer pending refresh; a newer one coalesces every unstarted same-image refresh.
          const newer = [active, ...pending].some(
            (candidate) =>
              candidate?.job.kind === "refresh" &&
              candidate.job.imageId === job.imageId &&
              candidate.job.snapshot > job.snapshot,
          );
          if (newer) {
            retire(item, "superseded");
            return;
          }
          for (let index = pending.length - 1; index >= 0; index -= 1) {
            const waiting = pending[index]!;
            if (waiting.job.kind === "refresh" && waiting.job.imageId === job.imageId) {
              pending.splice(index, 1);
              retire(waiting, "superseded");
            }
          }
          if (
            active?.job.kind === "refresh" &&
            active.job.imageId === job.imageId &&
            active.job.snapshot <= job.snapshot
          ) {
            active.superseded = true;
            cancelBeforeApplication(active);
          }
        } else {
          for (let index = pending.length - 1; index >= 0; index -= 1) {
            const waiting = pending[index]!;
            if (waiting.job.kind === "refresh" && waiting.job.imageId === job.predecessorImageId) {
              pending.splice(index, 1);
              retire(waiting, "superseded");
            }
          }
          if (active?.job.kind === "refresh" && active.job.imageId === job.predecessorImageId) {
            active.superseded = true;
            cancelBeforeApplication(active);
          }
        }
        pending.push(item);
        launch();
      });
      return result;
    },
    drainForNavigation(): Promise<void> {
      closed = true;
      if (active !== undefined) cancelBeforeApplication(active);
      for (const item of pending.splice(0)) retire(item, "superseded");
      if (active === undefined) return Promise.resolve();
      return new Promise<void>((resolve) => {
        drainWaiters.push(resolve);
      });
    },
  });
}
