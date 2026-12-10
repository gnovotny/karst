import { describe, expect, it } from "vitest";
import type { AuthoredSiteAddress } from "@karst/atlas";
import type { SourceTargetCatalogInstanceReadV1 } from "@karst/authoring-surface/source-target-contract";
import type {
  ApplicationElementFactsV1,
  ApplicationTemplateSlotV1,
} from "../src/projection-protocol";
import {
  planStructureInstanceEditV1,
  structureInstanceTemplateQueryV1,
} from "../src/panel/structure-edit-plan";
import {
  structureChildListAppendV1,
  structureInstanceSlotRowsV1,
  structureSlotLiteralOfV1,
} from "../src/panel/structure-instance-slots";
import type { ApplicationCatalogListedV1 } from "../src/panel/structure-palette";
import { basisOf } from "./projection-fixture";

const pin = `v:${"2".repeat(32)}`;
const instance = (
  fills: SourceTargetCatalogInstanceReadV1["record"]["fills"],
): SourceTargetCatalogInstanceReadV1 => ({
  record: {
    id: "i:badge1",
    item: "library:BadgeElement",
    version: pin,
    seal: `b3:${"0".repeat(32)}`,
    fills,
  },
  root: { path: "src/app.tsx", name: "Badge1" },
  members: [],
  status: { integrity: "clean", item: "resolved", upgrade: "none" },
});
const slot = (
  id: string,
  over: Partial<ApplicationTemplateSlotV1> = {},
): ApplicationTemplateSlotV1 => ({
  id,
  kind: "literal",
  required: false,
  type: null,
  dependsOn: [],
  ...over,
});

// BadgeElement inserted with `tone` alone: `round` and `children` were left empty.
const BADGE = instance({ tone: { kind: "literal", value: "info" } });
const BADGE_SLOTS = [
  slot("tone", {
    literal: { kind: "union", values: ["info", "warn"] },
    candidates: [{ value: "info" }, { value: "warn" }],
  }),
  slot("round", { literal: { kind: "boolean" } }),
  slot("children", { kind: "child-template", candidates: [{ value: { library: "Text" } }] }),
];

const at: AuthoredSiteAddress = {
  rosterId: `b3:${"a".repeat(32)}`,
  ref: {
    container: {
      kind: "declaration",
      declaration: { scope: "module", modulePath: "src/app.tsx", localName: "App" },
    },
    siteId: "s4",
  },
};
const OWNED: ApplicationElementFactsV1 = {
  address: at,
  tag: { kind: "catalog", tag: "Badge", component: "Badge" },
  attributes: [],
  spread: false,
  content: { kind: "none" },
  holder: { kind: "other" },
  writable: true,
  executor: "esm",
  renderScope: { scope: "once" },
  slots: [],
  mount: "i:badge1",
};

