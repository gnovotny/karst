/**
 * The shapes of authoring's answer to serving's `resources` request (`process-resources.ts`), and
 * its per-process bound. A leaf with no imports: serving's sampler (`project-resources.ts`) runs on
 * the main thread, which loads none of authoring's modules.
 */

/** One process's cumulative CPU time (user and system together) and resident set size. */
export interface ProcessCountersV1 {
  readonly cpuMicros: number;
  readonly rssBytes: number;
}

/**
 * One process's counters with `readAt`, when they were read on {@link readingClock}; or why there
 * are none.
 */
export type ProcessReadingV1 =
  | (ProcessCountersV1 & { readonly readAt: number })
  | { readonly missing: "not-reported"; readonly detail: string };

/**
 * Milliseconds on a clock every thread of the service shares: each thread's `performance.timeOrigin`
 * is its own start, and `performance.now()` counts from it, so their sum is one absolute time and
 * two readings taken on different threads subtract to their real interval.
 */
export function readingClock(): number {
  return performance.timeOrigin + performance.now();
}

/** A process authoring started: `key` is its service-local launch id, never its OS pid. */
export interface ProcessReadingRowV1 {
  readonly key: string;
  readonly label: string;
  readonly reading: ProcessReadingV1;
}

/** How long one process's answer may take before it is `not-reported` for that sample. */
export const PROCESS_RESOURCES_ANSWER_MS = 1_000;

/** `work`'s value, or `undefined` once `timeoutMs` passes first; the timer starts now. */
export async function answerWithin<T>(work: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
