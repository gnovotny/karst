// What each launcher screen says and offers. A failure screen (`failed`, `stopped`, `reset-failed`)
// is classed by its diagnostic's cause, which decides its plain title and message and which action
// comes first: a refusal of the stored project repeats on every start, so it offers Download backup and
// Start fresh, never Restart. The view draws the answer; this file holds no DOM.

import type { PageDiagnostic } from "../codes.js";
import type { LifecycleState } from "../lifecycle.js";

/** What a failure screen's diagnostic says about the next start. */
export type LauncherCause =
  /** This release cannot open what the browser stores: every start refuses again. */
  | "stored-data"
  | "storage-full"
  /** A store, lock or lease is still held, by another tab or a closing runtime. */
  | "busy"
  | "site-updated"
  /** The old runtime could not be closed: only a reload ends it. */
  | "stuck"
  | "crashing"
  | "unknown";

/**
 * `restart` Try again · `backup` Download backup · `reset` Start fresh (after its confirmation) ·
 * `reload` the page · `use-here` take the runtime from another tab · `switch` and `keep` answer
 * the `switching` screen.
 */
export type LauncherAction =
  | "restart"
  | "backup"
  | "reset"
  | "reload"
  | "use-here"
  | "switch"
  | "keep";

export interface LauncherScreen {
  readonly cause?: LauncherCause;
  readonly title: string;
  readonly message: string;
  /** A second line under the message. */
  readonly note?: string;
  readonly primary?: LauncherAction;
  readonly secondary: readonly LauncherAction[];
  /** The diagnostic's coded message goes under Details (not a stop's: only its cause goes there). */
  readonly details: boolean;
  /** Button labels this screen names otherwise than the view's. */
  readonly labels?: Readonly<Partial<Record<LauncherAction, string>>>;
}

const STORED_DATA_CODES = new Set([
  "KST_HISTORY_LOCATION_NOT_EMPTY",
  "KST_HISTORY_INTEGRITY_FAILED",
  "KST_SQLITE_FILE_REFUSED",
]);
const STORED_DATA_REASONS = new Set(["starter-unoffered", "starter-record-unreadable"]);
const BUSY_CODES = new Set([
  "KST_BROWSER_RUNTIME_DATABASE_LOCKED",
  "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT",
  "KST_MUTATION_LEASE_UNAVAILABLE",
]);

const reasonOf = (diagnostic: PageDiagnostic | undefined): unknown =>
  diagnostic?.repair?.params.reason;

/** The cause of a failure's diagnostic: its code, and for a shared code its `reason`. */
export function failureCause(diagnostic: PageDiagnostic | undefined): LauncherCause {
  const code = diagnostic?.code;
  if (code === undefined) return "unknown";
  if (STORED_DATA_CODES.has(code)) return "stored-data";
  if (
    code === "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" &&
    STORED_DATA_REASONS.has(String(reasonOf(diagnostic)))
  )
    return "stored-data";
  if (code === "KST_BROWSER_STORAGE_QUOTA_EXCEEDED") return "storage-full";
  // A folder another runtime holds is busy; one that cannot be opened (its journal is unreadable)
  // is refused again on every start.
  if (code === "KST_STORAGE_FOLDER_UNAVAILABLE") {
    const reason = reasonOf(diagnostic);
    return reason === "held" ? "busy" : reason === "unavailable" ? "stored-data" : "unknown";
  }
  if (BUSY_CODES.has(code)) return "busy";
  return "unknown";
}

/** A stopped runtime's cause: its reason, and for a failed automatic restart that restart's cause. */
function stoppedCause(state: LifecycleState): LauncherCause {
  switch (reasonOf(state.diagnostic)) {
    case "site-updated":
      return "site-updated";
    case "teardown-failed":
      return "stuck";
    case "repeated-exit":
      return "crashing";
    default:
      return failureCause(state.cause);
  }
}

const TITLES: Readonly<Record<LauncherCause, string>> = Object.freeze({
  "stored-data": "This version of Karst can't open your project",
  "storage-full": "Your browser is out of storage space",
  busy: "The project's files are still in use",
  "site-updated": "Karst was updated",
  stuck: "The project couldn't be closed",
  crashing: "The project keeps stopping",
  unknown: "The project couldn't start",
});

const MESSAGES: Readonly<Record<LauncherCause, string>> = Object.freeze({
  "stored-data":
    "This browser still holds your project, but this version of Karst can't open it. Download a backup to keep it before you start fresh.",
  "storage-full":
    "Free some browser storage, then try again. A backup downloads to your computer without using browser storage.",
  busy: "Another Karst tab, or a runtime that is still closing, holds the project's files. Close other Karst tabs, then try again.",
  "site-updated": "This page is out of date. Reload to start the project on the new version.",
  stuck: "Reload the page to start it again.",
  crashing: "It stopped unexpectedly twice within 10 minutes and was not restarted again.",
  unknown: "Something went wrong while starting it. Details names the cause.",
});

