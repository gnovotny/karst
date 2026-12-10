import { describe, expect, test } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import type { TemplateFillValue, TemplateSlotTable } from "@karst/nf-transform";
import type { JsonValue } from "@karst/nf-core";
import {
  libraryTemplateFillsV1,
  libraryTemplateIdentityV1,
  loadLibraryTemplatesV1,
  type LibraryTemplateSourceFactsV1,
} from "../src/library-templates.js";

const loaded = loadLibraryTemplatesV1(libraryTemplateRecords());
const identify = libraryTemplateIdentityV1(loaded);
const table = loaded.templates.get("OpenRouteAction")!.table as TemplateSlotTable;
const literal = (value: JsonValue): TemplateFillValue => ({ kind: "literal", value });
const schema = (paramRoutes: readonly string[]): LibraryTemplateSourceFactsV1 => ({
  generation: "open-route",
  routeLinks: ["/"],
  paramRoutes,
  collections: {},
});
const fills = (route: string) => ({
  label: literal("Cook"),
  route: literal(route),
  rowId: { kind: "scope-binding", name: "rowId" } as TemplateFillValue,
});

describe("OpenRouteAction", () => {
  test("takes a project route with exactly one parameter", () => {
    const completed = libraryTemplateFillsV1(
      table,
      fills("/cook/:id"),
      schema(["/recipe/:id", "/cook/:id"]),
      identify,
    );
    expect(completed).toMatchObject({
      ok: true,
      fills: { route: literal("/cook/:id"), label: literal("Cook") },
    });
    // The rendered link (the row id in the parameter) is checked in the recipe browser journey.
  });

  test("refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED for a route that is not a one-parameter page, naming the candidates", () => {
    for (const [route, routes, reason] of [
      ["/cook/:slug", ["/cook/:id"], "/cook/:id"],
      ["/cook/:id", [], "no page whose route has exactly one parameter"],
    ] as const) {
      const refused = libraryTemplateFillsV1(table, fills(route), schema(routes), identify);
      expect(refused.ok).toBe(false);
      expect(JSON.stringify(refused)).toContain(reason);
    }
  });
});
