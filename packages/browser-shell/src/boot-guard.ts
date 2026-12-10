/**
 * Out-of-module boot guard. Zero imports, no inline script, no top-level await
 * (`script-src 'self'`). Loaded before the shell so eval-time failures (#433)
 * still surface. Silence is only the absence of a failure; stands down when the
 * shell reports settled (`ok` or a coded refusal).
 */

/** The `<main>` the served document paints its pre-boot placeholder into. */
const MOUNT_ID = "host-root";

/**
 * How long the shell gets before the guard calls it dead. The shell's own work
 * is three same-origin asset fetches and a render; on a loopback host that is
 * milliseconds. Ten seconds is long enough that a slow machine under CI
 * contention is never mistaken for a dead boot, and short enough that a user
 * does not sit in front of a lie.
 */
const BOOT_WATCHDOG_MS = 10_000;

/**
 * The global the shell sets to stand the guard down. Named on `window` rather
 * than passed, because the two modules share no import edge by construction.
 */
const SETTLED_FLAG = "__karstBootSettled";

declare global {
  interface Window {
    __karstBootSettled?: boolean;
  }
}

interface CapturedFailure {
  readonly kind: "error" | "unhandledrejection";
  readonly detail: string;
}

const captured: CapturedFailure[] = [];

function describe(value: unknown): string {
  if (value instanceof Error) {
    return value.message === "" ? value.name : `${value.name}: ${value.message}`;
  }
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * The coded refusal, in the shape `entry.ts` paints for its own diagnostics so
 * the two are indistinguishable to a reader, a test, or an accessibility tree.
 */
function surface(detail: string): void {
  const alert = document.createElement("pre");
  alert.setAttribute("role", "alert");
  alert.textContent = `The served shell never started: ${detail}`;
  const mount = document.getElementById(MOUNT_ID) ?? document.body;
  mount.replaceChildren(alert);
}

function settled(): boolean {
  return (globalThis as { __karstBootSettled?: boolean })[SETTLED_FLAG] === true;
}

/**
 * INSTALL ONLY WHERE THERE IS A DOCUMENT TO PAINT INTO.
 *
 * This looks like defensive noise and is not. A module whose entire job is to
 * survive the shell's evaluation failure must not have an evaluation failure of
 * its own — and it is evaluated outside a browser for real reasons: the
 * production publication worker imports the served module graph into node with
 * only `document` shimmed, and package suites import this file directly. A bare
 * `window.addEventListener` at module scope would throw `window is not defined`
 * there, which is the exact failure class this file exists to report.
 *
 * Outside a browser the guard is simply absent — nothing to watch, nothing to
 * paint, and no pretence otherwise.
 */
const view: (Window & typeof globalThis) | undefined =
  typeof window === "undefined" ? undefined : window;

if (view !== undefined && typeof view.document !== "undefined") {
  view.addEventListener("error", (event) => {
    // Resource load errors (a 404 on an asset) do not carry an `error` value and
    // are the shell's own business to report; only script/evaluation failures
    // reach here with one.
    if (event.error === undefined || event.error === null) return;
    captured.push({ kind: "error", detail: describe(event.error) });
  });

  view.addEventListener("unhandledrejection", (event) => {
    captured.push({ kind: "unhandledrejection", detail: describe(event.reason) });
  });

  view.setTimeout(() => {
    if (settled()) return;
    const mount = view.document.getElementById(MOUNT_ID);
    // A mount the shell has already written into is a boot that got somewhere,
    // even if it never announced itself; do not overwrite what a user can read.
    if (mount !== null && mount.childElementCount > 0) return;
    const detail =
      captured.length === 0
        ? "the shell module produced no error and never signalled that it had started; the module graph did not finish evaluating"
        : captured.map((failure) => `${failure.kind}: ${failure.detail}`).join(" · ");
    surface(detail);
  }, BOOT_WATCHDOG_MS);
}

export {};