function failureMessage(cause: LauncherCause, diagnostic: PageDiagnostic | undefined): string {
  const params = diagnostic?.repair?.params;
  if (
    diagnostic?.code === "KST_HISTORY_LOCATION_NOT_EMPTY" &&
    params?.reason === "user-version" &&
    Number.isSafeInteger(params.found) &&
    Number.isSafeInteger(params.expected)
  ) {
    return (
      `Karst was updated and reads project history format ${String(params.expected)}; yours is ` +
      `format ${String(params.found)}. Your project is still stored in this browser: download a ` +
      "backup to keep it before you start fresh."
    );
  }
  return MESSAGES[cause];
}

/** The actions of a failure's cause, the first one primary. */
function causeActions(cause: LauncherCause, repeated: boolean): readonly LauncherAction[] {
  switch (cause) {
    case "stored-data":
      // Start fresh keeps no copy, so the safe action leads.
      return ["backup", "reset"];
    case "site-updated":
    case "stuck":
      return ["reload"];
    default:
      // Try again ended on the same code: the cause repeats, so Start fresh comes first.
      return repeated ? ["reset", "restart", "backup"] : ["restart", "backup", "reset"];
  }
}

function failure(
  cause: LauncherCause,
  diagnostic: PageDiagnostic | undefined,
  repeated: boolean,
  title = TITLES[cause],
  details = true,
  message = failureMessage(cause, diagnostic),
): LauncherScreen {
  const [primary, ...secondary] = causeActions(cause, repeated);
  return Object.freeze({
    cause,
    title,
    message: repeated ? `${message} This happened again.` : message,
    primary,
    secondary,
    details,
  });
}

const plain = (title: string, message: string, primary?: LauncherAction): LauncherScreen =>
  Object.freeze({ title, message, primary, secondary: [], details: false });

/** What `state`'s screen says and offers. */
export function launcherScreen(state: LifecycleState): LauncherScreen {
  const repeated = state.repeated === true;
  switch (state.screen) {
    case "failed":
      return failure(failureCause(state.diagnostic), state.diagnostic, repeated);
    case "stopped": {
      const cause = stoppedCause(state);
      const restartFailed = reasonOf(state.diagnostic) === "restart-failed";
      const diagnostic = restartFailed ? state.cause : state.diagnostic;
      // An unclassed stop speaks about the stop, not about a start.
      const unknownStop = restartFailed && cause === "unknown";
      return failure(
        cause,
        diagnostic,
        repeated,
        unknownStop ? "The project stopped" : TITLES[cause],
        // A stop's own coded line names no cause; the exit that caused it goes under Details.
        false,
        unknownStop
          ? "The project stopped unexpectedly. Details names the cause."
          : failureMessage(cause, diagnostic),
      );
    }
    case "reset-failed":
      return Object.freeze<LauncherScreen>({
        title: "Reset didn't finish",
        message:
          "Part of the project may already be deleted. Finish the reset, or download a backup of what is left.",
        primary: "reset",
        secondary: ["backup"],
        details: true,
        labels: { reset: "Finish reset" },
      });
    case "choosing":
      return plain("Choose a starter", "");
    case "switching":
      // Switch deletes the project at once: the screen is its confirmation, so Download backup stands beside it.
      return Object.freeze<LauncherScreen>({
        title: `Switch to ${state.starter?.title ?? "another starter"}?`,
        message: state.starter?.description ?? "",
        note: "This deletes your current project. Download a backup to keep it.",
        primary: "switch",
        secondary: ["keep", "backup"],
        details: false,
      });
    case "other-tab":
      return plain(
        "Open in another tab",
        "Already running in another tab of this browser.",
        "use-here",
      );
    case "moved":
      return plain("Moved to another tab", "Now running in another tab.", "use-here");
    case "waiting":
      return plain("", "Moving to this tab");
    case "resetting":
      return plain("", "Resetting");
    case "backing-up":
      return plain("", "Backing up");
    case "starting":
      return plain("", "Loading the runtime.");
    case "running":
      return plain("", "");
  }
}

/** What Start fresh asks before it runs. */
export interface StartFreshConfirmation {
  readonly title: string;
  readonly message: string;
  readonly confirm: string;
}

/** Start fresh's confirmation on `state`'s screen. Reset saves nothing: Download backup keeps a copy. */
export function startFreshConfirmation(state: LifecycleState): StartFreshConfirmation {
  if (state.screen === "reset-failed")
    return Object.freeze({
      title: "Finish the reset?",
      message:
        "This deletes what is left of the project and starts it fresh. The deleted data cannot be " +
        "recovered. To keep a copy, use Download full backup first.",
      confirm: "Finish reset",
    });
  return Object.freeze({
    title: "Start fresh?",
    message:
      "This replaces your project with a fresh starter. Your current project is deleted and " +
      "cannot be recovered. To keep a copy, use Download full backup first.",
    confirm: "Start fresh",
  });
}
