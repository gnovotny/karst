import { describe, expect, test } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import type { TemplateFillValue, TemplateSlotTable } from "@karst/nf-transform";
import type { JsonValue } from "@karst/nf-core";
import {
  libraryTemplateFillsV1,
  libraryTemplateIdentityV1,
  libraryTemplateSourceV1,
  loadLibraryTemplatesV1,
  type LibraryTemplateSourceFactsV1,
} from "../src/library-templates.js";

const loaded = loadLibraryTemplatesV1(libraryTemplateRecords());
const literal = (value: JsonValue): TemplateFillValue => ({ kind: "literal", value });
const schema: LibraryTemplateSourceFactsV1 = {
  generation: "filter-presets",
  routeLinks: [],
  collections: {
    todos: {
      key: "todos",
      descriptors: {
        title: { type: "text", required: true },
        dueDate: { type: "date", required: false },
        status: { type: "enum", values: ["todo", "doing", "done"], required: true },
        flagged: { type: "boolean", required: false },
        points: { type: "number", required: false },
        project: { type: "relationship", collection: "projects", required: false },
      },
    },
    projects: {
      key: "projects",
      descriptors: {
        name: { type: "text", required: true },
        todos: { type: "join", collection: "todos", hasMany: true },
      },
    },
  },
} as LibraryTemplateSourceFactsV1;

const table = loaded.templates.get("RecordList")!.table as TemplateSlotTable;
const slot = table.slots.find((row) => row.id === "filterPresets")!;
const source = (presets?: JsonValue) =>
  libraryTemplateSourceV1(
    table,
    slot,
    {
      collection: literal("todos"),
      ...(presets === undefined ? {} : { filterPresets: literal(presets) }),
    },
    schema,
  );
const OVERDUE: { readonly [key: string]: JsonValue } = {
  label: "Overdue only",
  conditions: [{ dueDate: { days: { to: -1 } } }, { status: { in: ["todo", "doing"] } }],
};
/** One preset holding one condition. */
const one = (condition: JsonValue): JsonValue => [{ label: "Preset", conditions: [condition] }];

