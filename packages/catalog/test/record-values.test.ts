import { expect, test } from "vitest";
import {
  compareRecordGroups,
  createRecordGroupResolver,
  recordText,
  shownText,
} from "../src/solid/composite/record-values";

test("record grouping uses the viewer's calendar date for day, Monday week and month buckets", () => {
  const at = new Date("2026-03-02T00:30:00Z");
  expect(createRecordGroupResolver({ timeZone: "America/Los_Angeles" })(at)).toMatchObject({
    key: "date:2026-03-01",
    label: "Mar 1, 2026",
  });
  expect(
    createRecordGroupResolver({ timeZone: "America/Los_Angeles", bucket: "week" })(at),
  ).toMatchObject({ key: "date:2026-02-23", label: "Week of Feb 23, 2026" });
  expect(
    createRecordGroupResolver({ timeZone: "America/Los_Angeles", bucket: "month" })(at),
  ).toMatchObject({ key: "date:2026-03", label: "March 2026" });
  expect(createRecordGroupResolver({ timeZone: "UTC", bucket: "week" })(at).key).toBe(
    "date:2026-03-02",
  );
  expect(createRecordGroupResolver({ timeZone: "UTC" })(new Date("0099-01-01T00:00:00Z")).key).toBe(
    "date:0099-01-01",
  );
  // A zone moves an instant at UTC midnight; a date-only column keeps its day.
  const midnight = new Date("2026-11-16T00:00:00Z");
  expect(createRecordGroupResolver({ timeZone: "America/Los_Angeles" })(midnight).key).toBe(
    "date:2026-11-15",
  );
  expect(
    createRecordGroupResolver({ timeZone: "America/Los_Angeles", dateOnly: true })(midnight).key,
  ).toBe("date:2026-11-16");
  // Date groups order by their day, not by their heading's words.
  const groupOf = createRecordGroupResolver({ timeZone: "UTC" });
  expect(
    [new Date("2026-10-09T00:00:00Z"), null, new Date("2026-09-30T00:00:00Z")]
      .map(groupOf)
      .sort(compareRecordGroups)
      .map((group) => group.label),
  ).toEqual(["Sep 30, 2026", "Oct 9, 2026", "(null)"]);
});

test("group identity distinguishes the null label from an enum member and sorts absent schema members by label", () => {
  const groupOf = createRecordGroupResolver({ order: ["open", "done"] });
  expect(groupOf(null).key).not.toBe(groupOf("(null)").key);
  expect(groupOf(undefined)).toEqual(groupOf(null));
  expect(
    ["z", null, "done", "open", "a"]
      .map(groupOf)
      .sort(compareRecordGroups)
      .map((group) => group.label),
  ).toEqual(["open", "done", "a", "z", "(null)"]);
  expect(
    ["z", "a"]
      .map(createRecordGroupResolver())
      .sort(compareRecordGroups)
      .map((group) => group.label),
  ).toEqual(["a", "z"]);
});

test("a boolean shows as Yes or No while recordText keeps true and false for tones, sorting and CSV", () => {
  expect([true, false, null, undefined].map((value) => shownText(value))).toEqual([
    "Yes",
    "No",
    "",
    "",
  ]);
  expect([true, false].map((value) => recordText(value))).toEqual(["true", "false"]);
  // Every other value shows as recordText.
  expect(shownText("open")).toBe("open");
  expect(shownText(1250000)).toBe(recordText(1250000));
  // A boolean group is headed Yes or No; its identity keeps the stored value.
  const groupOf = createRecordGroupResolver();
  expect(groupOf(true)).toMatchObject({ key: "boolean:true", label: "Yes" });
  expect(groupOf(false)).toMatchObject({ key: "boolean:false", label: "No" });
  expect(groupOf(true).key).not.toBe(groupOf("Yes").key);
});

test("a multiple enum's values read joined with a comma for search, sorting and grouping", () => {
  expect(recordText(["Ana", "Ben"])).toBe("Ana, Ben");
  expect(shownText(["Ana"])).toBe("Ana");
  // An array that is not all text keeps its JSON.
  expect(recordText([1, "a"])).toBe('[1,"a"]');
  expect(createRecordGroupResolver()(["Ana", "Ben"]).label).toBe("Ana, Ben");
});
