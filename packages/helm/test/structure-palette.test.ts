import { describe, expect, test } from "vitest";
import { formatAuthoredSiteHandle, type AuthoredSiteAddress } from "@karst/atlas";
import { ownApplicationWriteRequestV1 } from "@karst/authoring-surface/application-projection-contract";
import type { TemplateLiteralJsonV1 } from "@karst/authoring-surface/source-target-contract";
import type {
  ApplicationElementFactsV1,
  ApplicationRenderScopeV1,
  ApplicationTemplateSlotV1,
} from "../src/projection-protocol";
import {
  keepStructurePaletteChoicesV1,
  lowerStructurePaletteFormV1,
  structurePaletteEnterV1,
  structurePaletteFillAtV1,
  structurePaletteFreeParamV1,
  structurePaletteGroupsV1,
  structurePaletteItemsV1,
  structurePaletteJsxChoicesV1,
  structurePaletteProblemsByRowV1,
  structurePaletteSlotRuleV1,
  withStructurePaletteFillV1,
  type ApplicationCatalogBlueprintReadV1,
  type ApplicationCatalogListedV1,
  type ApplicationCatalogRecipeReadV1,
  type ApplicationCatalogTemplateReadV1,
  type StructurePaletteFormV1,
  type StructurePaletteJsxPositionV1,
  type StructurePaletteLoweringV1,
  type StructurePaletteTemplateItemV1,
} from "../src/panel/structure-palette";

const ROSTER = `b3:${"1".repeat(32)}` as const;
const at = (siteId: string): AuthoredSiteAddress =>
  ({
    rosterId: ROSTER,
    ref: {
      container: {
        kind: "declaration",
        declaration: { scope: "module", modulePath: "src/card.tsx", localName: "Card" },
      },
      siteId,
    },
  }) as AuthoredSiteAddress;

// The selected `<p>` inside Card's `<section>`.
const SECTION = at("s1");
const P = at("s3");
const facts = (over: Partial<ApplicationElementFactsV1> = {}): ApplicationElementFactsV1 => ({
  address: P,
  tag: { kind: "intrinsic", tag: "p" },
  attributes: [],
  spread: false,
  content: { kind: "text", text: "Body" },
  holder: { kind: "element", parent: SECTION },
  writable: true,
  executor: "esm",
  renderScope: { scope: "once" },
  slots: [],
  ...over,
});

/** The entries of a lowering that lowered; they pass the real `application_write` request owner the route runs. */
const entries = (lowered: StructurePaletteLoweringV1) => {
  expect(lowered, JSON.stringify(lowered)).toMatchObject({ kind: "entries" });
  const operations = (lowered as Extract<StructurePaletteLoweringV1, { kind: "entries" }>)
    .operations;
  expect(operations).toHaveLength(1);
  return {
    operations,
    owned: ownApplicationWriteRequestV1(JSON.parse(JSON.stringify({ operations }))).operations,
  };
};
const problems = (lowered: StructurePaletteLoweringV1) => {
  expect(lowered.kind).toBe("blocked");
  return (lowered as Extract<StructurePaletteLoweringV1, { kind: "blocked" }>).problems;
};

const slot = (
  id: string,
  kind: ApplicationTemplateSlotV1["kind"],
  over: Partial<ApplicationTemplateSlotV1> = {},
): ApplicationTemplateSlotV1 => ({
  id,
  kind,
  required: true,
  type: "string",
  dependsOn: [],
  ...over,
});

