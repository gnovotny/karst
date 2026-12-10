import { afterEach, describe, expect, it, vi } from "vitest";
import {
  captureCollectionOperation,
  INVALID_COLLECTION_OPERATION,
  type CollectionSchema,
} from "../src/collection-runtime";

const schema: CollectionSchema = {
  generation: "accepted-1",
  collections: {
    tasks: {
      key: "tasks",
      entity: "tasks",
      physicalTable: "public.tasks",
      fields: {
        id: { physicalName: "id", kind: "text" },
        title: { physicalName: "title", kind: "text" },
        due: { physicalName: "due", kind: "date" },
      },
      relations: {},
    },
  },
};

/** The `due` operators `find` captures for `operators` at the instant `now`. */
function bounds(now: string, operators: Readonly<Record<string, unknown>>): unknown {
  vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
  const captured = captureCollectionOperation(schema, "find", {
    collection: "tasks",
    where: { due: operators },
  });
  return (captured.options.where as { due: unknown }).due;
}

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function refusal(operators: Readonly<Record<string, unknown>>, field = "due") {
  try {
    captureCollectionOperation(schema, "find", {
      collection: "tasks",
      where: { [field]: operators },
    });
  } catch (error) {
    const { code, repair } = error as { code: string; repair: { params: Record<string, unknown> } };
    return { code, reason: repair.params.reason, path: repair.params.path };
  }
  return undefined;
}

describe("a date field's window from today", () => {
  afterEach(() => vi.useRealTimers());

  it("reads days as whole UTC days from today, both ends inclusive", () => {
    expect(bounds("2026-03-01T23:59:59.999Z", { days: { from: -1, to: 0 } })).toEqual({
      greater_than_equal: day("2026-02-28"),
      less_than: day("2026-03-02"),
    });
  });

  it("reads months as whole UTC calendar months from the current one, both ends inclusive", () => {
    // This month, on its first and its last instant.
    for (const now of ["2026-03-01T00:00:00.000Z", "2026-03-31T23:59:59.999Z"])
      expect(bounds(now, { months: { from: 0, to: 0 } }), now).toEqual({
        greater_than_equal: day("2026-03-01"),
        less_than: day("2026-04-01"),
      });
    // Across the year: January's last month is December, December's next is January.
    expect(bounds("2026-01-31T23:59:59.999Z", { months: { from: -1, to: -1 } })).toEqual({
      greater_than_equal: day("2025-12-01"),
      less_than: day("2026-01-01"),
    });
    expect(bounds("2026-12-01T00:00:00.000Z", { months: { from: 0, to: 0 } })).toEqual({
      greater_than_equal: day("2026-12-01"),
      less_than: day("2027-01-01"),
    });
    expect(bounds("2026-12-31T23:59:59.999Z", { months: { from: 1, to: 1 } })).toEqual({
      greater_than_equal: day("2027-01-01"),
      less_than: day("2027-02-01"),
    });
    // An omitted end is open; a leap day does not move a month's start.
    expect(bounds("2028-02-29T08:00:00.000Z", { months: { from: -12 } })).toEqual({
      greater_than_equal: day("2027-02-01"),
    });
    expect(bounds("2026-05-15T08:00:00.000Z", { months: { to: -1 } })).toEqual({
      less_than: day("2026-05-01"),
    });
    // Another operator stays beside the window.
    expect(bounds("2026-05-15T08:00:00.000Z", { months: { from: 0 }, exists: true })).toEqual({
      exists: true,
      greater_than_equal: day("2026-05-01"),
    });
  });

  it.each([
    [{ months: {} }, "options.where.due.months"],
    [{ months: { from: 1.5 } }, "options.where.due.months"],
    [{ months: { from: 2, to: 1 } }, "options.where.due.months"],
    [{ months: { from: -1_201 } }, "options.where.due.months"],
    [{ months: { since: -1 } }, "options.where.due.months"],
    [{ months: { from: 0 }, less_than: new Date(0) }, "options.where.due.months"],
    [{ months: { from: 0 }, days: { from: 0 } }, "options.where.due.days"],
  ])("refuses %j with invalid-filter at %s", (operators, path) => {
    expect(refusal(operators)).toEqual({
      code: INVALID_COLLECTION_OPERATION,
      reason: "invalid-filter",
      path,
    });
  });

  it("refuses months on a field that is no date", () => {
    expect(refusal({ months: { from: 0 } }, "title")).toEqual({
      code: INVALID_COLLECTION_OPERATION,
      reason: "invalid-filter",
      path: "options.where.title.months",
    });
  });
});
