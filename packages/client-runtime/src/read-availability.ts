/**
 * The fallback a component boundary shows for a managed read the server could not be reached for
 * (`isUnavailableReadFailure`): "Could not load." and a Retry button, in place of the code-fault
 * fallback. A retry marks every Router query stale and resets every such fallback shown, so each
 * component reads again. Retry runs one, as does the window's `online` event, and a timer while any
 * is shown or a read an app's own `Errored` caught is in the outage (`setCaughtUnavailableReads`):
 * first after 2 s, then twice as long after each retry that still finds one, up to 30 s. The
 * revalidation alone reads a caught read again, and its `Errored` shows the answer; one it does
 * not read again leaves at the next tick. A fallback stays registered until it leaves the page, so
 * one whose retried read still waits is retried again. A retry or tick that finds neither ends the
 * outage (`currentOutage`) and reports the reads healed, so the page's notice about them can clear.
 */
import { FALLBACK_BUTTON_STYLE, FALLBACK_INLINE_STYLE } from "./fallback-style";

/** The automatic retry's waits, in order; the last repeats. */
export const UNAVAILABLE_READ_RETRY_MS = [2_000, 4_000, 8_000, 16_000, 30_000] as const;

let refreshReads: () => void = () => {};
let healed: () => void = () => {};
/** The unreachable reads no Karst fallback shows (an app's own `Errored` caught them). */
let caught: { readonly failing: () => boolean; readonly retried: () => void } = {
  failing: () => false,
  retried: () => {},
};

/** Installs what a retry runs before the resets: Router's revalidation of every query. */
export function setUnavailableReadRefresh(refresh: () => void): void {
  refreshReads = refresh;
}

/** Installs what runs once a retry left no unavailable read shown (the page's notice heal). */
export function setUnavailableReadsHealed(onHealed: () => void): void {
  healed = onHealed;
}

/**
 * Installs the unreachable reads an app's own `Errored` caught: whether any is still in the outage,
 * and the note that a retry ran.
 */
export function setCaughtUnavailableReads(reads: typeof caught): void {
  caught = reads;
}

/** The reset of each unavailable-read fallback shown, with its component's declaration. */
const shown = new Map<() => void, string>();
/** Counts the ends of outages: a read reported in an earlier outage is reported again. */
let outage = 0;

/** The current outage's number: it changes each time the reads heal. */
export function currentOutage(): number {
  return outage;
}

/** Whether any unavailable-read fallback is on the page. */
export function anyUnavailableFallbackShown(): boolean {
  return shown.size !== 0;
}

/** Whether an unavailable-read fallback of `declaration` is on the page. */
export function unavailableFallbackShown(declaration: string): boolean {
  for (const shownFor of shown.values()) if (shownFor === declaration) return true;
  return false;
}

/** A read the server could not be reached for still fails: a fallback shows it, or an app's own. */
function failing(): boolean {
  return shown.size !== 0 || caught.failing();
}

/** No unreachable read fails: the outage ended. */
function endOutage(): void {
  attempt = 0;
  outage += 1;
  healed();
}
let timer: ReturnType<typeof setTimeout> | undefined;
/** The next automatic wait's index in `UNAVAILABLE_READ_RETRY_MS`. */
let attempt = 0;
let listening = false;

function schedule(): void {
  if (timer !== undefined) return;
  const wait = UNAVAILABLE_READ_RETRY_MS[Math.min(attempt, UNAVAILABLE_READ_RETRY_MS.length - 1)];
  attempt += 1;
  timer = setTimeout(tick, wait);
}

function tick(): void {
  timer = undefined;
  if (!failing()) {
    endOutage();
    return;
  }
  // Offline: the `online` event retries.
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  retry();
}

function retry(): void {
  if (!failing()) return;
  refreshReads();
  caught.retried();
  // A reset whose read answers removes its fallback (`dispose`); one that fails again or still
  // waits keeps it, and the next tick retries it.
  for (const reset of [...shown.keys()]) reset();
  schedule();
}

/** Retries every unavailable read shown now and starts the automatic waits again. */
export function retryUnavailableReads(): void {
  clearTimeout(timer);
  timer = undefined;
  attempt = 0;
  // Failed reads that left the page while offline, when no tick ran: the outage ended.
  if (!failing()) endOutage();
  else retry();
}

/** The window's `online` event retries; the automatic waits start unless one is pending. */
function arm(): void {
  if (!listening && typeof window !== "undefined") {
    window.addEventListener("online", retryUnavailableReads);
    listening = true;
  }
  schedule();
}

/** A managed read failed unreachable under an app's own `Errored`: the automatic retry covers it. */
export function caughtUnavailableRead(): void {
  arm();
}

/** Forgets every fallback shown and the pending wait: a test's document ends. */
export function resetUnavailableReadsForTest(): void {
  clearTimeout(timer);
  timer = undefined;
  attempt = 0;
  shown.clear();
}

/**
 * The fallback for `declaration`'s boundary, whose `reset` renders the component again. `dispose`
 * runs when the fallback leaves the page.
 */
export function unavailableReadFallback(
  declaration: string,
  reset: () => void,
): { readonly element: HTMLElement; readonly dispose: () => void } {
  const element = document.createElement("span");
  element.setAttribute("data-read-unavailable", declaration);
  element.setAttribute("role", "alert");
  element.style.cssText = FALLBACK_INLINE_STYLE;
  element.append("Could not load. ");
  const button = document.createElement("button");
  button.type = "button";
  button.style.cssText = FALLBACK_BUTTON_STYLE;
  button.textContent = "Retry";
  button.addEventListener("click", retryUnavailableReads);
  element.append(button);
  shown.set(reset, declaration);
  arm();
  return { element, dispose: () => shown.delete(reset) };
}