const LISTED: ApplicationCatalogListedV1 = {
  kind: "listed",
  diagnostics: [],
  templates: [
    {
      template: { library: "Badge" },
      description: "A badge",
      requiredSlots: [],
      placements: ["route", "new-module", "existing-module", "jsx"],
    },
    {
      template: { project: { path: "src/panel.tsx", export: "Panel" } },
      description: null,
      requiredSlots: [],
      placements: ["route", "new-module", "existing-module", "jsx"],
    },
    {
      template: { library: "CollectionPage" },
      description: null,
      page: { kind: "collection" },
      requiredSlots: [],
      placements: ["route"],
    },
    {
      template: { library: "AppShell" },
      description: null,
      page: { kind: "layout" },
      requiredSlots: [],
      placements: ["route"],
    },
    {
      template: { library: "Collection" },
      description: null,
      collection: { nameSlot: "name" },
      requiredSlots: [],
      placements: ["new-module"],
    },
    {
      template: { library: "FieldSwitch" },
      description: null,
      requiredSlots: [],
      placements: ["route", "new-module", "existing-module", "jsx"],
    },
    {
      template: { library: "FieldCase" },
      description: null,
      requiredSlots: [],
      placements: [],
      partOf: [{ template: "FieldSwitch", slot: "cases" }],
    },
    {
      template: { library: "formatDate" },
      description: null,
      requiredSlots: [],
      placements: ["new-module", "existing-module"],
    },
  ],
  blueprints: [
    {
      blueprint: "CRUD",
      description: "List and record pages",
      params: [],
      targets: ["project", "program"],
    },
    { blueprint: "ProgramOnly", description: "", params: [], targets: ["program"] },
  ],
  recipes: [{ recipe: "TaskArea", description: "A task area", params: [] }],
};
const ITEMS = structurePaletteItemsV1(LISTED);
const item = (name: string) =>
  ITEMS.find(
    (row) => "template" in row && "library" in row.template && row.template.library === name,
  );
const templateItem = (name: string) => item(name) as StructurePaletteTemplateItemV1;
const readOf = (
  template: StructurePaletteTemplateItemV1["template"],
  slots: readonly ApplicationTemplateSlotV1[] = [],
): ApplicationCatalogTemplateReadV1 => ({
  kind: "read",
  template,
  description: null,
  slots,
  diagnostics: [],
});
const jsxForm = (
  template: StructurePaletteTemplateItemV1,
  position: StructurePaletteJsxPositionV1,
  element = facts(),
  definitionMode = false,
  fills = {},
  read = readOf(template.template),
): StructurePaletteFormV1 => ({
  kind: "template",
  item: template,
  read,
  fills,
  placement: { kind: "jsx", at: { element, position }, definitionMode },
});

describe("palette items", () => {
  test("each listed kind becomes its item with the one placement the palette lowers it to", () => {
    expect(
      ITEMS.map((row) => (row.kind === "template" ? [row.role, row.placement] : [row.kind])),
    ).toEqual([
      ["element", "jsx"],
      ["element", "jsx"],
      ["page", "route"],
      ["page", "route"],
      ["collection", "new-module"],
      ["element", "jsx"],
      ["part"],
      ["blueprint"],
      ["recipe"],
    ]);
    expect(item("AppShell")).toMatchObject({ layout: true });
    // A module template the palette has no placement for, and a blueprint the project cannot hold, are not offered.
    expect(item("formatDate")).toBeUndefined();
    expect(ITEMS.some((row) => row.kind === "blueprint" && row.blueprint === "ProgramOnly")).toBe(
      false,
    );
  });
});

describe("picker groups", () => {
  const shown = (query: string) =>
    structurePaletteGroupsV1(ITEMS, query).map(({ group, rows }) => [
      group,
      rows.map(({ name, chips }) => [name, ...chips].join(" | ")),
    ]);

  test("each item is in its group, in catalog order, with where it comes from or goes", () => {
    expect(shown("")).toEqual([
      ["elements", ["Badge | library", "Panel | src/panel.tsx", "FieldSwitch | library"]],
      ["pages", ["CollectionPage | library", "AppShell | library | layout"]],
      ["modules", ["Collection | library"]],
      ["assemblies", ["CRUD"]],
      ["recipes", ["TaskArea"]],
      ["parts", ["FieldCase | library | goes into FieldSwitch.cases"]],
    ]);
  });

  test("every word of a query matches a name, a chip or a description; empty groups go", () => {
    expect(shown("  PANEL  ")).toEqual([["elements", ["Panel | src/panel.tsx"]]]);
    expect(shown("record pages")).toEqual([["assemblies", ["CRUD"]]]);
    expect(shown("fieldswitch cases")).toEqual([
      ["parts", ["FieldCase | library | goes into FieldSwitch.cases"]],
    ]);
    expect(shown("badge layout")).toEqual([]);
  });
});

