import { describe, expect, test } from "vitest";
import { calendarRangeWhere, dateBucketKeys, filterBarWhere, recordSlug } from "../src/logic/index";

const at = new Date("2026-01-01T00:00:00Z");
const later = new Date("2026-02-01T00:00:00Z");

describe("filterBarWhere", () => {
  test.each([
    ["no filter", {}],
    ["a choice", { and: [{ status: { in: ["open", "done"] } }] }],
    ["a flag", { and: [{ done: { equals: false } }] }],
    ["a date from", { and: [{ due: { greater_than_equal: at } }] }],
    ["a date before", { and: [{ due: { less_than: later } }] }],
    ["a date range", { and: [{ due: { greater_than_equal: at, less_than: later } }] }],
    ["a number from", { and: [{ size: { greater_than_equal: 1 } }] }],
    ["a number to", { and: [{ size: { less_than_equal: 2.5 } }] }],
    ["a number range", { and: [{ size: { greater_than_equal: -1, less_than_equal: 2 } }] }],
    ["an empty relationship", { and: [{ volunteerId: { exists: false } }] }],
    ["a set relationship", { and: [{ volunteerId: { exists: true } }] }],
    ["a multiple enum's picks", { and: [{ sharedBy: { includes_any: ["Ana", "Ben"] } }] }],
    [
      "several fields",
      {
        and: [
          { status: { in: ["open"] } },
          { done: { equals: true } },
          { size: { less_than_equal: 3 } },
        ],
      },
    ],
  ])("returns the bar's %s as the where", (_label, filters) => {
    expect(filterBarWhere(filters)).toBe(filters);
  });

  test.each([
    ["null", null],
    ["an array", []],
    ["a string", "status"],
    ["a field outside and", { status: { in: ["open"] } }],
    ["and beside another key", { and: [{ done: { equals: true } }], or: [] }],
    ["an empty and", { and: [] }],
    ["and that is no array", { and: { done: { equals: true } } }],
    ["an entry of two fields", { and: [{ done: { equals: true }, size: { less_than_equal: 1 } }] }],
    ["a nested and", { and: [{ and: { equals: true } }] }],
    ["a nested or", { and: [{ or: { equals: true } }] }],
    ["an entry that is no object", { and: ["done"] }],
    ["operators that are no object", { and: [{ done: true }] }],
    ["an empty in", { and: [{ status: { in: [] } }] }],
    ["an in of a number", { and: [{ status: { in: [1] } }] }],
    ["equals of a string", { and: [{ status: { equals: "open" } }] }],
    ["a date under less_than_equal", { and: [{ due: { less_than_equal: at } }] }],
    ["a number under less_than", { and: [{ size: { less_than: 1 } }] }],
    ["a date string", { and: [{ due: { greater_than_equal: "2026-01-01" } }] }],
    ["an infinite bound", { and: [{ size: { less_than_equal: Infinity } }] }],
    ["a NaN bound", { and: [{ size: { greater_than_equal: NaN } }] }],
    ["mixed bounds", { and: [{ size: { greater_than_equal: 1, less_than_equal: at } }] }],
    ["another operator", { and: [{ title: { contains: "a" } }] }],
    ["in beside equals", { and: [{ status: { in: ["open"], equals: true } }] }],
    ["exists of a string", { and: [{ volunteerId: { exists: "no" } }] }],
    ["exists beside in", { and: [{ volunteerId: { exists: true, in: ["v1"] } }] }],
    ["an empty includes_any", { and: [{ sharedBy: { includes_any: [] } }] }],
    ["an includes_any of a number", { and: [{ sharedBy: { includes_any: [1] } }] }],
    ["includes_any beside in", { and: [{ sharedBy: { includes_any: ["Ana"], in: ["Ana"] } }] }],
  ])(
    "refuses %s with the coded KST_COLLECTION_OPERATION_INVALID invalid-filter error",
    (_label, filters) => {
      let thrown: unknown;
      try {
        filterBarWhere(filters as Readonly<Record<string, unknown>>);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).toMatchObject({
        message: "KST_COLLECTION_OPERATION_INVALID: invalid-filter",
        code: "KST_COLLECTION_OPERATION_INVALID",
        fault: "user",
        repair: {
          id: "correct-collection-operation",
          params: { reason: "invalid-filter", operation: "find", path: "filters" },
        },
      });
    },
  );
});

