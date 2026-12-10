import { bucketText, calendarBucket, DATE_LOCALE, dateText, dayReader } from "../lib/dates";
import { canonicalBlobValue } from "../storage-runtime.js";

export type RecordBlobValue = { readonly ref: string; readonly name?: string };

/** Only exact blob values are rendered as files; ordinary JSON keeps its text representation. */
export function isBlobValue(value: unknown): value is RecordBlobValue {
  if (value === null || typeof value !== "object" || !("ref" in value)) return false;
  try {
    canonicalBlobValue(value);
    return true;
  } catch {
    return false;
  }
}

// Grouping from five digits up ("min2"): "12,000" and "1,250,000", while a year or a short code
// stays "2026".
// The library typings predate the string values of useGrouping (ES2023 Intl.NumberFormat v3).
const NUMBER_FORMAT = new Intl.NumberFormat(DATE_LOCALE, {
  useGrouping: "min2" as unknown as boolean,
  maximumFractionDigits: 20,
});

// One format per fixed digit count, made when a number field first shows with it.
const FIXED_FORMATS = new Map<number, Intl.NumberFormat>();

/**
 * A number as shown: its digits grouped from five up, and with `decimals` (a number field's, 0 to
 * 10) exactly that many digits after the decimal point, so 5.2 at 2 shows "5.20". Search and
 * sorting keep `recordText`.
 */
export const numberText = (value: number, decimals?: number): string => {
  if (decimals === undefined) return NUMBER_FORMAT.format(value);
  let format = FIXED_FORMATS.get(decimals);
  if (format === undefined) {
    format = new Intl.NumberFormat(DATE_LOCALE, {
      useGrouping: "min2" as unknown as boolean,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
      // A negative value that rounds to zero shows "0.00", not "-0.00" (ES2023; the lib types lack it).
      signDisplay: "negative" as unknown as "auto",
    });
    FIXED_FORMATS.set(decimals, format);
  }
  return format.format(value);
};

/** A list of text, such as a multiple enum's values. */
export const isTextList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/**
 * Shared display and ordering rules for record composites; `dateOnly` as its column decides. A
 * multiple enum's values join with ", ".
 */
export const recordText = (value: unknown, dateOnly?: boolean): string =>
  value === null || value === undefined
    ? ""
    : value instanceof Date
      ? dateText(value, dateOnly)
      : isBlobValue(value)
        ? (value.name ?? "File")
        : isTextList(value)
          ? value.join(", ")
          : typeof value === "object"
            ? JSON.stringify(value)
            : // oxlint-disable-next-line typescript/no-base-to-string -- objects take the JSON branch above
              String(value);

/**
 * A value's text as a record composite shows it: a boolean reads "Yes" or "No", anything else
 * as `recordText`. Tone rules, sorting and CSV keep `recordText`'s "true" and "false".
 */
export const shownText = (value: unknown, dateOnly?: boolean): string =>
  typeof value === "boolean" ? (value ? "Yes" : "No") : recordText(value, dateOnly);

export const compareRecordValues = (left: unknown, right: unknown): number => {
  if (typeof left === "number" && typeof right === "number") return left - right;
  if (left instanceof Date && right instanceof Date) return left.getTime() - right.getTime();
  const a = recordText(left);
  const b = recordText(right);
  return a < b ? -1 : a > b ? 1 : 0;
};

/**
 * A read-only view of the row `current` returns. Composites that key rows by id render a row's
 * content once and pass it this view: a refetch replaces the row object, and reads in a tracking
 * scope follow the new one while the content (and its local state) stays mounted.
 */
export const liveRecord = <T extends object>(current: () => T): T =>
  new Proxy({} as T, {
    get: (_, key) => Reflect.get(current(), key),
    has: (_, key) => Reflect.has(current(), key),
    ownKeys: () => Reflect.ownKeys(current()),
    getOwnPropertyDescriptor: (_, key) => {
      const descriptor = Reflect.getOwnPropertyDescriptor(current(), key);
      return descriptor && { ...descriptor, configurable: true };
    },
    set: () => false,
  });

export type RecordInitialSort<T extends object> = {
  readonly key: keyof T & string;
  readonly descending?: boolean;
};

export type RecordGroupBy<T extends object> = {
  readonly key: keyof T & string;
  readonly bucket?: "day" | "week" | "month";
  readonly order?: readonly string[];
};

export type RecordGroup = {
  readonly key: string;
  readonly label: string;
  readonly position: number;
  readonly isNull: boolean;
};

/** Resolve local calendar buckets once per grouping configuration. Weeks begin on Monday. */
export function createRecordGroupResolver(
  options: {
    readonly bucket?: "day" | "week" | "month";
    readonly order?: readonly string[];
    readonly timeZone?: string;
    /** The grouped column holds days (`dateOnlyValues`), which no zone moves; else instants. */
    readonly dateOnly?: boolean;
  } = {},
): (value: unknown) => RecordGroup {
  const positions = new Map(options.order?.map((label, index) => [label, index]));
  const readDay = dayReader(options.timeZone);
  return (value) => {
    if (value === null || value === undefined)
      return { key: "null", label: "(null)", position: 0, isNull: true };
    if (value instanceof Date) {
      const bucket = options.bucket ?? "day";
      const day = calendarBucket(value, bucket, options.dateOnly ?? false, readDay);
      // Headed in words; ordered by the bucket's digits, which ascend with the date.
      const position = Number(day.replaceAll("-", ""));
      return { key: `date:${day}`, label: bucketText(day, bucket), position, isNull: false };
    }
    const label = recordText(value);
    return {
      key: `${typeof value}:${label}`,
      label: shownText(value),
      position:
        typeof value === "boolean" ? (value ? 0 : 1) : (positions.get(label) ?? positions.size),
      isNull: false,
    };
  };
}

export const compareRecordGroups = (left: RecordGroup, right: RecordGroup): number =>
  left.isNull !== right.isNull
    ? left.isNull
      ? 1
      : -1
    : left.position - right.position || compareRecordValues(left.label, right.label);
