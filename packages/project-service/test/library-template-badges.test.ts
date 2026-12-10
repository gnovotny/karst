/** RecordList's `badges` slot (source `badge-fields`): its check over the schema and the fill it prints. */
import { describe, expect, test } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { fillTemplate, type TemplateFillValue, type TemplateSlotTable } from "@karst/nf-transform";
import type { JsonValue } from "@karst/nf-core";
import {
  libraryTemplateFillsV1,
  libraryTemplateIdentityV1,
  libraryTemplateSourceV1,
  loadLibraryTemplatesV1,
  type LibraryTemplateSourceFactsV1,
} from "../src/library-templates.js";
import { filledModuleText } from "./helpers/filled-module";

const loaded = loadLibraryTemplatesV1(libraryTemplateRecords());
const literal = (value: JsonValue): TemplateFillValue => ({ kind: "literal", value });
const schema = {
  generation: "badges",
  routeLinks: [],
  collections: {
    menu: {
      key: "menu",
      descriptors: {
        name: { type: "text", required: true },
        vegan: { type: "boolean", required: false },
        seasonal: { type: "boolean", required: false },
        price: { type: "number", required: false },
      },
    },
    notes: { key: "notes", descriptors: { body: { type: "text", required: true } } },
  },
} as LibraryTemplateSourceFactsV1;

const table = loaded.templates.get("RecordList")!.table as TemplateSlotTable;
const slot = table.slots.find((row) => row.id === "badges")!;
const source = (badges?: JsonValue, collection = "menu") =>
  libraryTemplateSourceV1(
    table,
    slot,
    {
      collection: literal(collection),
      ...(badges === undefined ? {} : { badges: literal(badges) }),
    },
    schema,
  );
const PLANT = { field: "vegan", label: "Plant-based" };

describe("RecordList badges slot", () => {
  test("is an optional list over the collection that admits boolean fields, each once", () => {
    expect(slot).toMatchObject({
      kind: "literal",
      from: "badge-fields",
      dependsOn: ["collection"],
      required: false,
    });
    expect(source()).toEqual({ ok: true });
    const two = [PLANT, { field: "seasonal", label: "Seasonal" }];
    expect(source(two)).toEqual({ ok: true, fill: literal(two) });
    expect(source([])).toEqual({ ok: true, fill: literal([]) });
  });

  test.each([
    ["a non-list", PLANT, "badges", "badges is a list of { field, label }"],
    ["another member", [{ ...PLANT, tone: "success" }], "badges.0", "a badge is { field, label }"],
    [
      "a text field",
      [{ field: "name", label: "Named" }],
      "badges.0.field",
      "field is a boolean field of menu, each once: vegan, seasonal",
    ],
    [
      "an unknown field",
      [{ field: "vegetarian", label: "Veggie" }],
      "badges.0.field",
      "vegan, seasonal",
    ],
    ["a field twice", [PLANT, { ...PLANT, label: "Vegan" }], "badges.1.field", "each once"],
    ["a blank label", [{ field: "vegan", label: " " }], "badges.0.label", "non-empty text"],
  ])("refuses %s at its path, naming what fits", (_, badges, at, reason) => {
    expect(source(badges as JsonValue)).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: at,
      reason: expect.stringContaining(reason),
    });
  });

  test("over a collection with no boolean field, says so", () => {
    expect(source([{ field: "body", label: "Long" }], "notes")).toMatchObject({
      ok: false,
      slot: "badges.0.field",
      reason: "notes has no boolean field: add one or omit badges",
    });
  });

  test("a filled list passes its badges to RecordListView", async () => {
    const done = libraryTemplateFillsV1(
      table,
      {
        collection: literal("menu"),
        titleField: { kind: "field-path", path: ["name"] },
        presentation: literal("cards"),
        badges: literal([PLANT]),
      },
      schema,
      libraryTemplateIdentityV1(loaded),
    );
    if (!done.ok) throw new Error(JSON.stringify(done));
    const text = await filledModuleText(
      fillTemplate(table, done.fills, { program: null, instanceKey: "menu" }),
    );
    expect(text).toContain('badges={[{ field: "vegan", label: "Plant-based" }]}');
  });
});
