import { describe, expect, test } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import type { TemplateFillValue, TemplateSlotTable } from "@karst/nf-transform";
import type { JsonValue } from "@karst/nf-core";
import {
  libraryTemplateSourceV1,
  loadLibraryTemplatesV1,
  type LibraryTemplateSourceFactsV1,
} from "../src/library-templates.js";

const loaded = loadLibraryTemplatesV1(libraryTemplateRecords());
const literal = (value: JsonValue): TemplateFillValue => ({ kind: "literal", value });
const schema: LibraryTemplateSourceFactsV1 = {
  generation: "filter-date-time",
  routeLinks: [],
  collections: {
    events: {
      key: "events",
      descriptors: {
        title: { type: "text", required: true },
        startsAt: { type: "date", required: false },
        due: { type: "date", required: false },
        status: { type: "enum", values: ["open", "done"], required: false },
      },
    },
  },
} as LibraryTemplateSourceFactsV1;

// RecordList's filter list is optional (left out, no filters); FieldFilter's is required (left out,
// every candidate field).
const cases = [
  { template: "RecordList", list: "filterFields" },
  { template: "FieldFilter", list: "fields" },
] as const;

describe.each(cases)("$template dateTime slot", ({ template, list }) => {
  const table = loaded.templates.get(template)!.table as TemplateSlotTable;
  const slot = table.slots.find((row) => row.id === "dateTime")!;
  const filters = [
    { name: "startsAt", label: "Starts at", kind: "date" },
    { name: "status", label: "Status", kind: "enum" },
  ];
  // `listed` null leaves the filter list out.
  const source = (dateTime?: JsonValue, listed: JsonValue = filters) =>
    libraryTemplateSourceV1(
      table,
      slot,
      {
        collection: literal("events"),
        ...(listed === null ? {} : { [list]: literal(listed) }),
        ...(dateTime === undefined ? {} : { dateTime: literal(dateTime) }),
      },
      schema,
    );

  test("names date entries of the filter list and may be omitted", () => {
    expect(slot).toMatchObject({
      from: "filter-date-time",
      dependsOn: ["collection"],
      required: false,
    });
    expect(source()).toEqual({ ok: true });
    expect(source(["startsAt"])).toEqual({ ok: true, fill: literal(["startsAt"]) });
  });

  test("refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED at a name that is no date filter, or repeats", () => {
    for (const [value, at] of [
      [["status"], "dateTime[0]"],
      [["startsAt", "due"], "dateTime[1]"],
      [["startsAt", "startsAt"], "dateTime[1]"],
      [["startsAT"], "dateTime[0]"],
      [["title"], "dateTime[0]"],
      ["startsAt", "dateTime"],
    ] as const) {
      expect(source(value as JsonValue)).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot: at,
        upstream: { collection: "events" },
      });
    }
  });

  test("a left-out filter list counts as its completed default", () => {
    if (template === "RecordList")
      expect(source(["startsAt"], null)).toMatchObject({ ok: false, slot: "dateTime[0]" });
    else expect(source(["due"], null)).toEqual({ ok: true, fill: literal(["due"]) });
  });
});

// A preset over an instant field the bar has no input for still needs that field's local days.
test("RecordList's dateTime also names date fields of filterPresets conditions", () => {
  const table = loaded.templates.get("RecordList")!.table as TemplateSlotTable;
  const slot = table.slots.find((row) => row.id === "dateTime")!;
  const presets = [
    { label: "Due soon", conditions: [{ due: { days: { from: 0, to: 6 } } }] },
    { label: "Open", conditions: [{ status: { in: ["open"] } }] },
  ];
  const source = (dateTime: JsonValue) =>
    libraryTemplateSourceV1(
      table,
      slot,
      {
        collection: literal("events"),
        filterPresets: literal(presets),
        dateTime: literal(dateTime),
      },
      schema,
    );
  expect(source(["due"])).toEqual({ ok: true, fill: literal(["due"]) });
  // A non-date condition field, and a date field in neither list, still refuse.
  expect(source(["status"])).toMatchObject({ ok: false, slot: "dateTime[0]" });
  expect(source(["due", "startsAt"])).toMatchObject({ ok: false, slot: "dateTime[1]" });
});
