import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
  addDays,
  calendarBucket,
  dateOnlyValues,
  dateText,
  dayReader,
  dayLabel,
  dayRangeText,
  isoDayToLocalDate,
  isoDayToUtcDate,
  localDateToIsoDay,
  monthGrid,
  relativeTime,
  shownDay,
  utcDateToIsoDay,
  WEEKDAY_NAMES,
  weekStart,
} from "../src/solid/lib/dates";

const zones = [
  ["UTC-10 (Pacific/Honolulu)", "Pacific/Honolulu"],
  ["UTC+14 (Pacific/Kiritimati)", "Pacific/Kiritimati"],
] as const;

describe.each(zones)("ISO day adapter in %s", (_name, zone) => {
  let priorZone: string | undefined;
  beforeAll(() => {
    priorZone = process.env.TZ;
    process.env.TZ = zone;
  });
  afterAll(() => {
    if (priorZone === undefined) delete process.env.TZ;
    else process.env.TZ = priorZone;
  });

  test("the zone is in effect", () => {
    const offset = new Date(2026, 9, 23).getTimezoneOffset();
    expect(offset).toBe(zone === "Pacific/Honolulu" ? 600 : -840);
  });

  test("a day becomes local midnight of the same day and back", () => {
    const local = isoDayToLocalDate("2026-10-23")!;
    expect([
      local.getFullYear(),
      local.getMonth(),
      local.getDate(),
      local.getHours(),
      local.getMinutes(),
    ]).toEqual([2026, 9, 23, 0, 0]);
    expect(localDateToIsoDay(local)).toBe("2026-10-23");
  });

  test("a stored UTC-midnight value keeps its day through the local calendar", () => {
    const stored = new Date("2026-10-23T00:00:00.000Z");
    const local = isoDayToLocalDate(utcDateToIsoDay(stored))!;
    expect(local.getDate()).toBe(23);
    expect(isoDayToUtcDate(localDateToIsoDay(local))!.toISOString()).toBe(
      "2026-10-23T00:00:00.000Z",
    );
  });

  test("a late-evening local time is still its local day", () => {
    expect(localDateToIsoDay(new Date(2026, 9, 23, 23, 59))).toBe("2026-10-23");
  });

  test("a date-only value shows its own day; another instant shows the local day and time", () => {
    const stored = new Date("2026-10-23T00:00:00.000Z");
    expect(dateText(stored)).toBe("Oct 23, 2026");
    expect(shownDay(stored)).toBe("2026-10-23");
    const instant = new Date("2026-10-23T05:00:00.000Z");
    expect(shownDay(instant)).toBe(zone === "Pacific/Honolulu" ? "2026-10-22" : "2026-10-23");
    expect(dateText(instant)).toBe(
      zone === "Pacific/Honolulu" ? "Oct 22, 2026, 7:00 PM" : "Oct 23, 2026, 7:00 PM",
    );
  });

  test("labels days against now", () => {
    const now = new Date(2026, 10, 16, 9);
    expect(dayLabel("2026-11-16", now)).toBe("Today");
    expect(dayLabel("2026-11-15", now)).toBe("Yesterday");
    expect(dayLabel("2026-11-02", now)).toBe("Nov 2");
    expect(dayLabel("2025-12-31", now)).toBe("Dec 31, 2025");
    // A filter's day range: either end or both, the year only when it is not now's.
    expect(dayRangeText("2026-11-01", "2026-11-30", now)).toBe("Nov 1 – Nov 30");
    expect(dayRangeText("2026-11-01", "", now)).toBe("from Nov 1");
    expect(dayRangeText("", "2025-11-30", now)).toBe("until Nov 30, 2025");
    expect(dayRangeText("", "", now)).toBe("");
  });
});

describe("ISO day parsing", () => {
  test("rejects malformed and impossible days", () => {
    for (const day of [
      "2026-02-30",
      "2026-13-01",
      "2026-1-5",
      "20261023",
      "2026-10-23T00:00",
      "",
    ]) {
      expect(isoDayToLocalDate(day), day).toBeUndefined();
      expect(isoDayToUtcDate(day), day).toBeUndefined();
    }
  });

  test("keeps two-digit years literal", () => {
    expect(isoDayToLocalDate("0099-03-01")!.getFullYear()).toBe(99);
    expect(utcDateToIsoDay(isoDayToUtcDate("0099-03-01")!)).toBe("0099-03-01");
  });
});