describe("picker keys", () => {
  const enter = (query: string) => {
    const item = structurePaletteEnterV1(structurePaletteGroupsV1(ITEMS, query), query);
    return item === null ? null : [item.kind, item.description ?? null];
  };

  test("Enter takes the first match that can be chosen, never a part, and only once something is typed", () => {
    expect(enter("field")?.[0]).toBe("template");
    expect(structurePaletteEnterV1(structurePaletteGroupsV1(ITEMS, "field"), "field")).toBe(
      structurePaletteGroupsV1(ITEMS, "fieldswitch")[0]!.rows[0]!.item,
    );
    expect(enter("fieldswitch cases")).toBeNull();
    expect(enter("")).toBeNull();
    expect(enter("   ")).toBeNull();
    expect(enter("nothing matches this")).toBeNull();
  });
});

describe("form problems by row", () => {
  test("a slot, parameter, part or placement problem goes under its row; the rest above the footer", () => {
    const required = (field: string) => ({ field, reason: "required" as const });
    const { rows, form } = structurePaletteProblemsByRowV1([
      required("fills.title"),
      { field: "fills.title", reason: "waiting", waitingFor: ["tone"] },
      required("params.currency"),
      required("placements.summary"),
      required("placement"),
      { field: "template", reason: "stale-read" },
      { field: "read", reason: "diagnostics" },
    ]);
    expect(
      [...rows].map(([field, list]) => [field, list.map((problem) => problem.reason)]),
    ).toEqual([
      ["fills.title", ["required", "waiting"]],
      ["params.currency", ["required"]],
      ["placements.summary", ["required"]],
      ["placement", ["required"]],
    ]);
    expect(form.map((problem) => problem.field)).toEqual(["template", "read"]);
  });
});

describe("jsx placements from the selection", () => {
  test("an element template is placed inside, before and after the selection", () => {
    const badge = templateItem("Badge");
    const inside = entries(lowerStructurePaletteFormV1(jsxForm(badge, "first")));
    expect(inside.operations[0]).toEqual({
      kind: "instance.create",
      template: { library: "Badge" },
      fills: {},
      placement: { kind: "jsx", parent: formatAuthoredSiteHandle(P), placement: { kind: "first" } },
    });
    expect(inside.owned[0]).toMatchObject({
      placement: { kind: "jsx", parent: P, placement: { kind: "first" } },
    });
    expect(entries(lowerStructurePaletteFormV1(jsxForm(badge, "last"))).owned[0]).toMatchObject({
      placement: { parent: P, placement: { kind: "last" } },
    });
    for (const position of ["before", "after"] as const) {
      const beside = entries(lowerStructurePaletteFormV1(jsxForm(badge, position)));
      expect(beside.operations[0]).toMatchObject({
        placement: {
          kind: "jsx",
          parent: formatAuthoredSiteHandle(SECTION),
          placement: { kind: position, sibling: formatAuthoredSiteHandle(P) },
        },
      });
      expect(beside.owned[0]).toMatchObject({
        placement: { parent: SECTION, placement: { kind: position, sibling: P } },
      });
    }
    // A fragment holder takes siblings the same way; a project template lowers alike.
    const fragment = facts({ holder: { kind: "fragment", parent: at("s2") } });
    expect(
      entries(lowerStructurePaletteFormV1(jsxForm(templateItem("Badge"), "after", fragment)))
        .owned[0],
    ).toMatchObject({ placement: { parent: at("s2") } });
    const panel = ITEMS.find(
      (row) => row.kind === "template" && "project" in row.template,
    ) as StructurePaletteTemplateItemV1;
    expect(entries(lowerStructurePaletteFormV1(jsxForm(panel, "last"))).owned[0]).toMatchObject({
      template: { project: { path: "src/panel.tsx", export: "Panel" } },
    });
  });

  test("sibling placements are disabled with the reason when the holder is other; an unwritable module disables every one", () => {
    const root = facts({ holder: { kind: "other" } });
    expect(
      structurePaletteJsxChoicesV1(root).map((choice) => [
        choice.position,
        choice.enabled ? "enabled" : choice.reason,
      ]),
    ).toEqual([
      ["first", "enabled"],
      ["last", "enabled"],
      ["before", "holder-other"],
      ["after", "holder-other"],
    ]);
    expect(
      problems(lowerStructurePaletteFormV1(jsxForm(templateItem("Badge"), "before", root))),
    ).toEqual([{ field: "placement", reason: "holder-other" }]);
    expect(
      entries(lowerStructurePaletteFormV1(jsxForm(templateItem("Badge"), "first", root)))
        .operations,
    ).toHaveLength(1);
    expect(
      structurePaletteJsxChoicesV1(facts({ writable: false })).every(
        (choice) => !choice.enabled && choice.reason === "unwritable",
      ),
    ).toBe(true);
  });

  test("an insertion into a parent that does not render once needs definition mode", () => {
    const scopes: readonly ApplicationRenderScopeV1[] = [
      { scope: "repeated", reason: "loop" },
      { scope: "repeated", reason: "uses" },
      { scope: "unknown", reason: "callback" },
    ];
    expect(
      structurePaletteJsxChoicesV1(facts()).every(
        (choice) => choice.enabled && !choice.needsDefinitionMode,
      ),
    ).toBe(true);
    // Inside a component, how often its children render is the component's: unproven, so the mode is needed even at once.
    const card = facts({
      tag: { kind: "project", tag: "Card", component: { path: "src/card.tsx", name: "Card" } },
    });
    expect(
      structurePaletteJsxChoicesV1(card).map((choice) => [
        choice.position,
        choice.enabled && choice.needsDefinitionMode,
      ]),
    ).toEqual([
      ["first", true],
      ["last", true],
      ["before", false],
      ["after", false],
    ]);
    expect(
      problems(lowerStructurePaletteFormV1(jsxForm(templateItem("Badge"), "first", card))),
    ).toEqual([{ field: "placement", reason: "definition-mode" }]);
    for (const renderScope of scopes) {
      const repeated = facts({ renderScope });
      expect(
        structurePaletteJsxChoicesV1(repeated).every(
          (choice) => choice.enabled && choice.needsDefinitionMode,
        ),
      ).toBe(true);
      expect(
        problems(lowerStructurePaletteFormV1(jsxForm(templateItem("Badge"), "last", repeated))),
      ).toEqual([{ field: "placement", reason: "definition-mode" }]);
      // The mode adds no field to the entry: instance.create renders wherever its parent does.
      expect(
        entries(lowerStructurePaletteFormV1(jsxForm(templateItem("Badge"), "last", repeated, true)))
          .operations[0],
      ).not.toHaveProperty("scope");
    }
  });
});

