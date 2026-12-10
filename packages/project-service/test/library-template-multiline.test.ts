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
  generation: "multiline",
  routeLinks: [],
  collections: {
    recipe: {
      key: "recipe",
      descriptors: {
        name: { type: "text", required: true },
        instructions: { type: "text", required: false },
        prepMinutes: { type: "number", required: false },
      },
    },
  },
} as LibraryTemplateSourceFactsV1;

describe("form multiline slot", () => {
  for (const name of ["CreateRecordAction", "EditRecordAction"]) {
    const table = loaded.templates.get(name)!.table as TemplateSlotTable;
    const slot = table.slots.find((row) => row.id === "multiline")!;
    const source = (multiline?: JsonValue) =>
      libraryTemplateSourceV1(
        table,
        slot,
        {
          collection: literal("recipe"),
          ...(multiline === undefined ? {} : { multiline: literal(multiline) }),
        },
        schema,
      );

    test(`${name} takes the collection's text fields and may be omitted`, () => {
      expect(slot).toMatchObject({
        from: "text-fields",
        dependsOn: ["collection"],
        required: false,
      });
      expect(source()).toEqual({ ok: true });
      expect(source(["instructions", "name"])).toEqual({
        ok: true,
        fill: literal(["instructions", "name"]),
      });
    });

    test(`${name} refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED at a name that is not a text field, or repeats`, () => {
      for (const [value, at] of [
        [["prepMinutes"], "multiline[0]"],
        [["instructions", "missing"], "multiline[1]"],
        [["name", "name"], "multiline[1]"],
        ["instructions", "multiline"],
      ] as const) {
        expect(source(value as JsonValue)).toMatchObject({
          ok: false,
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          slot: at,
          upstream: { collection: "recipe" },
        });
      }
    });
  }
});
