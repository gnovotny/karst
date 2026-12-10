/**
 * Serving's one exclusive section: an in-place replay load (`replay-load.ts`) runs `exclusive`,
 * and every gateway mutation it must not interleave with runs `shared` (conversation creates and
 * commands, and the author routes that change the project, `gateway/author.ts`). Shared operations run
 * together; an exclusive one waits for those in flight, and shared ones that arrive meanwhile wait
 * for it. Exclusive operations run one at a time, in call order. An exclusive operation given a
 * `busy` bound answers `busy.answer()` instead of running when those in flight have not ended
 * within `busy.ms` (a prompt whose reply waits on the person never does).
 *
 * Example: a load is checking the conversations while a Secrets save arrives; the save waits until
 * the load answered, so it cannot land between the load's check and its emptying of `.env`.
 */
export interface ServingExclusionV1 {
  shared<T>(operation: () => Promise<T>): Promise<T>;
  exclusive<T>(
    operation: () => Promise<T>,
    busy?: { readonly ms: number; readonly answer: () => T | Promise<T> },
  ): Promise<T>;
}

export function createServingExclusion(): ServingExclusionV1 {
  let running = 0;
  /** Settles when every shared operation in flight has ended. */
  let drained: (() => void) | undefined;
  /** Set while an exclusive operation waits or runs; shared ones wait for it. */
  let held: Promise<void> | undefined;
  let exclusives: Promise<unknown> = Promise.resolve();
  return Object.freeze({
    async shared<T>(operation: () => Promise<T>): Promise<T> {
      while (held !== undefined) await held;
      running += 1;
      try {
        return await operation();
      } finally {
        running -= 1;
        if (running === 0) drained?.();
      }
    },
    exclusive<T>(
      operation: () => Promise<T>,
      busy?: { readonly ms: number; readonly answer: () => T | Promise<T> },
    ): Promise<T> {
      const run = exclusives.then(async () => {
        let release!: () => void;
        held = new Promise<void>((resolve) => {
          release = resolve;
        });
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          if (running > 0) {
            const ended = await new Promise<boolean>((resolve) => {
              drained = () => resolve(true);
              if (busy !== undefined) timer = setTimeout(() => resolve(false), busy.ms);
            });
            if (!ended) return busy!.answer();
          }
          return await operation();
        } finally {
          clearTimeout(timer);
          drained = undefined;
          held = undefined;
          release();
        }
      });
      exclusives = run.catch(() => undefined);
      return run;
    },
  });
}
