// The figures and tone behind the composer's context ring (`context-usage-meter.tsx`), derived
// from the conversation state: how much of Pi's context window is used, the share at which Pi
// compacts by itself, and how loudly the ring should show it.
//
// Example: 168K of a 200K window with Pi compacting at 183,616 tokens (200K less Pi's default
// reserve of 16,384, 91.8%) is 84% full, past the warning start at 83.8%.

import { createMemo, type Accessor } from "solid-js";

import type { HelmState } from "./state";

export interface ContextReading {
  readonly usedTokens: number;
  readonly windowTokens: number;
  /** The used share of the window, clamped to 0-1; 0 for a window of no size. */
  readonly share: number;
  /**
   * The share of the window (0-1) past which Pi compacts by itself; `"off"` when nothing compacts
   * the chat automatically, `"unknown"` when the service could not read Pi's settings.
   */
  readonly autoCompactAt: number | "off" | "unknown";
  /** A compaction runs now (Pi reported its start and not yet its end). */
  readonly compacting: boolean;
}

/**
 * The ring's reading, or undefined when there is nothing to show: no count (a new chat Pi has not
 * opened, no model, or just compacted, until Pi's next response), or the chat only runs the
 * classifier.
 */
export function readContext(state: HelmState): ContextReading | undefined {
  const reported = state.contextUsage;
  if (reported === null || state.route.requested === "classifier-only") return undefined;
  const { tokens, contextWindow, autoCompactAt } = reported;
  return {
    usedTokens: tokens,
    windowTokens: contextWindow,
    share: contextWindow > 0 ? clampShare(tokens / contextWindow) : 0,
    autoCompactAt:
      typeof autoCompactAt === "number" ? autoCompactAt / contextWindow : autoCompactAt,
    compacting: compactionRunning(state),
  };
}

const sameReading = (a: ContextReading | undefined, b: ContextReading | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.usedTokens === b.usedTokens &&
    a.windowTokens === b.windowTokens &&
    a.autoCompactAt === b.autoCompactAt &&
    a.compacting === b.compacting);

/**
 * `readContext` of `state` as a memo whose value changes only with a figure: a state update that
 * leaves them all as they were (a streamed delta) keeps the reading, so nothing shown re-derives.
 */
export function createContextReading(
  state: Accessor<HelmState>,
): Accessor<ContextReading | undefined> {
  return createMemo(() => readContext(state()), { equals: sameReading });
}

function clampShare(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

/**
 * Whether a compaction runs: Pi is up and its newest compaction notice is a start. Folds the
 * notices oldest first, each compaction notice replacing the answer; a Pi that ended took its
 * compaction with it, so a start before a `session-ended` says nothing of the Pi that runs now.
 */
export function compactionRunning(state: Pick<HelmState, "connection" | "notices">): boolean {
  if (state.connection === "ended") return false;
  return state.notices.reduce(
    (running, notice) =>
      notice.kind === "compaction"
        ? notice.outcome === "started"
        : notice.kind === "session-ended"
          ? false
          : running,
    false,
  );
}

export type ContextMeterLevel = "quiet" | "normal" | "warning" | "danger";

/** Below this share the ring is as muted as the toolbar's other icons. */
const NORMAL_FROM = 0.45;
/**
 * How far before the compaction point the warning starts: 8 points, 16K tokens of a 200K window,
 * which leaves a few exchanges to compact by hand or finish the step first.
 */
const WARNING_LEAD = 0.08;
/**
 * The point to measure against when Pi's own is not known (`off`, `unknown`); with `off` the
 * danger tone starts there. A little short of full, so the danger shows before a request fails.
 */
const ASSUMED_LIMIT = 0.92;
/**
 * Slack when comparing shares: `0.92 - 0.08` is `0.8400000000000001` in floating point, so 168K
 * of 200K would miss the warning without it. Far below one token's share.
 */
const SLACK = 1e-9;

/**
 * The share at which each tone starts for a compaction point, loudest first. Danger exists only
 * when nothing compacts the chat; a tone that cannot occur starts at infinity.
 */
function toneStarts(
  autoCompactAt: ContextReading["autoCompactAt"],
): readonly (readonly [ContextMeterLevel, number])[] {
  const limit = typeof autoCompactAt === "number" ? autoCompactAt : ASSUMED_LIMIT;
  return [
    ["danger", autoCompactAt === "off" ? ASSUMED_LIMIT : Number.POSITIVE_INFINITY],
    ["warning", limit - WARNING_LEAD],
    ["normal", NORMAL_FROM],
  ];
}

/** The ring's tone: the loudest one whose start the used share reached (a boundary counts as reached). */
export function ringLevel(reading: ContextReading): ContextMeterLevel {
  const reached = toneStarts(reading.autoCompactAt).find(
    ([, start]) => reading.share + SLACK >= start,
  );
  return reached === undefined ? "quiet" : reached[0];
}

const WHOLE_PERCENT = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 0 });
const SHORT_COUNT = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** The ring's words: its accessible name, the popover's percent, token line and compaction note. */
export interface ContextWords {
  /** "Context 84% full", or "Compacting context" while Pi compacts. */
  readonly name: string;
  /** The used share as a whole percent: 0.206 is "21%". */
  readonly percent: string;
  /** Used / window tokens in compact form: "41.2K / 200K tokens". */
  readonly tokens: string;
  readonly note: string;
}

export function contextWords(reading: ContextReading): ContextWords {
  const percent = WHOLE_PERCENT.format(reading.share);
  const point = reading.autoCompactAt;
  return {
    name: reading.compacting ? "Compacting context" : `Context ${percent} full`,
    percent,
    tokens: `${SHORT_COUNT.format(reading.usedTokens)} / ${SHORT_COUNT.format(reading.windowTokens)} tokens`,
    note:
      point === "off"
        ? "Nothing compacts this chat automatically."
        : point === "unknown"
          ? "Pi's compaction settings could not be read, so when it compacts this chat is unknown."
          : `Pi compacts this chat automatically at ${WHOLE_PERCENT.format(point)}.`,
  };
}

/**
 * Why Compact now is held, or null when it may run. Pi's `compact` aborts a running turn first, so
 * it waits for that turn (Pi's or the classifier's) to end.
 */
export function compactHeldBy(state: HelmState, reading: ContextReading): string | null {
  if (reading.compacting) return "Pi is compacting this chat.";
  const turnRuns = state.connection === "running" || state.classifierTurn !== null;
  return turnRuns ? "Compacting would stop the running turn. Wait for it to finish." : null;
}
