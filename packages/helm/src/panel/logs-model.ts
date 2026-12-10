// What the Logs tab holds: a bounded run of parsed rows, the cursor of its next read, and what the
// last answer means for reading on. Rows keep their identity across reads, so a list keyed by
// reference renders only what is new. The filter picks rows out of the model, not the DOM: the
// list renders only the rows near its view.
//
// Example: `2026-11-16 13:15:27 ⚠ delivery: retrying` is a `warn` row (the activity log writes the
// terminal's symbol after its stamp); the `==== karst start …` marker, and a line from before the
// log carried symbols, have no level and pass every level filter.
import type { ProjectLogsReadV1 } from "../project-logs-protocol";
import { ANSI_RESET, parseAnsi, type AnsiSpan, type AnsiStyle } from "./logs-ansi";
import type { LogsReply } from "./logs-channel";

/** A reply is at most 256 KiB, so these keep several replies. */
export const LOGS_MAX_ROWS = 2_000;
export const LOGS_MAX_CHARS = 2 * 1024 * 1024;

/** A line's level, from its symbol: `⨯` error, `⚠` warn, `○` and `✓` info. */
export type LogLevel = "error" | "warn" | "info";
export const LOG_LEVELS: readonly LogLevel[] = Object.freeze(["error", "warn", "info"]);

export interface LogRow {
  readonly spans: readonly AnsiSpan[];
  /** The row stands for lines this view skipped, and is not a line of the log. */
  readonly skipped: boolean;
  readonly chars: number;
  /** None for a line without a symbol and for the skipped row. */
  readonly level?: LogLevel;
}

/** The character after a line's stamp: one of these symbols, when the line has a level. */
const STAMPED = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} (.) /u;
const LEVEL_OF_SYMBOL: ReadonlyMap<string, LogLevel> = new Map([
  ["⨯", "error"],
  ["⚠", "warn"],
  ["○", "info"],
  ["✓", "info"],
]);

/** The level an activity log line's symbol names, or undefined. */
export function logLineLevel(line: string): LogLevel | undefined {
  const symbol = STAMPED.exec(line)?.[1];
  return symbol === undefined ? undefined : LEVEL_OF_SYMBOL.get(symbol);
}

export interface LogsFilter {
  /** Matched case-insensitively anywhere in a row's text; blank matches all. */
  readonly text: string;
  /** The levels shown; none shows all. */
  readonly levels: readonly LogLevel[];
}

export const NO_LOGS_FILTER: LogsFilter = Object.freeze({ text: "", levels: [] });

// Each row's text in lower case, made once: a row never changes, and the filter runs again on each
// keystroke and each read.
const lowered = new WeakMap<LogRow, string>();
function loweredText(row: LogRow): string {
  let text = lowered.get(row);
  if (text === undefined) {
    text = row.spans
      .map((span) => span.text)
      .join("")
      .toLowerCase();
    lowered.set(row, text);
  }
  return text;
}

/**
 * The rows `filter` shows, in order; `rows` itself when it filters nothing. A row without a level
 * passes the level filter, and the skipped row passes both: it marks where lines are missing.
 */
export function filterLogRows(rows: readonly LogRow[], filter: LogsFilter): readonly LogRow[] {
  const query = filter.text.trim() === "" ? "" : filter.text.toLowerCase();
  const levels = filter.levels;
  if (query === "" && levels.length === 0) return rows;
  return rows.filter(
    (row) =>
      row.skipped ||
      ((row.level === undefined || levels.length === 0 || levels.includes(row.level)) &&
        (query === "" || loweredText(row).includes(query))),
  );
}

const lineCount = (rows: readonly LogRow[]): number =>
  rows.reduce((count, row) => (row.skipped ? count : count + 1), 0);

/**
 * The filter's result for the status line, "12 lines match" (the skipped row is no line); empty
 * when `shown` is `rows` itself, nothing filtering. It names no total, so it changes, and is
 * announced, only when the matches do: not on each read of a busy log.
 */
export function logsFilterStatus(rows: readonly LogRow[], shown: readonly LogRow[]): string {
  if (shown === rows) return "";
  const count = lineCount(shown);
  return count === 0
    ? "No lines match"
    : count === 1
      ? "1 line matches"
      : `${String(count)} lines match`;
}

export interface LogsView {
  readonly rows: readonly LogRow[];
  readonly chars: number;
  readonly cursor: number | undefined;
  readonly style: AnsiStyle;
  /** The last read's failure; rows already read stay. */
  readonly problem: string | undefined;
  /** Polling stops until the tab next shows: the service said no, and asking again changes nothing. */
  readonly stopped: boolean;
}

export const INITIAL_LOGS_VIEW: LogsView = Object.freeze({
  rows: [],
  chars: 0,
  cursor: undefined,
  style: ANSI_RESET,
  problem: undefined,
  stopped: false,
});

const SKIPPED_TEXT = "Earlier lines are not shown.";

function appendRead(view: LogsView, read: ProjectLogsReadV1): LogsView {
  const rows = [...view.rows];
  let chars = view.chars;
  // Skipped lines may have closed a colour this one opened, so its style ends at the gap.
  let style = read.truncated ? ANSI_RESET : view.style;
  if (read.truncated && rows.at(-1)?.skipped !== true) {
    rows.push({ spans: [{ text: SKIPPED_TEXT }], skipped: true, chars: SKIPPED_TEXT.length });
    chars += SKIPPED_TEXT.length;
  }
  for (const line of read.lines) {
    const parsed = parseAnsi(line, style);
    style = parsed.style;
    const level = logLineLevel(line);
    rows.push({
      spans: parsed.spans,
      skipped: false,
      chars: line.length,
      ...(level === undefined ? {} : { level }),
    });
    chars += line.length;
  }
  let drop = Math.max(0, rows.length - LOGS_MAX_ROWS);
  for (let at = 0; at < drop; at += 1) chars -= rows[at]!.chars;
  while (chars > LOGS_MAX_CHARS && drop < rows.length - 1) {
    chars -= rows[drop]!.chars;
    drop += 1;
  }
  return {
    rows: drop === 0 ? rows : rows.slice(drop),
    chars,
    cursor: read.cursor,
    style,
    problem: undefined,
    stopped: false,
  };
}

/** The view after one answer from the channel. */
export function logsAfterReply(view: LogsView, reply: LogsReply): LogsView {
  switch (reply.kind) {
    case "served":
      return appendRead(view, reply.value);
    case "refused":
      // FILE, COMMENT level: lines already read stay until a reload. The person read them while
      // allowed, and the route refuses anything newer.
      return {
        ...view,
        problem: `${reply.refusal.code} ${reply.refusal.message}`,
        stopped: true,
      };
    case "unavailable":
      return { ...view, problem: "This service keeps no log.", stopped: true };
    case "unknown":
      return { ...view, problem: reply.message };
  }
}