describe("instance slot rows", () => {
  it("lists every slot of the template, an empty literal slot with the control a filled one has", () => {
    expect(structureInstanceSlotRowsV1(BADGE, BADGE_SLOTS)).toEqual([
      {
        id: "tone",
        required: false,
        value: "info",
        control: { kind: "choose", choices: ["info", "warn"] },
      },
      {
        id: "round",
        required: false,
        value: undefined,
        control: { kind: "choose", choices: [true, false] },
      },
      {
        id: "children",
        required: false,
        value: undefined,
        control: { kind: "read-only", reason: "child", of: "child-template" },
      },
    ]);
    // Filled, `round` keeps the same control with its value.
    const filled = instance({ round: { kind: "literal", value: true } });
    expect(structureInstanceSlotRowsV1(filled, BADGE_SLOTS)[1]).toEqual({
      id: "round",
      required: false,
      value: true,
      control: { kind: "choose", choices: [true, false] },
    });
  });

  it("does not edit a slot recorded as anything but a literal, nor a data, expression or waiting slot", () => {
    const rows = structureInstanceSlotRowsV1(
      instance({
        title: { kind: "expression", nf: { kind: "Ident", atoms: ["x"] } },
        rows: { kind: "literal", value: ["a", "b"] },
      }),
      [
        slot("title", { literal: { kind: "string" } }),
        slot("rows"),
        slot("field", { kind: "field-path", candidates: [{ value: "name" }] }),
        slot("sort", { kind: "expression" }),
        slot("label", { literal: { kind: "string" }, waitingFor: ["field"] }),
        slot("count", { literal: { kind: "number" }, required: true }),
      ],
    );
    expect(rows.map((row) => [row.id, row.required, row.control])).toEqual([
      ["title", false, { kind: "read-only", reason: "recorded", of: "expression" }],
      ["rows", false, { kind: "read-only", reason: "structured", of: "literal" }],
      ["field", false, { kind: "read-only", reason: "slot-kind", of: "field-path" }],
      ["sort", false, { kind: "read-only", reason: "slot-kind", of: "expression" }],
      [
        "label",
        false,
        { kind: "read-only", reason: "waiting", of: "literal", waitingFor: ["field"] },
      ],
      ["count", true, { kind: "text", literal: "number" }],
    ]);
  });

  it("keeps a recorded literal editable as its own type where the read no longer lists it", () => {
    const rows = structureInstanceSlotRowsV1(
      instance({
        tone: { kind: "literal", value: "legacy" },
        gone: { kind: "literal", value: 3 },
      }),
      BADGE_SLOTS,
    );
    expect(rows[0]).toMatchObject({ id: "tone", control: { kind: "text", literal: "string" } });
    // A recorded root fill the template does not list follows the read's rows.
    expect(rows.at(-1)).toEqual({
      id: "gone",
      required: undefined,
      value: 3,
      control: { kind: "text", literal: "number" },
    });
  });

  it("lists a filled child's slots with their recorded values", () => {
    const card = instance({
      body: {
        kind: "child-list",
        items: [
          {
            key: "c:a",
            item: "library:Text",
            version: pin,
            fills: { text: { kind: "literal", value: "One" } },
          },
        ],
      },
    });
    const rows = structureInstanceSlotRowsV1(card, [
      slot("body", { kind: "child-list" }),
      slot("body[0]/text", { literal: { kind: "string" } }),
      slot("body[0]/note", { literal: { kind: "string" } }),
    ]);
    expect(rows.map((row) => [row.id, row.value, row.control.kind])).toEqual([
      ["body", undefined, "read-only"],
      ["body[0]/text", "One", "text"],
      ["body[0]/note", undefined, "text"],
    ]);
  });

  it("without a template read, lists the recorded root fills alone", () => {
    expect(structureInstanceSlotRowsV1(BADGE, undefined)).toEqual([
      {
        id: "tone",
        required: undefined,
        value: "info",
        control: { kind: "text", literal: "string" },
      },
    ]);
  });

  it("parses a committed value by the control", () => {
    expect(structureSlotLiteralOfV1({ kind: "choose", choices: [true, false] }, "true")).toBe(true);
    expect(structureSlotLiteralOfV1({ kind: "choose", choices: [1, 2] }, "2")).toBe(2);
    expect(structureSlotLiteralOfV1({ kind: "choose", choices: ["a"] }, "b")).toBeNull();
    expect(structureSlotLiteralOfV1({ kind: "text", literal: "number" }, "4.5")).toBe(4.5);
    expect(structureSlotLiteralOfV1({ kind: "text", literal: "number" }, " ")).toBeNull();
    expect(structureSlotLiteralOfV1({ kind: "text", literal: "string" }, "")).toBe("");
    expect(
      structureSlotLiteralOfV1({ kind: "read-only", reason: "child", of: "child-list" }, "x"),
    ).toBeNull();
  });
});

describe("filling an empty slot", () => {
  it("reads the template under the restatable recorded fills", () => {
    expect(
      structureInstanceTemplateQueryV1(
        instance({
          tone: { kind: "literal", value: "info" },
          sort: { kind: "expression", nf: { kind: "Ident", atoms: ["x"] } },
        }).record,
      ),
    ).toEqual({
      kind: "read",
      template: { library: "BadgeElement" },
      fills: { tone: { kind: "literal", value: "info" } },
    });
  });

  it("writes instance.update with the empty root slot alone", () => {
    const row = structureInstanceSlotRowsV1(BADGE, BADGE_SLOTS)[1]!;
    const value = structureSlotLiteralOfV1(row.control, "true")!;
    expect(
      planStructureInstanceEditV1({
        basis: basisOf(3),
        facts: OWNED,
        instance: BADGE,
        intents: [{ kind: "slot.set", slot: row.id, value: { kind: "literal", value } }],
      }),
    ).toEqual({
      kind: "write",
      basis: basisOf(3),
      operations: [
        {
          kind: "instance.update",
          id: "i:badge1",
          changes: { fills: { round: { kind: "literal", value: true } } },
        },
      ],
    });
  });
});