describe("calendarRangeWhere", () => {
  test("reads the visible days and one day past each end, as UTC midnights", () => {
    expect(calendarRangeWhere("startsAt", { from: "2026-11-16", to: "2026-11-22" })).toEqual({
      startsAt: {
        greater_than_equal: new Date("2026-11-15T00:00:00Z"),
        less_than: new Date("2026-11-24T00:00:00Z"),
      },
    });
    // A month's six weeks, the most a calendar shows; one day is a range too.
    expect(calendarRangeWhere("due", { from: "2026-11-30", to: "2027-01-10" })).toEqual({
      due: {
        greater_than_equal: new Date("2026-11-29T00:00:00Z"),
        less_than: new Date("2027-01-12T00:00:00Z"),
      },
    });
    expect(calendarRangeWhere("due", { from: "2026-02-28", to: "2026-02-28" })).toEqual({
      due: {
        greater_than_equal: new Date("2026-02-27T00:00:00Z"),
        less_than: new Date("2026-03-02T00:00:00Z"),
      },
    });
  });

  test("an instant on the last shown day twelve hours behind UTC is read; midnight after the margin is not", () => {
    const { at } = calendarRangeWhere("at", { from: "2026-11-16", to: "2026-11-22" });
    const read = (value: Date) => value >= at!.greater_than_equal && value < at!.less_than;
    expect(read(new Date("2026-11-22T23:30:00-12:00"))).toBe(true);
    expect(read(new Date("2026-11-24T00:00:00Z"))).toBe(false);
    // The first shown day fourteen hours ahead of UTC begins on the day before.
    expect(read(new Date("2026-11-16T00:00:00+14:00"))).toBe(true);
  });

  test.each([
    ["null", null],
    ["an array", ["2026-11-16", "2026-11-22"]],
    ["a string", "2026-11-16"],
    ["no to", { from: "2026-11-16" }],
    ["another key", { from: "2026-11-16", to: "2026-11-22", where: {} }],
    ["a Date", { from: new Date("2026-11-16"), to: "2026-11-22" }],
    ["an instant", { from: "2026-11-16T00:00:00Z", to: "2026-11-22" }],
    ["no real day", { from: "2026-02-30", to: "2026-03-02" }],
    ["to before from", { from: "2026-11-22", to: "2026-11-16" }],
    ["more than 42 days", { from: "2026-11-01", to: "2026-12-13" }],
  ])(
    "refuses %s with the coded KST_COLLECTION_OPERATION_INVALID invalid-filter error",
    (_label, range) => {
      expect(() => calendarRangeWhere("due", range)).toThrow(
        expect.objectContaining({
          message: "KST_COLLECTION_OPERATION_INVALID: invalid-filter",
          code: "KST_COLLECTION_OPERATION_INVALID",
          fault: "user",
          repair: {
            id: "correct-collection-operation",
            params: { reason: "invalid-filter", operation: "find", path: "range" },
          },
        }),
      );
    },
  );
});

describe("dateBucketKeys", () => {
  const keys = (timeZone: unknown, bucket: "day" | "week" | "month") => {
    const result = dateBucketKeys(timeZone, bucket);
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result.key;
  };
  // 2026-01-05 is a Monday. 23:30Z is already Tuesday the 6th in Auckland (UTC+13) and still Monday
  // in Los Angeles (UTC-8); 2026-01-04T12:00Z is Sunday in Los Angeles and Monday in Auckland.
  const late = new Date("2026-01-05T23:30:00Z");
  const sunday = new Date("2026-01-04T12:00:00Z");

  test.each([
    ["day", "Pacific/Auckland", ["2026-01-06", "2026-01-05"]],
    ["day", "America/Los_Angeles", ["2026-01-05", "2026-01-04"]],
    ["week", "Pacific/Auckland", ["2026-01-05", "2026-01-05"]],
    ["week", "America/Los_Angeles", ["2026-01-05", "2025-12-29"]],
    ["month", "Pacific/Auckland", ["2026-01", "2026-01"]],
    ["month", "UTC", ["2026-01", "2026-01"]],
  ] as const)("labels a %s in %s by the zoned calendar date", (bucket, timeZone, labels) => {
    const key = keys(timeZone, bucket);
    expect([key(late), key(sunday)]).toEqual(labels);
  });

  test("labels a month across the zone's month boundary", () => {
    expect(keys("Pacific/Auckland", "month")(new Date("2026-01-31T12:00:00Z"))).toBe("2026-02");
    expect(keys("America/Los_Angeles", "month")(new Date("2026-02-01T05:00:00Z"))).toBe("2026-01");
  });

  test("keeps a year below 100 literal", () => {
    // 0050-06-15 is a Wednesday.
    const ancient = new Date(0);
    ancient.setUTCFullYear(50, 5, 15);
    ancient.setUTCHours(12);
    expect(keys("UTC", "day")(ancient)).toBe("0050-06-15");
    expect(keys("UTC", "week")(ancient)).toBe("0050-06-13");
    expect(keys("UTC", "month")(ancient)).toBe("0050-06");
  });

  test("labels a value that is no Date (null)", () => {
    const key = keys("UTC", "day");
    for (const value of [null, undefined, "2026-01-05", 0]) expect(key(value)).toBe("(null)");
  });

  test.each([
    ["an unknown zone", "Not/AZone", "Not/AZone"],
    ["an empty zone", "", ""],
    ["a missing zone", undefined, null],
    ["a number", 5, null],
  ])("refuses %s with the KST_INVALID_TIME_ZONE refusal value", (_label, timeZone, echoed) => {
    expect(dateBucketKeys(timeZone, "day")).toEqual({
      ok: false,
      code: "KST_INVALID_TIME_ZONE",
      fault: "system",
      message: "The chart's time zone is not a known IANA time zone.",
      repair: {
        id: "use-iana-time-zone",
        params: { reason: "invalid-time-zone", timeZone: echoed },
      },
    });
  });
});

describe("recordSlug", () => {
  test.each([
    ["Banana bread", "banana-bread"],
    ["Crème brûlée!", "creme-brulee"],
    ["  Mom's #1 Pie  ", "mom-s-1-pie"],
    ["banana-bread", "banana-bread"],
    ["Ramen ラーメン", "ramen-ラーメン"],
    ["!!", ""],
  ])("%s is %s", (value, slug) => {
    expect(recordSlug(value)).toBe(slug);
  });
});
