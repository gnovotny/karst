// The lateness probe the page's resource monitor starts while Helm's Resources tab shows
// (`docs/specs/browser-runtime.md#page`): a timer every `LATENESS_INTERVAL_MS` that measures how
// late it fired, and the worst lateness reported every `LATENESS_REPORT_MS`. A leaf module: the
// timer functions come from the caller (`resources.ts` passes the native ones, outside the
// keepalive count), so a probe never holds the event loop open.

/** The probe timer's period. The page's overdue rule (`web/resources.js`) uses the same value. */
export const LATENESS_INTERVAL_MS = 50;
/** One report per this many ms of ticks. The page's overdue rule uses the same value. */
const LATENESS_REPORT_MS = 2_000;

export interface LatenessProbe {
  /** Arms the timer unless it runs; the first report follows `LATENESS_REPORT_MS` of ticks. */
  start(): void;
  /** Clears the timer; nothing more is reported. */
  stop(): void;
}

export function createLatenessProbe(options: {
  readonly setTimeout: (callback: () => void, ms: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
  readonly now: () => number;
  /** The worst lateness of the ticks since the previous report, in whole ms. */
  readonly report: (worstMs: number) => void;
  readonly onTick?: () => void;
}): LatenessProbe {
  let timer: unknown;
  let due = 0;
  let worst = 0;
  let since = 0;

  function arm(at: number): void {
    due = at + LATENESS_INTERVAL_MS;
    timer = options.setTimeout(tick, LATENESS_INTERVAL_MS);
  }

  function tick(): void {
    const at = options.now();
    worst = Math.max(worst, at - due);
    arm(at);
    options.onTick?.();
    if (at - since < LATENESS_REPORT_MS) return;
    const worstMs = Math.round(worst);
    worst = 0;
    since = at;
    options.report(worstMs);
  }

  return {
    start() {
      if (timer !== undefined) return;
      const at = options.now();
      worst = 0;
      since = at;
      arm(at);
    },
    stop() {
      if (timer === undefined) return;
      options.clearTimeout(timer);
      timer = undefined;
    },
  };
}
