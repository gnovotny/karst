// The catalog's date module: day arithmetic with a Monday week start, and the locale text record
// views show, shared by DatePicker, FilterBar and the composites (wave 5's calendar reuses it).
//
// The one boundary between calendar days and `Date`s. Kobalte's date components hold native local
// `Date`s; catalog date props are ISO day strings (`YYYY-MM-DD`) and stored date-only values are
// UTC midnight. Every conversion goes through the day's parts, so no value shifts a day in a time
// zone behind or ahead of UTC. `new Date("2026-10-23")` is UTC midnight, which is the previous
// local day west of Greenwich; nothing here parses a bare day with the `Date` constructor.

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/u;

function dayParts(day: string): readonly [number, number, number] | undefined {
  const match = ISO_DAY.exec(day);
  if (match === null) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function formatDay(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Local midnight of `day`, or undefined when `day` is not a real `YYYY-MM-DD` calendar day. */
export function isoDayToLocalDate(day: string): Date | undefined {
  const parts = dayParts(day);
  if (parts === undefined) return undefined;
  const [year, month, date] = parts;
  // setFullYear keeps years 0-99 literal; the (y, m, d) constructor maps them to 1900-1999.
  const local = new Date(2000, 0, 1);
  local.setFullYear(year, month - 1, date);
  if (local.getFullYear() !== year || local.getMonth() !== month - 1 || local.getDate() !== date)
    return undefined;
  return local;
}

/** The local calendar day of `date`. */
export function localDateToIsoDay(date: Date): string {
  return formatDay(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

/** UTC midnight of `day`, the stored form of a date-only value, or undefined when `day` is not a real day. */
export function isoDayToUtcDate(day: string): Date | undefined {
  const parts = dayParts(day);
  if (parts === undefined) return undefined;
  const [year, month, date] = parts;
  const utc = new Date(Date.UTC(2000, 0, 1));
  utc.setUTCFullYear(year, month - 1, date);
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== date)
    return undefined;
  return utc;
}

/** The UTC calendar day of `date`; a stored date-only value is UTC midnight of its day. */
export function utcDateToIsoDay(date: Date): string {
  return formatDay(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/**
 * The catalog formats dates as en-US. Kobalte would otherwise take the browser locale, and a
 * server-rendered field keeps the server's segment order after hydration while typing follows the
 * browser's, so the typed digits could land in the wrong segments. Shown dates use it too, so the
 * server and the browser print the same words.
 */
export const DATE_LOCALE = "en-US";

/** Weeks begin on Monday: the week's first day as a `Date#getDay()` index. */
export const WEEK_START = 1;

const DAY_MS = 86_400_000;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Short weekday names in week order, from WEEK_START: Mon to Sun. */
export const WEEKDAY_NAMES: readonly string[] = WEEKDAYS.map(
  (_, i) => WEEKDAYS[(WEEK_START + i) % 7]!,
);

function utcDay(day: string): Date {
  const date = isoDayToUtcDate(day);
  if (date === undefined) throw new RangeError(`Not a calendar day: ${day}`);
  return date;
}

/** ISO `day` moved by `days` calendar days. */
export function addDays(day: string, days: number): string {
  const date = utcDay(day);
  date.setUTCDate(date.getUTCDate() + days);
  return utcDateToIsoDay(date);
}

/** The first day of `day`'s week, which begins on WEEK_START. */
export const weekStart = (day: string): string =>
  addDays(day, -((utcDay(day).getUTCDay() - WEEK_START + 7) % 7));

/** The weeks of ISO days that cover `month` (`YYYY-MM`), each of seven days from WEEK_START. */
export function monthGrid(month: string): string[][] {
  const weeks: string[][] = [];
  for (let start = weekStart(`${month}-01`); start.startsWith(month) || weeks.length === 0;) {
    weeks.push(WEEKDAYS.map((_, i) => addDays(start, i)));
    start = addDays(start, 7);
  }
  return weeks;
}

/** The ISO day of an instant: in the viewer's zone, or in `timeZone`. Make one per grouping. */
export function dayReader(timeZone?: string): (value: Date) => string {
  if (timeZone === undefined) return localDateToIsoDay;
  const format = new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    timeZone,
  });
  return (value) => {
    const parts = Object.fromEntries(format.formatToParts(value).map((p) => [p.type, p.value]));
    return formatDay(Number(parts.year), Number(parts.month), Number(parts.day));
  };
}

/**
 * The calendar bucket of an instant: its day `YYYY-MM-DD`, the first day of its week, or its month
 * `YYYY-MM`, read by `day` (default: the viewer's zone). A date-only value is its own day in every
 * zone, as `dateText` and `shownDay` show it.
 */
export function calendarBucket(
  value: Date,
  bucket: "day" | "week" | "month",
  dateOnly: boolean,
  day: (value: Date) => string = localDateToIsoDay,
): string {
  const shown = dateOnly ? utcDateToIsoDay(value) : day(value);
  return bucket === "month" ? shown.slice(0, 7) : bucket === "week" ? weekStart(shown) : shown;
}

/** A calendar bucket's heading: "Oct 8, 2026", "Week of Oct 5, 2026" or "October 2026". */
export function bucketText(bucket: string, kind: "day" | "week" | "month"): string {
  const date = isoDayToUtcDate(kind === "month" ? `${bucket}-01` : bucket);
  if (date === undefined) return bucket;
  if (kind === "month") return monthText.format(date);
  return kind === "week" ? `Week of ${dayText.format(date)}` : dayText.format(date);
}

/** A stored date-only value is UTC midnight of its day; DatePicker and CreateRecordForm store days so. */
export const isDateOnly = (value: Date): boolean => value.getTime() % DAY_MS === 0;

/**
 * Whether a column or field of values holds days: some value is a date and every date is UTC
 * midnight. Decided over the column, so one instant at UTC midnight among others stays an instant.
 */
export const dateOnlyValues = (values: Iterable<unknown>): boolean => {
  let dated = false;
  for (const value of values)
    if (value instanceof Date) {
      if (!isDateOnly(value)) return false;
      dated = true;
    }
  return dated;
};

// Formats that hold a zone are UTC; one in the viewer's zone is made per call, since a formatter
// keeps the zone it was made in and a test worker changes the zone between files.
const dayText = new Intl.DateTimeFormat(DATE_LOCALE, { dateStyle: "medium", timeZone: "UTC" });
const monthText = new Intl.DateTimeFormat(DATE_LOCALE, {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const shortDay = new Intl.DateTimeFormat(DATE_LOCALE, {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/**
 * A date as people read it: a date-only value as its own day in every zone ("Nov 16, 2026"), any
 * other instant as the viewer's local date and time ("Nov 16, 2026, 3:04 PM"). Lists decide
 * `dateOnly` per column (`dateOnlyValues`); a lone value defaults to its own.
 */
export const dateText = (value: Date, dateOnly = isDateOnly(value)): string =>
  dateOnly
    ? dayText.format(value)
    : value.toLocaleString(DATE_LOCALE, { dateStyle: "medium", timeStyle: "short" });

/** An instant's local time of day, as a dated list shows it under its day heading ("3:04 PM"). */
export const timeText = (value: Date): string =>
  value.toLocaleTimeString(DATE_LOCALE, { timeStyle: "short" });

/** The ISO day a date shows on: a date-only value's own day, any other instant the viewer's. */
export const shownDay = (value: Date, dateOnly = isDateOnly(value)): string =>
  dateOnly ? utcDateToIsoDay(value) : localDateToIsoDay(value);

const UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ["year", 31_536_000_000],
  ["month", 2_592_000_000],
  ["day", DAY_MS],
  ["hour", 3_600_000],
  ["minute", 60_000],
  ["second", 1000],
];
const relativeFormat = new Intl.RelativeTimeFormat(DATE_LOCALE, { numeric: "auto" });

/** "3 minutes ago", "yesterday", "in 2 days": `at` against `now` in its largest whole unit. */
export function relativeTime(at: Date, now: Date = new Date()): string {
  const diff = at.getTime() - now.getTime();
  const [unit, size] = UNITS.find(([, size]) => Math.abs(diff) >= size) ?? ["second", 1000];
  return relativeFormat.format(Math.round(diff / size), unit);
}

/**
 * The heading of an ISO day in a dated list: "Today", "Yesterday", else a short date with the year
 * only when it is not `now`'s.
 */
export function dayLabel(day: string, now: Date = new Date()): string {
  const date = isoDayToUtcDate(day);
  if (date === undefined) return day;
  const today = isoDayToUtcDate(localDateToIsoDay(now))!;
  const days = Math.round((today.getTime() - date.getTime()) / DAY_MS);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return shortDayText(day, now);
}

/** An ISO day as a short date ("Nov 1"), with the year only when it is not `now`'s. */
function shortDayText(day: string, now: Date): string {
  const date = isoDayToUtcDate(day);
  if (date === undefined) return day;
  return (date.getUTCFullYear() === now.getFullYear() ? shortDay : dayText).format(date);
}

/**
 * Inclusive ISO day bounds as a range's name, either end optional (`""`): "Nov 1 – Nov 30",
 * "from Nov 1", "until Nov 30", or `""` for neither. Years show as in `dayLabel`.
 */
export function dayRangeText(start: string, end: string, now: Date = new Date()): string {
  const from = start === "" ? "" : shortDayText(start, now);
  const until = end === "" ? "" : shortDayText(end, now);
  if (from !== "" && until !== "") return `${from} – ${until}`;
  return from !== "" ? `from ${from}` : until !== "" ? `until ${until}` : "";
}

/** DatePicker's month buttons (over an outline Button) and weekday heads, which EventCalendar shares. */
export const navButtonClass = "size-7 bg-transparent p-0 opacity-50 hover:opacity-100";
export const weekdayHeadClass = "text-[0.8rem] font-normal text-muted-foreground";