describe("route and module placements", () => {
  test("a page template takes a route placement and a collection preset a new module", () => {
    const page = templateItem("CollectionPage");
    const routed = entries(
      lowerStructurePaletteFormV1({
        kind: "template",
        item: page,
        read: readOf(page.template),
        fills: {},
        placement: { kind: "route", path: "src/pages/clients.tsx", routePath: "/clients" },
      }),
    );
    expect(routed.owned[0]).toEqual({
      kind: "instance.create",
      template: { library: "CollectionPage" },
      fills: {},
      placement: { kind: "route", path: "src/pages/clients.tsx", routePath: "/clients" },
    });
    const preset = templateItem("Collection");
    const fills = { name: { kind: "literal", value: "clients" } } as const;
    const created = entries(
      lowerStructurePaletteFormV1({
        kind: "template",
        item: preset,
        read: readOf(preset.template, [slot("name", "literal", { literal: { kind: "string" } })]),
        fills,
        placement: { kind: "new-module", path: "src/clients.ts" },
      }),
    );
    expect(created.owned[0]).toEqual({
      kind: "instance.create",
      template: { library: "Collection" },
      fills,
      placement: { kind: "new-module", path: "src/clients.ts" },
    });

    // Neither takes the other's placement or a JSX one; a layout page takes a route with only its module path.
    expect(problems(lowerStructurePaletteFormV1(jsxForm(page, "last")))).toEqual([
      { field: "placement", reason: "placement" },
    ]);
    expect(
      problems(
        lowerStructurePaletteFormV1({
          kind: "template",
          item: preset,
          read: readOf(preset.template),
          fills: {},
          placement: { kind: "route", path: "src/clients.tsx" },
        }),
      ),
    ).toEqual([{ field: "placement", reason: "placement" }]);
    const shell = templateItem("AppShell");
    expect(
      problems(
        lowerStructurePaletteFormV1({
          kind: "template",
          item: shell,
          read: readOf(shell.template),
          fills: {},
          placement: { kind: "route", path: "src/shell.tsx", routePath: "/app" },
        }),
      ),
    ).toEqual([{ field: "placement", reason: "placement" }]);
    expect(
      entries(
        lowerStructurePaletteFormV1({
          kind: "template",
          item: shell,
          read: readOf(shell.template),
          fills: {},
          placement: { kind: "route", path: "src/shell.tsx" },
        }),
      ).operations,
    ).toHaveLength(1);
  });
});