describe("calendar buckets and relative time", () => {
  test("weeks start on Monday in the given zone", () => {
    const at = new Date("2026-03-02T00:30:00Z"); // Monday in UTC, Sunday in Los Angeles
    const losAngeles = dayReader("America/Los_Angeles");
    expect(calendarBucket(at, "day", false, losAngeles)).toBe("2026-03-01");
    expect(calendarBucket(at, "week", false, losAngeles)).toBe("2026-02-23");
    expect(calendarBucket(at, "week", false, dayReader("UTC"))).toBe("2026-03-02");
    expect(calendarBucket(at, "month", false, dayReader("UTC"))).toBe("2026-03");
    expect(dayReader("UTC")(new Date("0099-01-01T00:00:00Z"))).toBe("0099-01-01");
  });

  test("a date-only column is its own day in every zone; an instant at UTC midnight keeps its zone", () => {
    const day = new Date(Date.UTC(2026, 10, 16)); // Monday Nov 16, stored as UTC midnight
    const losAngeles = dayReader("America/Los_Angeles");
    expect(calendarBucket(day, "day", true, losAngeles)).toBe("2026-11-16");
    expect(calendarBucket(day, "week", true, losAngeles)).toBe("2026-11-16");
    expect(calendarBucket(day, "month", true, dayReader("Pacific/Kiritimati"))).toBe("2026-11");
    // The same instant in a column of instants is Sunday evening in Los Angeles.
    expect(calendarBucket(day, "day", false, losAngeles)).toBe("2026-11-15");
    // The column decides: one instant off midnight makes every date an instant.
    expect(dateOnlyValues([day, null, "x", new Date(Date.UTC(2026, 10, 17))])).toBe(true);
    expect(dateOnlyValues([day, new Date("2026-11-16T09:30:00Z")])).toBe(false);
    expect(dateOnlyValues([null, "x"])).toBe(false);
    expect(dateText(day, false)).not.toBe("Nov 16, 2026");
  });

  test("ISO day helpers: days, Monday weeks and month grids", () => {
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDays("2024-03-01", -1)).toBe("2024-02-29");
    // Days, not hours: across a daylight-saving change too.
    expect(addDays("2026-03-07", 2)).toBe("2026-03-09");
    expect(weekStart("2026-11-16")).toBe("2026-11-16");
    expect(weekStart("2026-11-22")).toBe("2026-11-16");
    expect(weekStart("2026-11-01")).toBe("2026-10-26");
    expect(WEEKDAY_NAMES).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    const november = monthGrid("2026-11");
    expect(november.map((week) => week[0])).toEqual([
      "2026-10-26",
      "2026-11-02",
      "2026-11-09",
      "2026-11-16",
      "2026-11-23",
      "2026-11-30",
    ]);
    expect(november.every((week) => week.length === 7)).toBe(true);
    expect(november.at(-1)!.at(-1)).toBe("2026-12-06");
    // A month that starts on Monday has no leading days.
    expect(monthGrid("2026-06")[0]![0]).toBe("2026-06-01");
    expect(() => addDays("2026-02-30", 1)).toThrow(RangeError);
  });

  test("relative time takes the largest whole unit", () => {
    const now = new Date("2026-11-16T12:00:00Z");
    expect(relativeTime(new Date("2026-11-16T11:57:00Z"), now)).toBe("3 minutes ago");
    expect(relativeTime(new Date("2026-11-15T12:00:00Z"), now)).toBe("yesterday");
    expect(relativeTime(now, now)).toBe("now");
  });
});

describe.each(zones)("viewer-zone buckets in %s", (_name, zone) => {
  let priorZone: string | undefined;
  beforeAll(() => {
    priorZone = process.env.TZ;
    process.env.TZ = zone;
  });
  afterAll(() => {
    if (priorZone === undefined) delete process.env.TZ;
    else process.env.TZ = priorZone;
  });
  test("a date-only value buckets as the day dateText shows", () => {
    const day = new Date(Date.UTC(2026, 10, 16));
    expect(calendarBucket(day, "day", true)).toBe("2026-11-16");
    expect(dateText(day)).toBe("Nov 16, 2026");
    expect(shownDay(day, true)).toBe("2026-11-16");
  });
});
