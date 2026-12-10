/** Most days a calendar shows at once: six Monday weeks of a month. */
const MOST_DAYS = 42;
const DAY_MS = 86_400_000;

/** UTC midnight of a real `YYYY-MM-DD` day, else undefined. */
function utcDay(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (match === null) return undefined;
  const date = new Date(Date.UTC(2000, 0, 1));
  date.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.toISOString().slice(0, 10) === value ? date.getTime() : undefined;
}

/**
 * The `where` that reads a calendar's visible days, checked on the server. `range` crosses from the
 * client: `{ from, to }`, the first and last visible `YYYY-MM-DD` day, at most 42 days. The bounds
 * reach one day past each end, so an instant on a visible local day in any time zone and a
 * date-only value (UTC midnight) are both read; the calendar shows only its own days. Any other
 * shape throws the coded KST_COLLECTION_OPERATION_INVALID `invalid-filter` error.
 */
export function calendarRangeWhere(
  dateField: string,
  range: unknown,
): Readonly<Record<string, { readonly greater_than_equal: Date; readonly less_than: Date }>> {
  const plain = typeof range === "object" && range !== null && !Array.isArray(range);
  const keys = plain ? Object.keys(range).sort().join(",") : "";
  const from = plain ? utcDay((range as { from?: unknown }).from) : undefined;
  const to = plain ? utcDay((range as { to?: unknown }).to) : undefined;
  if (
    keys !== "from,to" ||
    from === undefined ||
    to === undefined ||
    to < from ||
    (to - from) / DAY_MS >= MOST_DAYS
  ) {
    throw Object.assign(new Error("KST_COLLECTION_OPERATION_INVALID: invalid-filter"), {
      code: "KST_COLLECTION_OPERATION_INVALID",
      fault: "user",
      repair: {
        id: "correct-collection-operation",
        params: { reason: "invalid-filter", operation: "find", path: "range" },
      },
    });
  }
  return {
    [dateField]: {
      greater_than_equal: new Date(from - DAY_MS),
      less_than: new Date(to + 2 * DAY_MS),
    },
  };
}
