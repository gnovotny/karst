// The History tab's Status text: the header summary and the Latest, Showing and Running rows, from
// the history status and what this browser installed. A revision reads as its handle, `#7 a49aeaf`
// (`shortRevisionId` at the status's `shortLength`); build versions stay in Copy details. A
// revision row's acceptance time reads as `revisionTime` gives it.

import {
  shortRevisionId,
  type BrowserHistoryStatusV1,
} from "@karst/authoring-surface/project-history-browser";

/** What this browser runs: the shell's installation phase and the running build version. */
export interface HistoryInstallation {
  readonly phase: string;
  readonly versionId: string | null;
}

/** The revision this browser's build was last seen serving, by its build version. */
export interface BrowserRevision {
  readonly versionId: string;
  readonly sequence: number;
}

/** A revision as a person reads it: `#7 a49aeaf`. */
export function revisionHandle(sequence: number, revisionId: string, shortLength: number): string {
  return `#${sequence} ${shortRevisionId(revisionId, shortLength)}`;
}

/** A revision row's acceptance time: `text` on the row, `title` on hover. */
export interface RevisionTime {
  readonly text: string;
  readonly title: string;
}

/** One formatter per time zone (`""`: the browser's own), built on its first row. */
const timeFormats = new Map<string, Intl.DateTimeFormat>();
function timeFormat(timeZone: string | undefined): Intl.DateTimeFormat {
  let format = timeFormats.get(timeZone ?? "");
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-GB", {
      ...(timeZone === undefined ? {} : { timeZone }),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    timeFormats.set(timeZone ?? "", format);
  }
  return format;
}

/**
 * When a revision was accepted: the time of day (`13:12`) if `acceptedAt` falls on `now`'s day,
 * else the date (`2026-11-29`); the title holds both and the seconds. Days and times are in
 * `timeZone`, the browser's own when absent.
 */
export function revisionTime(acceptedAt: number, now: number, timeZone?: string): RevisionTime {
  const format = timeFormat(timeZone);
  const parts = (at: number) => {
    const part: Record<string, string> = {};
    for (const { type, value } of format.formatToParts(at)) part[type] = value;
    return {
      date: `${part.year}-${part.month}-${part.day}`,
      time: `${part.hour}:${part.minute}`,
      seconds: part.second,
    };
  };
  const accepted = parts(acceptedAt);
  return {
    text: accepted.date === parts(now).date ? accepted.time : accepted.date,
    title: `${accepted.date} ${accepted.time}:${accepted.seconds}`,
  };
}

/**
 * The revision this browser runs: the served or active revision with its build version, else the
 * one last seen with it (a build kept while the server moved on), else none known.
 */
export function nextBrowserRevision(
  previous: BrowserRevision | null,
  status: BrowserHistoryStatusV1,
  installed: HistoryInstallation,
): BrowserRevision | null {
  const versionId = installed.versionId;
  if (versionId === null) return null;
  for (const running of [status.served, status.active]) {
    if (running?.versionId === versionId) return { versionId, sequence: running.sequence };
  }
  return previous?.versionId === versionId ? previous : null;
}

/** The Status header: what Latest, a historical view or a held start says first. */
export function historyStatusSummary(
  status: BrowserHistoryStatusV1,
  viewSequence: number | null,
): string {
  if (status.activation?.kind === "held") return `Start held: ${status.activation.reason}`;
  if (status.selection.mode === "historical")
    return `Viewing ${viewSequence === null ? "a revision" : `#${viewSequence}`} · authoring paused`;
  return status.latestSequence === null ? "No revisions yet" : `Latest · #${status.latestSequence}`;
}

/**
 * A revision as a line shows it: `prefix`, then the short hash of `revisionId` (the tab's copyable
 * hash; none when null), then `suffix`. `#3 3a49aea, via milestone Onboarding`.
 */
export interface RevisionText {
  readonly prefix: string;
  readonly revisionId: string | null;
  readonly suffix: string;
}

/** `text` as plain text, the short hash cut to `shortLength`. */
export function revisionTextString(text: RevisionText, shortLength: number): string {
  const hash = text.revisionId === null ? "" : shortRevisionId(text.revisionId, shortLength);
  return `${text.prefix}${hash}${text.suffix}`;
}

/** The Latest and Showing rows. */
export interface HistoryViewRows {
  readonly latest: RevisionText;
  readonly showing: RevisionText;
}

/** The Latest and Showing rows; a historical view's `#N` once `viewSequence` is read. */
export function historyViewRows(
  status: BrowserHistoryStatusV1,
  viewSequence: number | null,
): HistoryViewRows {
  const latest: RevisionText =
    status.latest === null || status.latestSequence === null
      ? { prefix: "None", revisionId: null, suffix: "" }
      : {
          prefix: `#${status.latestSequence} `,
          revisionId: status.latest.acceptedRevisionId,
          suffix: "",
        };
  const choice = status.selection;
  const showing: RevisionText =
    choice.mode === "historical"
      ? {
          prefix: viewSequence === null ? "" : `#${viewSequence} `,
          revisionId: choice.target.acceptedRevisionId,
          suffix:
            choice.origin.kind === "milestone"
              ? `, via milestone ${choice.origin.milestoneTitle}`
              : "",
        }
      : { prefix: "Latest", revisionId: null, suffix: "" };
  return { latest, showing };
}

/** The historical view bar's meta: the shown revision and the milestone it was chosen through. */
export function historyViewMeta(
  status: BrowserHistoryStatusV1,
  viewSequence: number | null,
): RevisionText | null {
  const choice = status.selection;
  if (choice.mode !== "historical") return null;
  return {
    prefix: viewSequence === null ? "" : `#${viewSequence} `,
    revisionId: choice.target.acceptedRevisionId,
    suffix: choice.origin.kind === "milestone" ? ` · ${choice.origin.milestoneTitle}` : "",
  };
}

/**
 * The Running row's text: `together` while the server and this browser run the same revision,
 * else null, and the Server and This browser rows show `server` and `browser`.
 */
export interface HistoryRunning {
  readonly together: string | null;
  readonly server: string;
  readonly browser: string;
}

/**
 * The Running row: one line while the server and this browser run the same revision, else a
 * Server and a This browser line. The server's line names the pages it serves when its
 * application and its served pages differ. This browser's revision is the one whose build it
 * runs in `status`, else `remembered` (the last revision seen with that build).
 */
export function historyRunning(
  status: BrowserHistoryStatusV1,
  installed: HistoryInstallation,
  remembered: BrowserRevision | null,
): HistoryRunning {
  const { active, served } = status;
  const browserSequence =
    installed.phase === "active"
      ? (nextBrowserRevision(remembered, status, installed)?.sequence ?? null)
      : null;
  const together =
    active !== null &&
    served !== null &&
    active.sequence === served.sequence &&
    browserSequence === served.sequence
      ? `#${active.sequence} on server and this browser`
      : null;
  const server =
    active === null
      ? served === null
        ? "Not running"
        : `Pages #${served.sequence}, application not running`
      : served === null || served.sequence === active.sequence
        ? `#${active.sequence}`
        : `#${active.sequence}, pages #${served.sequence}`;
  let browser: string;
  if (installed.phase !== "active") browser = installed.phase;
  else if (browserSequence === null)
    browser = served === null ? "Running" : "Older build, reload pending";
  else if (served !== null && browserSequence !== served.sequence)
    browser = `#${browserSequence}, reload pending`;
  else browser = `#${browserSequence}`;
  return { together, server, browser };
}