describe("slot forms", () => {
  test("a family part is offered only inside its family's slot", () => {
    expect(item("FieldCase")).toEqual({
      kind: "part",
      template: { library: "FieldCase" },
      description: null,
      partOf: [{ template: "FieldSwitch", slot: "cases" }],
    });
    expect(
      ITEMS.some(
        (row) =>
          row.kind === "template" &&
          "library" in row.template &&
          row.template.library === "FieldCase",
      ),
    ).toBe(false);

    const family = templateItem("FieldSwitch");
    const cases = slot("cases", "child-list", {
      type: null,
      templates: ["FieldCase"],
      candidates: [{ value: { library: "FieldCase" } }],
    });
    expect(structurePaletteSlotRuleV1(cases)).toEqual({
      kind: "choose",
      choices: [{ value: { library: "FieldCase" } }],
    });
    let fills = withStructurePaletteFillV1({}, "cases", {
      kind: "child-list",
      items: [{ template: { library: "FieldCase" }, fills: {} }],
    });
    fills = withStructurePaletteFillV1(fills, "cases[0]/label", { kind: "literal", value: "Open" });
    expect(structurePaletteFillAtV1(fills, "cases[0]/label")).toEqual({
      kind: "literal",
      value: "Open",
    });
    const read = readOf(family.template, [
      cases,
      slot("cases[0]/label", "literal", { literal: { kind: "string" } }),
    ]);
    const lowered = entries(
      lowerStructurePaletteFormV1(jsxForm(family, "last", facts(), false, fills, read)),
    );
    expect(lowered.owned[0]).toMatchObject({
      fills: {
        cases: {
          kind: "child-list",
          items: [
            {
              template: { library: "FieldCase" },
              fills: { label: { kind: "literal", value: "Open" } },
            },
          ],
        },
      },
    });

    // Another template's child slot does not list it, so it is no candidate there.
    const badge = templateItem("Badge");
    const icon = slot("icon", "child-template", {
      required: false,
      candidates: [{ value: { library: "Icon" } }],
    });
    expect(
      problems(
        lowerStructurePaletteFormV1(
          jsxForm(
            badge,
            "last",
            facts(),
            false,
            { icon: { kind: "child-template", template: { library: "FieldCase" }, fills: {} } },
            readOf(badge.template, [icon]),
          ),
        ),
      ),
    ).toEqual([{ field: "fills.icon", reason: "not-a-candidate" }]);
  });

  test("a slot waiting on its upstream is not fillable until the upstream is", () => {
    const list = templateItem("Badge");
    const unfilled = readOf(list.template, [
      slot("collection", "literal", { candidates: [{ value: "clients" }] }),
      slot("titleField", "field-path", {
        type: null,
        dependsOn: ["collection"],
        waitingFor: ["collection"],
      }),
    ]);
    expect(structurePaletteSlotRuleV1(unfilled.slots[1]!)).toEqual({
      kind: "waiting",
      waitingFor: ["collection"],
    });
    expect(
      problems(
        lowerStructurePaletteFormV1(
          jsxForm(
            list,
            "last",
            facts(),
            false,
            { titleField: { kind: "field-path", path: ["name"] } },
            unfilled,
          ),
        ),
      ),
    ).toEqual([
      { field: "fills.collection", reason: "required" },
      { field: "fills.titleField", reason: "waiting", waitingFor: ["collection"] },
    ]);
    expect(
      problems(
        lowerStructurePaletteFormV1(
          jsxForm(
            list,
            "last",
            facts(),
            false,
            { collection: { kind: "literal", value: "clients" } },
            unfilled,
          ),
        ),
      ),
    ).toEqual([{ field: "fills.titleField", reason: "required", waitingFor: ["collection"] }]);
    // Read again under the collection: the field lists its candidates and the form lowers.
    const filled = readOf(list.template, [
      slot("collection", "literal", { candidates: [{ value: "clients" }] }),
      slot("titleField", "field-path", {
        dependsOn: ["collection"],
        candidates: [{ value: "name", type: "string" }],
      }),
    ]);
    const fills = {
      collection: { kind: "literal", value: "clients" },
      titleField: { kind: "field-path", path: ["name"] },
    } as const;
    expect(
      entries(lowerStructurePaletteFormV1(jsxForm(list, "last", facts(), false, fills, filled)))
        .owned[0],
    ).toMatchObject({ fills });
  });

  test("a data slot accepts only listed candidates; one that lists none is not fillable", () => {
    const badge = templateItem("Badge");
    const read = readOf(badge.template, [
      slot("collection", "literal", { candidates: [{ value: "clients" }] }),
      slot("titleField", "field-path", { candidates: [{ value: "name", type: "string" }] }),
      slot("row", "scope-binding", {
        required: false,
        candidates: [{ value: "item", type: "() => Client" }],
      }),
      slot("load", "external-reference", { required: false }),
      slot("columns", "literal", {
        required: false,
        rowKeys: { kind: "array", members: [] },
        candidates: [{ value: "name" }],
      }),
      slot("label", "literal", { required: false, literal: { kind: "string" } }),
    ]);
    const lower = (fills: object) =>
      lowerStructurePaletteFormV1(jsxForm(badge, "last", facts(), false, fills, read));
    const listed = {
      collection: { kind: "literal", value: "clients" },
      titleField: { kind: "field-path", path: ["name"] },
    };
    // Free slots take any value of their kind: a label's text, row keys whose names the candidates inform.
    expect(
      entries(
        lower({
          ...listed,
          row: { kind: "scope-binding", name: "item" },
          label: { kind: "literal", value: "Any text" },
          columns: { kind: "literal", value: [{ key: "name" }] },
        }),
      ).operations,
    ).toHaveLength(1);
    expect(
      problems(
        lower({
          ...listed,
          collection: { kind: "literal", value: "invoices" },
          titleField: { kind: "field-path", path: ["email"] },
          row: { kind: "scope-binding", name: "other" },
          load: { kind: "external-reference", module: "src/server/load.ts", export: "load" },
        }),
      ),
    ).toEqual([
      { field: "fills.collection", reason: "not-a-candidate" },
      { field: "fills.titleField", reason: "not-a-candidate" },
      { field: "fills.row", reason: "not-a-candidate" },
      { field: "fills.load", reason: "unfillable" },
    ]);
    // An expression in place of a listed field is no candidate either.
    expect(
      problems(lower({ ...listed, titleField: { kind: "expression", source: "row.name" } })),
    ).toEqual([{ field: "fills.titleField", reason: "not-a-candidate" }]);
    // A read that names a refused value blocks the form.
    expect(
      problems(
        lowerStructurePaletteFormV1(
          jsxForm(badge, "last", facts(), false, listed, {
            ...read,
            diagnostics: [
              {
                code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
                fault: "user",
                message: "not a listed candidate",
              },
            ],
          }),
        ),
      ),
    ).toEqual([{ field: "read", reason: "diagnostics" }]);
  });
});

