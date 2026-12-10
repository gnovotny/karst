// The footer status's text: the link to the service and the session starting. A running turn, Pi's or
// the classifier's, shows in its turn's card and live line instead
// (`docs/specs/helm.md#panel-and-composer`), since upstream keeps one live indicator
// (EmDash Build `test/build-details-ui.test.tsx:2525`).

import type { HelmBindingView } from "./use-helm";

/** The status text, or null when the status is empty. */
export function linkStatusText(view: Pick<HelmBindingView, "link" | "state">): string | null {
  switch (view.link) {
    case "idle":
      return null;
    case "connecting":
      return "Connecting…";
    case "open":
      break;
    case "retrying":
      return "Reconnecting…";
    case "closed":
      return "Disconnected";
  }
  return view.state.connection === "starting" ? "Starting…" : null;
}

/** A retry's cause for assistive technology: what happened in plain words, then the raw cause. */
export function linkFailureText(cause: string): string {
  return `The connection to the service failed (${cause}).`;
}

/** The footer status line: its text, whether the link is closed (else busy), and a retry's cause. */
export interface LinkLine {
  readonly text: string;
  readonly closed: boolean;
  readonly failure: string | null;
}

export function linkLine(
  view: Pick<HelmBindingView, "link" | "linkFailure" | "state">,
): LinkLine | null {
  const text = linkStatusText(view);
  if (text === null) return null;
  return {
    text,
    closed: view.link === "closed",
    failure: view.link === "retrying" ? view.linkFailure : null,
  };
}

/** How long a busy line shows before another busy line replaces it. */
export const MIN_STATUS_MS = 300;

export interface PacerClock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const CLOCK: PacerClock = {
  now: () => performance.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Paces the line as the browser launcher paces its progress lines (`createStatusDisplay`,
 * `packages/browser-runtime/web/status-display.js`, which the launcher serves as a plain file and
 * so cannot share): one busy line replaces another at most every `MIN_STATUS_MS`, so fast stages do
 * not flicker. A line that arrives sooner waits only for the remainder and is replaced by any
 * later one; an empty status or Disconnected shows at once.
 */
export function createLinkLinePacer(
  initial: LinkLine | null,
  show: (line: LinkLine | null) => void,
  clock: PacerClock = CLOCK,
): { update(line: LinkLine | null): void; dispose(): void } {
  let shown = initial;
  let shownAt = clock.now();
  let pending: LinkLine | null = null;
  let timer: unknown;
  const busy = (line: LinkLine | null): boolean => line !== null && !line.closed;
  const display = (line: LinkLine | null): void => {
    if (shown?.text !== line?.text) shownAt = clock.now();
    shown = line;
    show(line);
  };
  const stop = (): void => {
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
  };
  return {
    update(line) {
      const wait =
        busy(shown) && busy(line) && shown?.text !== line?.text
          ? MIN_STATUS_MS - (clock.now() - shownAt)
          : 0;
      if (wait > 0) {
        pending = line;
        timer ??= clock.setTimeout(() => {
          timer = undefined;
          display(pending);
        }, wait);
        return;
      }
      stop();
      display(line);
    },
    dispose: stop,
  };
}
