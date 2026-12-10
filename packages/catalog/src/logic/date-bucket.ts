/**
 * A chart's date group labels in one IANA time zone, from one formatter: day `YYYY-MM-DD`, week the
 * zoned Monday's `YYYY-MM-DD`, month `YYYY-MM`; a value that is not a Date is `(null)`. `timeZone`
 * may cross from the client: one that is not a string, or that `Intl.DateTimeFormat` rejects,
 * returns the KST_INVALID_TIME_ZONE `invalid-time-zone` refusal value.
 */
export function dateBucketKeys(timeZone: unknown, bucket: "day" | "week" | "month") {
  // The parts read the zoned calendar date and weekday of a date value.
  const format = (() => {
    try {
      return typeof timeZone === "string"
        ? new Intl.DateTimeFormat("en-US", {
            timeZone,
            year: "numeric",
            month: "numeric",
            day: "numeric",
            weekday: "short",
          })
        : undefined;
    } catch {
      return undefined;
    }
  })();
  if (format === undefined)
    return {
      ok: false as const,
      code: "KST_INVALID_TIME_ZONE" as const,
      fault: "system" as const,
      message: "The chart's time zone is not a known IANA time zone.",
      repair: {
        id: "use-iana-time-zone" as const,
        params: {
          reason: "invalid-time-zone" as const,
          timeZone: typeof timeZone === "string" ? timeZone : null,
        },
      },
    };
  return {
    ok: true as const,
    key(value: unknown): string {
      if (!(value instanceof Date)) return "(null)";
      const parts = Object.fromEntries(
        format.formatToParts(value).map((part) => [part.type, part.value]),
      );
      const back =
        bucket === "week"
          ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday ?? "")
          : 0;
      // setUTCFullYear keeps years 0-99 literal; Date.UTC maps them to 1900-1999.
      const day = new Date(0);
      day.setUTCFullYear(Number(parts.year), Number(parts.month) - 1, Number(parts.day) - back);
      return day.toISOString().slice(0, bucket === "month" ? 7 : 10);
    },
  };
}