describe("blueprints and recipes", () => {
  const CRUD: ApplicationCatalogBlueprintReadV1 = {
    kind: "blueprint",
    blueprint: "CRUD",
    description: "",
    targets: ["project"],
    diagnostics: [],
    params: [
      { name: "collection", kind: "collection" },
      { name: "picker", kind: "component", optional: true },
      {
        name: "titleField",
        kind: "field",
        of: "collection",
        candidates: [{ value: "name" }],
      },
      { name: "withRecordPage", kind: "toggle", default: false },
    ],
    parts: [
      { part: "data", template: "Collection", placement: "module" },
      { part: "list", template: "RecordList", placement: "component" },
      { part: "record", template: "RecordPage", placement: "route", when: "withRecordPage" },
      { part: "card", template: "RecordCard", placement: "component", when: "withRecordPage" },
    ],
  };
  const params = { collection: "clients", titleField: "name" };

  test("a blueprint takes its component parts' placements from the selection", () => {
    const lowered = entries(
      lowerStructurePaletteFormV1({
        kind: "blueprint",
        read: CRUD,
        params,
        element: facts(),
        positions: { list: "after" },
        definitionMode: false,
      }),
    );
    expect(lowered.operations[0]).toEqual({
      kind: "assembly.create",
      blueprint: "CRUD",
      params,
      placements: {
        list: {
          kind: "jsx",
          parent: formatAuthoredSiteHandle(SECTION),
          placement: { kind: "after", sibling: formatAuthoredSiteHandle(P) },
        },
      },
    });
    expect(lowered.owned[0]).toMatchObject({
      placements: { list: { parent: SECTION, placement: { kind: "after", sibling: P } } },
    });
    // The card part is created only with withRecordPage; then it needs its placement too.
    const both = { ...params, withRecordPage: true };
    expect(
      problems(
        lowerStructurePaletteFormV1({
          kind: "blueprint",
          read: CRUD,
          params: both,
          element: facts(),
          positions: { list: "after" },
          definitionMode: false,
        }),
      ),
    ).toEqual([{ field: "placements.card", reason: "required" }]);
    expect(
      entries(
        lowerStructurePaletteFormV1({
          kind: "blueprint",
          read: CRUD,
          params: both,
          element: facts(),
          positions: { list: "after", card: "first" },
          definitionMode: false,
        }),
      ).owned[0],
    ).toMatchObject({
      placements: { list: { parent: SECTION }, card: { parent: P, placement: { kind: "first" } } },
    });
    // A position picked while the toggle was on, then the toggle turned off: the off part's
    // placement is not sent, since the write refuses a placement for a part it does not create.
    expect(
      entries(
        lowerStructurePaletteFormV1({
          kind: "blueprint",
          read: CRUD,
          params: { ...params, withRecordPage: false },
          element: facts(),
          positions: { list: "after", card: "first" },
          definitionMode: false,
        }),
      ).operations[0],
    ).toEqual({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: { ...params, withRecordPage: false },
      placements: {
        list: {
          kind: "jsx",
          parent: formatAuthoredSiteHandle(SECTION),
          placement: { kind: "after", sibling: formatAuthoredSiteHandle(P) },
        },
      },
    });
    // Nor is it checked: an off part's stale position blocks nothing without a selection.
    expect(
      problems(
        lowerStructurePaletteFormV1({
          kind: "blueprint",
          read: CRUD,
          params,
          positions: { card: "first" },
          definitionMode: false,
        }),
      ),
    ).toEqual([{ field: "placements.list", reason: "selection" }]);
    // A part kept while an optional parameter is given needs its placement only then.
    const gated: ApplicationCatalogBlueprintReadV1 = {
      ...CRUD,
      parts: [
        ...CRUD.parts,
        { part: "chooser", template: "RecordCard", placement: "component", when: "picker" },
      ],
    };
    const lowerGated = (given: Record<string, TemplateLiteralJsonV1>) =>
      lowerStructurePaletteFormV1({
        kind: "blueprint",
        read: gated,
        params: { ...params, ...given },
        element: facts(),
        positions: { list: "after" },
        definitionMode: false,
      });
    expect(entries(lowerGated({})).operations).toHaveLength(1);
    expect(
      problems(lowerGated({ picker: { module: "src/picker.tsx", export: "Picker" } })).filter(
        (found) => found.field.startsWith("placements."),
      ),
    ).toEqual([{ field: "placements.chooser", reason: "required" }]);

    // Without a selection, beside an other-held element, into a repeated parent without the mode, or with an unlisted field: blocked.
    expect(
      problems(
        lowerStructurePaletteFormV1({
          kind: "blueprint",
          read: CRUD,
          params,
          positions: {},
          definitionMode: false,
        }),
      ),
    ).toEqual([{ field: "placements.list", reason: "selection" }]);
    expect(
      problems(
        lowerStructurePaletteFormV1({
          kind: "blueprint",
          read: CRUD,
          params,
          element: facts({ holder: { kind: "other" } }),
          positions: { list: "before" },
          definitionMode: false,
        }),
      ),
    ).toEqual([{ field: "placements.list", reason: "holder-other" }]);
    expect(
      problems(
        lowerStructurePaletteFormV1({
          kind: "blueprint",
          read: CRUD,
          params,
          element: facts({ renderScope: { scope: "repeated", reason: "uses" } }),
          positions: { list: "last" },
          definitionMode: false,
        }),
      ),
    ).toEqual([{ field: "placements.list", reason: "definition-mode" }]);
    expect(
      problems(
        lowerStructurePaletteFormV1({
          kind: "blueprint",
          read: CRUD,
          params: { ...params, titleField: "email" },
          element: facts(),
          positions: { list: "last" },
          definitionMode: false,
        }),
      ),
    ).toEqual([{ field: "params.titleField", reason: "not-a-candidate" }]);
  });

  test("a recipe expands from its read-recipe parameters", () => {
    const read: ApplicationCatalogRecipeReadV1 = {
      kind: "recipe",
      recipe: "StatusBoard",
      description: "",
      area: { of: "area" },
      diagnostics: [],
      params: [
        { name: "area", kind: "area", candidates: [{ value: "crm" }] },
        { name: "title", kind: "text", default: "Board" },
        {
          name: "status",
          kind: "field",
          of: "collection",
          waitingFor: ["collection"],
        },
        { name: "collection", kind: "collection", fromArea: true },
      ],
    };
    expect(
      problems(
        lowerStructurePaletteFormV1({
          kind: "recipe",
          read,
          params: { area: "sales", status: "stage" },
        }),
      ),
    ).toEqual([
      { field: "params.area", reason: "not-a-candidate" },
      { field: "params.status", reason: "waiting", waitingFor: ["collection"] },
      { field: "params.collection", reason: "required" },
    ]);
    const ready: ApplicationCatalogRecipeReadV1 = {
      ...read,
      params: [
        read.params[0]!,
        read.params[1]!,
        {
          name: "status",
          kind: "field",
          of: "collection",
          candidates: [{ value: "stage" }],
        },
        {
          name: "collection",
          kind: "collection",
          fromArea: true,
          candidates: [{ value: "deals" }],
        },
      ],
    };
    const values = { area: "crm", collection: "deals", status: "stage", title: "Pipeline" };
    expect(
      entries(lowerStructurePaletteFormV1({ kind: "recipe", read: ready, params: values })).owned,
    ).toEqual([{ kind: "recipe.expand", recipe: "StatusBoard", params: values }]);
  });
});