describe("RecordList filterPresets slot", () => {
  test("is an optional slot over the collection, admitting the brief's entry unchanged", () => {
    expect(slot).toMatchObject({
      kind: "literal",
      from: "filter-presets",
      dependsOn: ["collection"],
      required: false,
    });
    expect(source()).toEqual({ ok: true });
    expect(source([OVERDUE])).toEqual({ ok: true, fill: literal([OVERDUE]) });
  });

  test("admits each field kind's condition and either end of days", () => {
    const presets: JsonValue = [
      { label: "Flagged", conditions: [{ flagged: { equals: true } }] },
      { label: "Big", conditions: [{ points: { greater_than_equal: 5 } }] },
      { label: "Small", conditions: [{ points: { greater_than_equal: 0, less_than_equal: 2 } }] },
      { label: "This week", conditions: [{ dueDate: { days: { from: 0, to: 6 } } }] },
      {
        label: "Exactly 2",
        conditions: [{ points: { greater_than_equal: 2, less_than_equal: 2 } }],
      },
      { label: "Century", conditions: [{ dueDate: { days: { from: -36500, to: 36500 } } }] },
      { label: "Upcoming", conditions: [{ dueDate: { days: { from: 1 } } }] },
      { label: "Today", conditions: [{ dueDate: { days: { from: 0, to: 0 } } }] },
    ];
    expect(source(presets)).toEqual({ ok: true, fill: literal(presets) });
  });

  test.each([
    [
      "an unknown field",
      one({ dueDat: { days: { to: -1 } } }),
      ".dueDat",
      "candidates: dueDate, flagged, points, project ({ exists } only), status",
    ],
    ["a text field", one({ title: { in: ["a"] } }), ".title", "candidates: dueDate"],
    [
      "a relationship condition other than exists",
      one({ projectId: { in: ["p1"] } }),
      ".projectId",
      "projectId is a relationship and takes only { exists: false } (no linked record) or { exists: true } (a linked record)",
    ],
    // The volunteer-rota trial of 2026-11-27 (luna medium): "shifts with no volunteer".
    [
      "equals null on a relationship's name",
      one({ project: { equals: null } }),
      ".project",
      "project is a relationship and takes only { exists: false }",
    ],
    [
      "a non-boolean exists",
      one({ project: { exists: "no" } }),
      ".project",
      "project is a relationship and takes only { exists: false }",
    ],
    [
      "days on a non-date field",
      one({ points: { days: { to: 0 } } }),
      ".points",
      "greater_than_equal",
    ],
    ["days with neither end", one({ dueDate: { days: {} } }), ".dueDate", "days"],
    ["days from after to", one({ dueDate: { days: { from: 3, to: 1 } } }), ".dueDate", "days"],
    ["days that are not integers", one({ dueDate: { days: { to: 0.5 } } }), ".dueDate", "days"],
    [
      "an enum value outside the schema",
      one({ status: { in: ["todo", "archived"] } }),
      ".status",
      "todo, doing, done",
    ],
    ["an empty in", one({ status: { in: [] } }), ".status", "todo, doing, done"],
    ["another operator on an enum", one({ status: { equals: "todo" } }), ".status", "in"],
    ["a number condition with no bound", one({ points: {} }), ".points", "greater_than_equal"],
    ["a non-boolean equals", one({ flagged: { equals: "yes" } }), ".flagged", "equals"],
    ["days past 36500", one({ dueDate: { days: { from: -36501 } } }), ".dueDate", "36500"],
    [
      "an inverted number range",
      one({ points: { greater_than_equal: 5, less_than_equal: 2 } }),
      ".points",
      "greater_than_equal <= less_than_equal",
    ],
  ])("refuses %s at the condition's field, naming what fits", (_, presets, field, named) => {
    const refused = source(presets);
    expect(refused).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: `filterPresets.0.conditions.0${field}`,
      upstream: { collection: "todos" },
    });
    expect((refused as { reason?: string }).reason).toContain(named);
    // Only { equals: null } on a relationship has one reading.
    if (_ !== "equals null on a relationship's name")
      expect((refused as { repair: { params: object } }).repair.params).not.toHaveProperty(
        "rewrite",
      );
  });

  test("{ equals: null } on a relationship refuses with its one reading, { exists: false }, for each such condition", () => {
    const presets: JsonValue = [
      {
        label: "Loose",
        conditions: [{ project: { equals: null } }, { flagged: { equals: true } }],
      },
      { label: "Unfiled", conditions: [{ projectId: { equals: null } }] },
    ];
    const refused = source(presets);
    expect(refused).toMatchObject({ ok: false });
    expect((refused as { repair: { params: object } }).repair.params).toMatchObject({
      rewrite: {
        sent: literal(presets),
        applied: literal([
          {
            label: "Loose",
            conditions: [{ project: { exists: false } }, { flagged: { equals: true } }],
          },
          { label: "Unfiled", conditions: [{ projectId: { exists: false } }] },
        ]),
        rule: "filter-preset-exists",
        text: "filterPresets: { equals: null } on a relationship became { exists: false } (no linked record)",
      },
    });
    // Refused first at another operator, the reading would fix nothing that refused.
    const first = source([
      { label: "Some", conditions: [{ projectId: { in: ["p1"] } }] },
      { label: "Unfiled", conditions: [{ projectId: { equals: null } }] },
    ]);
    expect((first as { repair: { params: object } }).repair.params).not.toHaveProperty("rewrite");
  });

  test("a relationship by its name or stored key takes exists, completed to the stored key", () => {
    const presets = (field: string) => [
      { label: "No project", conditions: [{ [field]: { exists: false } }] },
      {
        label: "In a project",
        conditions: [{ [field]: { exists: true } }, { flagged: { equals: true } }],
      },
    ];
    expect(source(presets("project"))).toEqual({ ok: true, fill: literal(presets("projectId")) });
    expect(source(presets("projectId"))).toEqual({ ok: true, fill: literal(presets("projectId")) });
  });

  test("exists takes no other field: not the id, not a list of linked records", () => {
    expect(source(one({ id: { exists: false } }))).toMatchObject({
      ok: false,
      slot: "filterPresets.0.conditions.0.id",
    });
    const projects = libraryTemplateSourceV1(
      table,
      slot,
      {
        collection: literal("projects"),
        filterPresets: literal(one({ todos: { exists: false } })),
      },
      schema,
    );
    expect(projects).toMatchObject({ ok: false, slot: "filterPresets.0.conditions.0.todos" });
  });

  test.each([
    ["a non-array", { label: "x", conditions: [] }, "filterPresets"],
    ["a member other than label and conditions", [{ ...OVERDUE, color: "red" }], "filterPresets.0"],
    ["an empty label", [{ ...OVERDUE, label: " " }], "filterPresets.0.label"],
    ["no conditions", [{ label: "Nothing", conditions: [] }], "filterPresets.0.conditions"],
    [
      "a condition over two fields",
      one({ status: { in: ["todo"] }, flagged: { equals: true } }),
      "filterPresets.0.conditions.0",
    ],
  ])("refuses %s at its path", (_, presets, at) => {
    expect(source(presets as JsonValue)).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: at,
    });
  });

  test("a RecordList fill refuses a bad preset at its path", () => {
    const fill = (presets: JsonValue) =>
      libraryTemplateFillsV1(
        table,
        {
          collection: literal("todos"),
          titleField: { kind: "field-path", path: ["title"] },
          presentation: literal("table"),
          filterPresets: literal(presets),
        },
        schema,
        libraryTemplateIdentityV1(loaded),
      );
    expect(fill([OVERDUE])).toMatchObject({
      ok: true,
      fills: { filterPresets: literal([OVERDUE]) },
    });
    expect(fill(one({ points: { days: { to: 0 } } }))).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "filterPresets.0.conditions.0.points",
    });
  });
});