describe("appending to a child list", () => {
  const COL = { library: "ColElement" };
  const PANEL = { library: "TabPanelElement" };
  const row = (key: string, item = "library:ColElement", fills: object = {}) => ({
    key,
    item,
    version: pin,
    fills,
  });
  const grid = (fills: object): SourceTargetCatalogInstanceReadV1 => {
    const read = instance(fills as SourceTargetCatalogInstanceReadV1["record"]["fills"]);
    return { ...read, record: { ...read.record, item: "library:GridElement" } };
  };
  const GRID = grid({ children: { kind: "child-list", items: [row("c:a"), row("c:b")] } });
  const CHILDREN = slot("children", { kind: "child-list", candidates: [{ value: COL }] });
  /** A template's list row, as `catalog` lists it: the ids of its required slots. */
  const listedRow = (template: object, requiredSlots: readonly string[]) => ({
    template,
    description: null,
    placements: [],
    requiredSlots,
  });
  const LISTED = {
    kind: "listed",
    templates: [listedRow(COL, []), listedRow(PANEL, ["label", "children"])],
    blueprints: [],
    recipes: [],
    diagnostics: [],
  } as unknown as ApplicationCatalogListedV1;
  const offer = (over: Partial<Parameters<typeof structureChildListAppendV1>[0]> = {}) =>
    structureChildListAppendV1({
      blocked: false,
      basisDiffers: false,
      facts: OWNED,
      instance: GRID,
      id: "children",
      slot: CHILDREN,
      listed: LISTED,
      ...over,
    });
  const appendOnly = (template: object, slot = "children") => ({
    kind: "slot.append",
    slot,
    children: [{ template, fills: {} }],
  });

  it("plans one append of the palette's child: no key to clash, and no existing child restated", () => {
    const offered = offer();
    expect(offered).toEqual({
      offered: true,
      choices: [{ template: COL, intent: appendOnly(COL) }],
      needs: [],
    });
    if (!offered.offered) throw new Error("not offered");
    // Exact: the keyless child, so the update allocates its key, and no `fills` naming c:a or c:b.
    expect(
      planStructureInstanceEditV1({
        basis: basisOf(3),
        facts: OWNED,
        instance: GRID,
        intents: [offered.choices[0]!.intent],
      }),
    ).toEqual({
      kind: "write",
      basis: basisOf(3),
      operations: [
        {
          kind: "instance.update",
          id: "i:badge1",
          changes: {
            append: {
              template: { library: "GridElement" },
              slot: "children",
              children: [{ template: COL, fills: {} }],
            },
          },
        },
      ],
    });
  });

  it("offers a first child on a list not filled yet, and a list inside the one child of its template", () => {
    expect(offer({ instance: grid({}) })).toMatchObject({ offered: true });
    const nested = grid({
      header: {
        kind: "child-template",
        key: "c:h",
        item: "library:CardHeaderElement",
        version: pin,
        fills: { children: { kind: "child-list", items: [row("c:t")] } },
      },
    });
    const offered = offer({ instance: nested, id: "header/children" });
    expect(offered).toMatchObject({
      offered: true,
      choices: [{ intent: appendOnly(COL, "header/children") }],
    });
    if (!offered.offered) throw new Error("not offered");
    expect(
      planStructureInstanceEditV1({
        basis: basisOf(3),
        facts: OWNED,
        instance: nested,
        intents: [offered.choices[0]!.intent],
      }),
    ).toMatchObject({
      operations: [
        { changes: { append: { template: { library: "CardHeaderElement" }, slot: "children" } } },
      ],
    });
  });

  it("never gives a value: a candidate with a required slot is left out and named", () => {
    const panelOnly = slot("children", { kind: "child-list", candidates: [{ value: PANEL }] });
    const need = { template: PANEL, slots: ["label", "children"] };
    expect(offer({ slot: panelOnly })).toEqual({
      offered: false,
      why: { reason: "needs-values", needs: [need] },
    });
    const both = slot("children", {
      kind: "child-list",
      candidates: [{ value: PANEL }, { value: COL }],
    });
    expect(offer({ slot: both })).toEqual({
      offered: true,
      choices: [{ template: COL, intent: appendOnly(COL) }],
      needs: [need],
    });
  });

  it("offers one choice per template the slot takes", () => {
    const other = { project: { path: "src/col.tsx", export: "Col" } };
    const listed = { ...LISTED, templates: [...LISTED.templates, listedRow(other, [])] };
    expect(
      offer({
        listed: listed as ApplicationCatalogListedV1,
        slot: slot("children", {
          kind: "child-list",
          candidates: [{ value: COL }, { value: other }],
        }),
      }),
    ).toMatchObject({ offered: true, choices: [{ template: COL }, { template: other }] });
  });

  it("is not offered while the session blocks, on a row of another revision, or unread", () => {
    expect(offer({ blocked: true })).toEqual({ offered: false, why: { reason: "blocked" } });
    expect(offer({ basisDiffers: true })).toEqual({
      offered: false,
      why: { reason: "basis-differs" },
    });
    expect(offer({ slot: undefined })).toEqual({ offered: false, why: { reason: "unread" } });
    expect(offer({ listed: undefined })).toEqual({ offered: false, why: { reason: "unread" } });
  });

  it("is not offered while the slot waits, or where it takes no listed template", () => {
    expect(
      offer({ slot: slot("children", { kind: "child-list", waitingFor: ["collection"] }) }),
    ).toEqual({ offered: false, why: { reason: "waiting", waitingFor: ["collection"] } });
    const none = { offered: false, why: { reason: "no-candidate" } };
    expect(offer({ slot: slot("children", { kind: "child-list", candidates: [] }) })).toEqual(none);
    expect(
      offer({
        slot: slot("children", {
          kind: "child-list",
          candidates: [{ value: { library: "Gone" } }],
        }),
      }),
    ).toEqual(none);
  });

  it("takes the gate a slot edit takes: definition mode, then an assembly part's override", () => {
    const repeated: ApplicationElementFactsV1 = {
      ...OWNED,
      renderScope: { scope: "repeated", reason: "loop" },
    };
    expect(offer({ facts: repeated })).toMatchObject({
      offered: false,
      why: { reason: "plan", plan: { reason: "definition-mode" } },
    });
    expect(
      offer({
        facts: repeated,
        mode: { definition: { path: "src/app.tsx", name: "App" }, label: "Edit definition: App" },
      }),
    ).toMatchObject({ offered: true });
    const part = { ...GRID, assembly: { id: "a:one", part: "grid" } };
    expect(offer({ instance: part })).toMatchObject({
      offered: false,
      why: { reason: "plan", plan: { reason: "assembly-part", assembly: "a:one", part: "grid" } },
    });
    expect(offer({ instance: part, override: true })).toMatchObject({ offered: true });
  });

  it("is not offered where a child's value cannot be restated, as a reorder is not", () => {
    const nf = { kind: "expression", nf: { kind: "Ident", atoms: ["x"] } };
    expect(
      offer({
        instance: grid({
          children: { kind: "child-list", items: [row("c:a", "library:ColElement", { span: nf })] },
        }),
      }),
    ).toMatchObject({
      offered: false,
      why: { reason: "plan", plan: { reason: "unrestatable", slot: "children", key: "c:a" } },
    });
  });

  it("is not offered on a slot recorded as anything but a child list", () => {
    expect(
      offer({ instance: grid({ children: { kind: "expression", source: "items()" } }) }),
    ).toMatchObject({
      offered: false,
      why: { reason: "plan", plan: { reason: "slot-missing", slot: "children" } },
    });
  });

  it("is not offered where the instance holds several nodes of the list's holder template", () => {
    // Two Sections, each able to hold actions: `append` names Section, so it finds two (KST_APPEND_TARGET_NOT_UNIQUE).
    const section = (key: string) => row(key, "library:Section");
    expect(
      offer({
        instance: grid({
          sections: { kind: "child-list", items: [section("c:a"), section("c:b")] },
        }),
        id: "sections[0]/actions",
        slot: slot("sections[0]/actions", { kind: "child-list", candidates: [{ value: COL }] }),
      }),
    ).toEqual({
      offered: false,
      why: {
        reason: "plan",
        plan: {
          kind: "disabled",
          reason: "append-several",
          slot: "sections[0]/actions",
          item: "library:Section",
          nodes: 2,
        },
      },
    });
    // The instance's own template nested inside it counts too.
    expect(
      offer({
        instance: grid({
          children: { kind: "child-list", items: [row("c:a", "library:GridElement")] },
        }),
      }),
    ).toMatchObject({
      offered: false,
      why: { reason: "plan", plan: { reason: "append-several", nodes: 2 } },
    });
  });
});