describe("free parameter text", () => {
  const param = (kind: string) => ({ name: "p", kind }) as never;

  test("a fields parameter is a JSON array of { name, type } objects, commas inside it kept", () => {
    const fields =
      '[{ "name": "name", "type": "text", "required": true }, { "name": "email", "type": "text" }]';
    expect(structurePaletteFreeParamV1(param("fields"), fields)).toEqual([
      { name: "name", type: "text", required: true },
      { name: "email", type: "text" },
    ]);
    // Not JSON, not an array of fields, or empty: no value yet.
    for (const text of ["name, email", '["name"]', '[{ "name": "x" }]', "[]", ""])
      expect(structurePaletteFreeParamV1(param("fields"), text)).toBeUndefined();
  });

  test("a json parameter is a JSON object or list; other JSON or text is no value yet", () => {
    expect(structurePaletteFreeParamV1(param("json"), '[{ "label": "Open" }]')).toEqual([
      { label: "Open" },
    ]);
    expect(
      structurePaletteFreeParamV1(param("json"), '{ "status": { "equals": "open" } }'),
    ).toEqual({ status: { equals: "open" } });
    for (const text of ['"open"', "3", "null", "{ status", ""])
      expect(structurePaletteFreeParamV1(param("json"), text)).toBeUndefined();
  });

  test("a number and a toggle parse; other kinds keep the text", () => {
    expect(structurePaletteFreeParamV1(param("number"), "3")).toBe(3);
    expect(structurePaletteFreeParamV1(param("number"), "x")).toBeUndefined();
    expect(structurePaletteFreeParamV1(param("toggle"), "false")).toBe(false);
    expect(structurePaletteFreeParamV1(param("text"), "a, b")).toBe("a, b");
  });
});

describe("chooser options across reads", () => {
  test("a read listing the same values keeps the option rows; another list replaces them", () => {
    const key = (row: { key: string }) => row.key;
    const first = [{ key: "clients" }, { key: "deals" }];
    expect(keepStructurePaletteChoicesV1(first, [{ key: "clients" }, { key: "deals" }], key)).toBe(
      first,
    );
    const grown = [{ key: "clients" }, { key: "deals" }, { key: "tasks" }];
    expect(keepStructurePaletteChoicesV1(first, grown, key)).toBe(grown);
    const reordered = [{ key: "deals" }, { key: "clients" }];
    expect(keepStructurePaletteChoicesV1(first, reordered, key)).toBe(reordered);
  });
});
