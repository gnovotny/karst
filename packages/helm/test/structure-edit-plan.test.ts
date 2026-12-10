import { describe, expect, it } from "vitest";
import { formatAuthoredSiteHandle, type AuthoredSiteAddress } from "@karst/atlas";
import {
  ownApplicationWriteRequestV1,
  type ApplicationReferencesV1,
} from "@karst/authoring-surface/application-projection-contract";
import type {
  SourceTargetCatalogAssemblyV1,
  SourceTargetCatalogInstanceReadV1,
} from "@karst/authoring-surface/source-target-contract";
import {
  APPLICATION_PROJECTION_WRITE_KINDS_V1,
  parseApplicationProjectionWriteRequestV1,
  type ApplicationElementFactsV1,
} from "../src/projection-protocol";
import {
  enterStructureDefinitionModeV1,
  planStructureAssemblyEditV1,
  planStructureElementEditV1,
  planStructureInstanceEditV1,
  structureChildKeyV1,
  structureChildListV1,
  structureChildSettleV1,
  structureDefinitionBannerTextV1,
  structureDefinitionLabelV1,
  structureDefinitionModeAfterV1,
  structureDefinitionNodeV1,
  structureDefinitionShownV1,
  structureDefinitionUsesV1,
  structureElementGateV1,
  structureInsertionNeedsModeV1,
  structureLiteralSourceV1,
  type StructureEditPlanV1,
} from "../src/panel/structure-edit-plan";
import { basisOf } from "./projection-fixture";

const BASIS = basisOf(7);
const ROSTER = `b3:${"a".repeat(32)}` as const;
const address = (
  siteId: string,
  localName = "Card",
  modulePath = "src/cards.tsx",
  rosterId: `b3:${string}` = ROSTER,
): AuthoredSiteAddress => ({
  rosterId,
  ref: {
    container: { kind: "declaration", declaration: { scope: "module", modulePath, localName } },
    siteId,
  },
});
const BUTTON = address("s3");
const HANDLE = formatAuthoredSiteHandle(BUTTON);

/** The `Button` inside `Card`: `<Button variant="primary" onClick={open}>Open</Button>`, rendering once unless a case says otherwise. */
const facts = (over: Partial<ApplicationElementFactsV1> = {}): ApplicationElementFactsV1 => ({
  address: BUTTON,
  tag: { kind: "intrinsic", tag: "button" },
  attributes: [
    { name: "variant", spreadAfter: false, value: "string", text: "primary" },
    { name: "onClick", spreadAfter: false, value: "expression" },
  ],
  spread: false,
  content: { kind: "text", text: "Open" },
  holder: { kind: "element", parent: address("s2") },
  writable: true,
  executor: "esm",
  renderScope: { scope: "once" },
  slots: [],
  ...over,
});

/** What the write route owns of a planned write: the envelope, the allowlist and `application_write`'s request owner. */
function routeOwned(plan: StructureEditPlanV1) {
  if (plan.kind !== "write") throw new Error(`expected a write, got ${JSON.stringify(plan)}`);
  const envelope = parseApplicationProjectionWriteRequestV1(
    JSON.parse(
      JSON.stringify({ requestId: "r-1", basis: plan.basis, operations: plan.operations }),
    ),
  );
  for (const operation of envelope.operations)
    expect(APPLICATION_PROJECTION_WRITE_KINDS_V1).toContain((operation as { kind: string }).kind);
  return ownApplicationWriteRequestV1({ operations: envelope.operations }).operations;
}

describe("element intents", () => {
  it("lowers each intent row to its entry, one gesture's entries on one element handle with one scope", () => {
    const plan = planStructureElementEditV1({
      basis: BASIS,
      facts: facts(),
      intents: [
        { kind: "attribute.set", name: "variant", value: { kind: "string", text: "secondary" } },
        { kind: "attribute.set", name: "class", value: { kind: "string", text: "wide primary" } },
        { kind: "attribute.remove", name: "onClick" },
        { kind: "content.set", text: "View" },
      ],
    });
    expect(plan).toEqual({
      kind: "write",
      basis: BASIS,
      operations: [
        {
          kind: "jsx.property.set",
          target: HANDLE,
          name: "variant",
          valueExpression: '"secondary"',
        },
        {
          kind: "jsx.property.set",
          target: HANDLE,
          name: "class",
          valueExpression: '"wide primary"',
        },
        { kind: "jsx.property.remove", target: HANDLE, name: "onClick" },
        { kind: "jsx.content.set", target: HANDLE, content: { kind: "text", text: "View" } },
      ],
    });
    expect(routeOwned(plan)).toEqual(
      (plan as Extract<StructureEditPlanV1, { kind: "write" }>).operations,
    );
  });

  it("lowers a component use's literal prop on the use's own element, and text into empty content", () => {
    const use = facts({
      tag: { kind: "project", tag: "Badge", component: { path: "src/badge.tsx", name: "Badge" } },
      attributes: [{ name: "count", spreadAfter: false, value: "number", number: 2 }],
      content: { kind: "none" },
    });
    const plan = planStructureElementEditV1({
      basis: BASIS,
      facts: use,
      intents: [
        { kind: "attribute.set", name: "count", value: { kind: "number", number: 3 } },
        { kind: "content.set", text: "new" },
      ],
    });
    expect(routeOwned(plan)).toEqual([
      { kind: "jsx.property.set", target: HANDLE, name: "count", valueExpression: "3" },
      { kind: "jsx.content.set", target: HANDLE, content: { kind: "text", text: "new" } },
    ]);
  });

  it("prints literals as source: quoted and escaped strings, numbers and booleans", () => {
    expect(structureLiteralSourceV1({ kind: "string", text: 'say "hi"\\ \n\u2028é' })).toBe(
      '"say \\"hi\\"\\\\ \\n\u2028é"',
    );
    expect(structureLiteralSourceV1({ kind: "string", text: "" })).toBe('""');
    expect(structureLiteralSourceV1({ kind: "number", number: 42 })).toBe("42");
    expect(structureLiteralSourceV1({ kind: "number", number: -2.5 })).toBe("-2.5");
    expect(structureLiteralSourceV1({ kind: "number", number: -0 })).toBe("-0");
    expect(structureLiteralSourceV1({ kind: "number", number: 1e21 })).toBe("1e+21");
    expect(structureLiteralSourceV1({ kind: "boolean", boolean: true })).toBe("true");
    expect(structureLiteralSourceV1({ kind: "boolean", boolean: false })).toBe("false");
    expect(structureLiteralSourceV1({ kind: "number", number: Number.NaN })).toBeUndefined();
    // The printed string is the value back.
    const text = "a\"b'c\\d\u0000\ud800";
    expect(JSON.parse(structureLiteralSourceV1({ kind: "string", text })!)).toBe(text);
    expect(
      planStructureElementEditV1({
        basis: BASIS,
        facts: facts(),
        intents: [
          {
            kind: "attribute.set",
            name: "tabindex",
            value: { kind: "number", number: Number.POSITIVE_INFINITY },
          },
        ],
      }),
    ).toEqual({ kind: "disabled", reason: "literal", name: "tabindex" });
    const flag = planStructureElementEditV1({
      basis: BASIS,
      facts: facts(),
      intents: [
        { kind: "attribute.set", name: "disabled", value: { kind: "boolean", boolean: true } },
      ],
    });
    expect(routeOwned(flag)).toEqual([
      { kind: "jsx.property.set", target: HANDLE, name: "disabled", valueExpression: "true" },
    ]);
  });

  it("never replaces an expression without its explicit, separately labelled action", () => {
    expect(
      planStructureElementEditV1({
        basis: BASIS,
        facts: facts(),
        intents: [{ kind: "attribute.set", name: "onClick", value: { kind: "string", text: "x" } }],
      }),
    ).toEqual({ kind: "disabled", reason: "expression", name: "onClick" });
    // Beside another intent the whole gesture is disabled: nothing of it is sent.
    expect(
      planStructureElementEditV1({
        basis: BASIS,
        facts: facts(),
        intents: [
          { kind: "content.set", text: "View" },
          { kind: "attribute.set", name: "onClick", value: { kind: "string", text: "x" } },
        ],
      }),
    ).toMatchObject({ kind: "disabled", reason: "expression" });
    const replaced = planStructureElementEditV1({
      basis: BASIS,
      facts: facts(),
      intents: [
        {
          kind: "attribute.replace-expression",
          name: "onClick",
          value: { kind: "string", text: "x" },
        },
      ],
    });
    expect(routeOwned(replaced)).toEqual([
      { kind: "jsx.property.set", target: HANDLE, name: "onClick", valueExpression: '"x"' },
    ]);
    expect(
      planStructureElementEditV1({
        basis: BASIS,
        facts: facts(),
        intents: [
          {
            kind: "attribute.replace-expression",
            name: "variant",
            value: { kind: "string", text: "x" },
          },
        ],
      }),
    ).toEqual({ kind: "disabled", reason: "not-expression", name: "variant" });
  });

  it("asks first for any property change on an element with a spread, then plans it", () => {
    const spread = facts({
      spread: true,
      attributes: [{ name: "variant", spreadAfter: true, value: "string", text: "primary" }],
    });
    for (const intent of [
      { kind: "attribute.set", name: "class", value: { kind: "string", text: "wide" } },
      { kind: "attribute.set", name: "variant", value: { kind: "string", text: "x" } },
      { kind: "attribute.remove", name: "variant" },
    ] as const) {
      expect(
        planStructureElementEditV1({ basis: BASIS, facts: spread, intents: [intent] }),
      ).toEqual({ kind: "ask", reason: "spread", names: [intent.name] });
    }
    const confirmed = planStructureElementEditV1({
      basis: BASIS,
      facts: spread,
      spreadConfirmed: true,
      intents: [{ kind: "attribute.set", name: "class", value: { kind: "string", text: "wide" } }],
    });
    expect(routeOwned(confirmed)).toEqual([
      { kind: "jsx.property.set", target: HANDLE, name: "class", valueExpression: '"wide"' },
    ]);
    // Text is no property the spread supplies.
    expect(
      planStructureElementEditV1({
        basis: BASIS,
        facts: spread,
        intents: [{ kind: "content.set", text: "View" }],
      }).kind,
    ).toBe("write");
  });

  it("disables with the reason: unwritable, instance-owned, other content, an absent attribute, a repeated name", () => {
    const one = [{ kind: "content.set", text: "View" }] as const;
    expect(
      planStructureElementEditV1({ basis: BASIS, facts: facts({ writable: false }), intents: one }),
    ).toEqual({ kind: "disabled", reason: "unwritable" });
    expect(
      structureElementGateV1(facts({ mount: "i:hero", instance: "i:page" }), undefined),
    ).toEqual({ kind: "disabled", reason: "instance", instances: ["i:hero", "i:page"] });
    expect(
      planStructureElementEditV1({
        basis: BASIS,
        facts: facts({ instance: "i:page" }),
        intents: one,
      }),
    ).toEqual({ kind: "disabled", reason: "instance", instances: ["i:page"] });
    expect(
      planStructureElementEditV1({
        basis: BASIS,
        facts: facts({ content: { kind: "other" } }),
        intents: one,
      }),
    ).toEqual({ kind: "disabled", reason: "content" });
    expect(
      planStructureElementEditV1({
        basis: BASIS,
        facts: facts(),
        intents: [{ kind: "attribute.remove", name: "title" }],
      }),
    ).toEqual({ kind: "disabled", reason: "absent", name: "title" });
    expect(
      planStructureElementEditV1({
        basis: BASIS,
        facts: facts(),
        intents: [
          { kind: "attribute.remove", name: "variant" },
          { kind: "attribute.set", name: "variant", value: { kind: "string", text: "x" } },
        ],
      }),
    ).toEqual({ kind: "disabled", reason: "duplicate", name: "variant" });
  });
});

describe("definition mode", () => {
  const repeated = facts({ renderScope: { scope: "repeated", reason: "uses" } });
  const text = [{ kind: "content.set", text: "View" }] as const;

  it("needs no mode for once; repeated and unknown need it and then carry scope all", () => {
    expect(structureElementGateV1(facts(), undefined)).toEqual({ kind: "open" });
    for (const scoped of [
      repeated,
      facts({ renderScope: { scope: "repeated", reason: "loop" }, repeating: { itemRoot: true } }),
      facts({ renderScope: { scope: "unknown", reason: "callback" } }),
    ]) {
      expect(planStructureElementEditV1({ basis: BASIS, facts: scoped, intents: text })).toEqual({
        kind: "disabled",
        reason: "definition-mode",
        definition: { path: "src/cards.tsx", name: "Card" },
      });
      const plan = planStructureElementEditV1({
        basis: BASIS,
        facts: scoped,
        mode: enterStructureDefinitionModeV1(scoped),
        intents: [
          ...text,
          { kind: "attribute.set", name: "variant", value: { kind: "string", text: "x" } },
        ],
      });
      expect(routeOwned(plan)).toEqual([
        {
          kind: "jsx.content.set",
          target: HANDLE,
          content: { kind: "text", text: "View" },
          scope: "all",
        },
        {
          kind: "jsx.property.set",
          target: HANDLE,
          name: "variant",
          valueExpression: '"x"',
          scope: "all",
        },
      ]);
    }
    // A mode of another definition does not cover the element.
    const other = enterStructureDefinitionModeV1(facts({ address: address("s1", "Sidebar") }));
    expect(
      planStructureElementEditV1({ basis: BASIS, facts: repeated, mode: other, intents: text }),
    ).toMatchObject({ kind: "disabled", reason: "definition-mode" });
  });

  /** `Card` used in a 20-item `For` of `CustomersPage` and once in `Sidebar`, imported in both. */
  const REFERENCES: ApplicationReferencesV1 = {
    outcome: "references",
    node: "decl:cards#Card",
    name: "Card",
    proven: {
      count: 5,
      omitted: 0,
      modules: [
        {
          path: "src/cards.tsx",
          sites: [
            {
              line: 1,
              text: "export function Card(props: { title: string }) {",
              kind: "declaration",
              renamed: true,
            },
          ],
        },
        {
          path: "src/customers.tsx",
          sites: [
            { line: 1, text: 'import { Card } from "./cards";', kind: "import", renamed: true },
            {
              line: 12,
              text: "{c => <Card title={c.name} />}",
              kind: "jsx",
              renamed: true,
              owner: "CustomersPage",
            },
          ],
        },
        {
          path: "src/sidebar.tsx",
          sites: [
            { line: 1, text: 'import { Card } from "./cards";', kind: "import", renamed: true },
            {
              line: 4,
              text: '<Card title="Pinned" />',
              kind: "jsx",
              renamed: true,
              owner: "Sidebar",
            },
          ],
        },
      ],
    },
    unproven: { count: 0, omitted: 0, modules: [] },
  };

  it("labels the definition used inside a For and outside it with every JSX use, from the reference read", () => {
    expect(
      structureDefinitionNodeV1(
        { modules: { cards: "src/cards.tsx", customers: "src/customers.tsx" } },
        { path: "src/cards.tsx", name: "Card" },
      ),
    ).toBe("decl:cards#Card");
    expect(
      structureDefinitionNodeV1({ modules: {} }, { path: "src/cards.tsx", name: "Card" }),
    ).toBeUndefined();
    const uses = structureDefinitionUsesV1(REFERENCES);
    expect(uses).toEqual({
      complete: true,
      uses: [
        {
          path: "src/customers.tsx",
          line: 12,
          text: "{c => <Card title={c.name} />}",
          owner: "CustomersPage",
        },
        { path: "src/sidebar.tsx", line: 4, text: '<Card title="Pinned" />', owner: "Sidebar" },
      ],
    });
    const label = structureDefinitionLabelV1(repeated, uses);
    expect(label).toMatchObject({
      definition: { path: "src/cards.tsx", name: "Card" },
      places: "uses",
      uses,
    });
    expect(label.text).toBe(
      "Edit definition: Card, 2 uses: CustomersPage (src/customers.tsx:12), Sidebar (src/sidebar.tsx:4)",
    );
  });

  it("labels a loop every item, an unproven scope unknown, and a partial read as a lower bound", () => {
    const loop = facts({
      renderScope: { scope: "repeated", reason: "loop" },
      repeating: { itemRoot: false },
    });
    const one = structureDefinitionUsesV1({
      ...REFERENCES,
      proven: { ...REFERENCES.proven, modules: REFERENCES.proven.modules.slice(0, 2) },
    });
    expect(structureDefinitionLabelV1(loop, one)).toMatchObject({
      places: "every-item",
      text: "Edit definition: Card, 1 use, every item: CustomersPage (src/customers.tsx:12)",
    });
    expect(
      structureDefinitionLabelV1(
        facts({ renderScope: { scope: "unknown", reason: "handed" } }),
        one,
      ).places,
    ).toBe("unknown");
    expect(
      structureDefinitionLabelV1(facts({ renderScope: { scope: "unknown", reason: "handed" } }))
        .text,
    ).toBe("Edit definition: Card, unknown");
    expect(structureDefinitionLabelV1(repeated).text).toBe("Edit definition: Card, uses unknown");
    const partial = structureDefinitionUsesV1({
      ...REFERENCES,
      unproven: { count: 1, omitted: 0, modules: [] },
    });
    expect(structureDefinitionLabelV1(repeated, partial).text).toMatch(
      /^Edit definition: Card, at least 2 uses:/u,
    );
    // One JSX use and still repeated: something on the way renders it again.
    expect(structureDefinitionLabelV1(repeated, one).text).toBe(
      "Edit definition: Card, 1 use, rendered more than once: CustomersPage (src/customers.tsx:12)",
    );
  });

  it("gives no use count for a definition no JSX renders, as the entry component", () => {
    // The read proves only the declaration: the mount (or a route row) renders it, not a JSX use.
    const none = structureDefinitionUsesV1({
      ...REFERENCES,
      proven: { ...REFERENCES.proven, modules: REFERENCES.proven.modules.slice(0, 1) },
    });
    expect(none).toEqual({ uses: [], complete: true });
    const loop = facts({
      renderScope: { scope: "repeated", reason: "loop" },
      repeating: { itemRoot: false },
    });
    expect(structureDefinitionLabelV1(loop, none)).toMatchObject({
      places: "every-item",
      uses: none,
      text: "Edit definition: Card, every item",
    });
    expect(structureDefinitionLabelV1(repeated, none).text).toBe(
      "Edit definition: Card, rendered more than once",
    );
  });

  it("ends when the selection leaves the definition or clears, and survives a rebase inside it", () => {
    const mode = enterStructureDefinitionModeV1(repeated);
    const sibling = address("s9");
    const inBody: AuthoredSiteAddress = {
      rosterId: ROSTER,
      ref: {
        container: {
          kind: "declaration",
          declaration: {
            scope: "component",
            modulePath: "src/cards.tsx",
            componentName: "Card",
            localName: "header",
          },
        },
        siteId: "s1",
      },
    };
    expect(structureDefinitionModeAfterV1(mode, sibling)).toBe(mode);
    expect(structureDefinitionModeAfterV1(mode, inBody)).toBe(mode);
    expect(
      structureDefinitionModeAfterV1(
        mode,
        address("s3", "Card", "src/cards.tsx", `b3:${"b".repeat(32)}`),
      ),
    ).toBe(mode);
    expect(
      structureDefinitionModeAfterV1(mode, address("s3", "Sidebar", "src/sidebar.tsx")),
    ).toBeUndefined();
    expect(structureDefinitionModeAfterV1(mode, address("s3", "CardList"))).toBeUndefined();
    expect(structureDefinitionModeAfterV1(mode, undefined)).toBeUndefined();
  });

  it("asks for the mode before a palette insertion into a place not proven to render once", () => {
    expect(structureInsertionNeedsModeV1(facts(), "inside", undefined)).toBe(false);
    expect(structureInsertionNeedsModeV1(facts(), "beside", undefined)).toBe(false);
    expect(structureInsertionNeedsModeV1(repeated, "inside", undefined)).toBe(true);
    expect(structureInsertionNeedsModeV1(repeated, "beside", undefined)).toBe(true);
    expect(
      structureInsertionNeedsModeV1(repeated, "inside", enterStructureDefinitionModeV1(repeated)),
    ).toBe(false);
    // A component decides how often it renders what it is handed.
    const use = facts({ tag: { kind: "catalog", tag: "Card", component: "Card" } });
    expect(structureInsertionNeedsModeV1(use, "inside", undefined)).toBe(true);
    expect(structureInsertionNeedsModeV1(use, "beside", undefined)).toBe(false);
    // The mode that lifts it is offered with a label that says why.
    const mode = enterStructureDefinitionModeV1(use);
    expect(structureInsertionNeedsModeV1(use, "inside", mode)).toBe(false);
    expect(structureDefinitionLabelV1(use)).toEqual({
      definition: { path: "src/cards.tsx", name: "Card" },
      places: "inside",
      text: "Edit definition: Card, inside <Card>, which decides how often what it is handed renders",
    });
  });

  it("keeps the label the mode was taken with: its banner does not follow a later selection", () => {
    // Taken from the palette for an insertion inside the For's `li`.
    const li = facts({
      address: address("s5"),
      tag: { kind: "intrinsic", tag: "li" },
      renderScope: { scope: "repeated", reason: "loop" },
      repeating: { itemRoot: true },
    });
    const taken = structureDefinitionLabelV1(li, { uses: [], complete: true });
    const mode = enterStructureDefinitionModeV1(li, taken);
    expect(mode).toEqual({
      definition: { path: "src/cards.tsx", name: "Card" },
      label: "Edit definition: Card, every item",
    });
    const banner = "Editing the definition: every place it renders changes. Card, every item";
    expect(structureDefinitionBannerTextV1(mode)).toBe(banner);
    // A template instance use inside the same definition: its own label says "inside <Badge>".
    const badge = facts({
      address: address("s7"),
      tag: { kind: "catalog", tag: "BadgeElement", component: "BadgeElement" },
      mount: "i:badge1",
    });
    expect(structureDefinitionLabelV1(badge).places).toBe("inside");
    const kept = structureDefinitionModeAfterV1(mode, badge.address)!;
    expect(structureDefinitionBannerTextV1(kept)).toBe(banner);
    // A label of another definition is not the mode's; the banner names the definition.
    const other = enterStructureDefinitionModeV1(
      li,
      structureDefinitionLabelV1(facts({ address: address("s1", "Sidebar", "src/sidebar.tsx") })),
    );
    expect(other).toEqual({ definition: { path: "src/cards.tsx", name: "Card" } });
    expect(structureDefinitionBannerTextV1(other)).toBe(
      "Editing the definition: every place it renders changes. Card",
    );
  });
});

describe("slot intents", () => {
  const record = (
    fills: SourceTargetCatalogInstanceReadV1["record"]["fills"],
    assembly?: { id: string; part: string },
  ) => ({
    id: "i:hero1",
    item: "library:Hero",
    version: `v:${"1".repeat(32)}`,
    seal: `b3:${"0".repeat(32)}`,
    fills,
    ...(assembly === undefined ? {} : { assembly }),
  });
  const read = (
    fills: SourceTargetCatalogInstanceReadV1["record"]["fills"],
    assembly?: { id: string; part: string },
  ): SourceTargetCatalogInstanceReadV1 => ({
    record: record(fills, assembly),
    root: { path: "src/hero.tsx", name: "Hero" },
    members: [],
    status: { integrity: "clean", item: "resolved", upgrade: "none" },
    ...(assembly === undefined ? {} : { assembly }),
  });
  const pin = `v:${"2".repeat(32)}`;
  /** The element an instance mounts, rendering once. */
  const OWNED = facts({ mount: "i:hero1" });
  const HERO = read({
    title: { kind: "literal", value: "Deals" },
    sections: {
      kind: "child-list",
      items: [
        {
          key: "c:a",
          item: "library:Section",
          version: pin,
          fills: {
            label: { kind: "literal", value: "One" },
            actions: {
              kind: "child-list",
              items: [
                {
                  key: "c:x",
                  item: "project:src/buttons.tsx#Action",
                  version: pin,
                  fills: { text: { kind: "literal", value: "Go" } },
                },
              ],
            },
          },
        },
        {
          key: "c:b",
          item: "library:Section",
          version: pin,
          fills: { label: { kind: "literal", value: "Two" } },
        },
      ],
    },
    footer: {
      kind: "child-template",
      key: "c:f",
      item: "library:Footer",
      version: pin,
      fills: { note: { kind: "field-path", path: ["deal", "name"], binding: "row" } },
    },
    sort: { kind: "expression", nf: { kind: "Ident", atoms: ["x"] } },
  });

  it("lowers an instance mount's prop, a root slot, to instance.update of that slot alone", () => {
    expect(structureElementGateV1(facts({ mount: "i:hero1" }), undefined)).toMatchObject({
      reason: "instance",
      instances: ["i:hero1"],
    });
    const plan = planStructureInstanceEditV1({
      basis: BASIS,
      facts: OWNED,
      instance: HERO,
      intents: [{ kind: "slot.set", slot: "title", value: { kind: "literal", value: "Leads" } }],
    });
    expect(routeOwned(plan)).toEqual([
      {
        kind: "instance.update",
        id: "i:hero1",
        changes: { fills: { title: { kind: "literal", value: "Leads" } } },
      },
    ]);
  });

  it("lowers a member's slot by restating its root slot with every existing child key kept", () => {
    const plan = planStructureInstanceEditV1({
      basis: BASIS,
      facts: OWNED,
      instance: HERO,
      intents: [
        {
          kind: "slot.set",
          slot: "sections[1]/label",
          value: { kind: "literal", value: "Second" },
        },
        {
          kind: "slot.set",
          slot: "sections[0]/actions[0]/text",
          value: { kind: "literal", value: "Open" },
        },
        { kind: "slot.set", slot: "footer/note", value: { kind: "literal", value: "fine print" } },
      ],
    });
    expect(routeOwned(plan)).toEqual([
      {
        kind: "instance.update",
        id: "i:hero1",
        changes: {
          fills: {
            sections: {
              kind: "child-list",
              items: [
                {
                  key: "c:a",
                  template: { library: "Section" },
                  fills: {
                    label: { kind: "literal", value: "One" },
                    actions: {
                      kind: "child-list",
                      items: [
                        {
                          key: "c:x",
                          template: { project: { path: "src/buttons.tsx", export: "Action" } },
                          fills: { text: { kind: "literal", value: "Open" } },
                        },
                      ],
                    },
                  },
                },
                {
                  key: "c:b",
                  template: { library: "Section" },
                  fills: { label: { kind: "literal", value: "Second" } },
                },
              ],
            },
            footer: {
              kind: "child-template",
              key: "c:f",
              template: { library: "Footer" },
              fills: { note: { kind: "literal", value: "fine print" } },
            },
          },
        },
      },
    ]);
  });

  it("adds to a list only by append, alone, naming the template of the node that holds the list", () => {
    const child = {
      template: { library: "Section" },
      fills: { label: { kind: "literal" as const, value: "Three" } },
    };
    expect(
      routeOwned(
        planStructureInstanceEditV1({
          basis: BASIS,
          facts: OWNED,
          instance: HERO,
          intents: [{ kind: "slot.append", slot: "sections", children: [child] }],
        }),
      ),
    ).toEqual([
      {
        kind: "instance.update",
        id: "i:hero1",
        changes: { append: { template: { library: "Hero" }, slot: "sections", children: [child] } },
      },
    ]);
    const action = {
      template: { project: { path: "src/buttons.tsx", export: "Action" } },
      fills: {},
    };
    expect(
      routeOwned(
        planStructureInstanceEditV1({
          basis: BASIS,
          facts: OWNED,
          instance: HERO,
          intents: [{ kind: "slot.append", slot: "sections[0]/actions", children: [action] }],
        }),
      ),
    ).toEqual([
      {
        kind: "instance.update",
        id: "i:hero1",
        changes: {
          append: { template: { library: "Section" }, slot: "actions", children: [action] },
        },
      },
    ]);
    expect(
      planStructureInstanceEditV1({
        basis: BASIS,
        facts: OWNED,
        instance: HERO,
        intents: [
          { kind: "slot.append", slot: "sections", children: [child] },
          { kind: "slot.set", slot: "title", value: { kind: "literal", value: "x" } },
        ],
      }),
    ).toEqual({ kind: "disabled", reason: "append-alone" });
    expect(
      planStructureInstanceEditV1({
        basis: BASIS,
        facts: OWNED,
        instance: HERO,
        intents: [
          { kind: "slot.set", slot: "sections", value: { kind: "child-list", items: [] } as never },
        ],
      }),
    ).toEqual({ kind: "disabled", reason: "child-value", slot: "sections" });
  });

  it("refuses what it cannot restate or find instead of dropping it", () => {
    const nested = read({
      sort: {
        kind: "child-template",
        key: "c:s",
        item: "library:Sort",
        version: pin,
        fills: {
          by: { kind: "expression", nf: { kind: "Ident" } },
          label: { kind: "literal", value: "Sort" },
        },
      },
    });
    expect(
      planStructureInstanceEditV1({
        basis: BASIS,
        facts: OWNED,
        instance: nested,
        intents: [{ kind: "slot.set", slot: "sort/label", value: { kind: "literal", value: "x" } }],
      }),
    ).toEqual({ kind: "disabled", reason: "unrestatable", slot: "sort" });
    // A root slot recorded as NF is replaced whole, which needs no restatement.
    expect(
      routeOwned(
        planStructureInstanceEditV1({
          basis: BASIS,
          facts: OWNED,
          instance: HERO,
          intents: [
            { kind: "slot.set", slot: "sort", value: { kind: "expression", source: "row.id" } },
          ],
        }),
      ),
    ).toEqual([
      {
        kind: "instance.update",
        id: "i:hero1",
        changes: { fills: { sort: { kind: "expression", source: "row.id" } } },
      },
    ]);
    expect(
      planStructureInstanceEditV1({
        basis: BASIS,
        facts: OWNED,
        instance: HERO,
        intents: [
          { kind: "slot.set", slot: "sections[5]/label", value: { kind: "literal", value: "x" } },
        ],
      }),
    ).toEqual({ kind: "disabled", reason: "slot-missing", slot: "sections[5]/label" });
    expect(
      planStructureInstanceEditV1({
        basis: BASIS,
        facts: OWNED,
        instance: HERO,
        intents: [
          { kind: "slot.set", slot: "missing/label", value: { kind: "literal", value: "x" } },
        ],
      }),
    ).toEqual({ kind: "disabled", reason: "slot-missing", slot: "missing/label" });
  });

  describe("child reorder", () => {
    const restatedA = {
      key: "c:a",
      template: { library: "Section" },
      fills: {
        label: { kind: "literal", value: "One" },
        actions: {
          kind: "child-list",
          items: [
            {
              key: "c:x",
              template: { project: { path: "src/buttons.tsx", export: "Action" } },
              fills: { text: { kind: "literal", value: "Go" } },
            },
          ],
        },
      },
    };
    const restatedB = {
      key: "c:b",
      template: { library: "Section" },
      fills: { label: { kind: "literal", value: "Two" } },
    };
    const reorder = (key: string, direction: "up" | "down", slot = "sections") =>
      [{ kind: "slot.reorder", slot, key, direction }] as const;

    it("moves a keyed child up or down by restating its list's root slot with every key in the new order and the other fills unchanged", () => {
      const swapped = [
        {
          kind: "instance.update",
          id: "i:hero1",
          changes: {
            fills: { sections: { kind: "child-list", items: [restatedB, restatedA] } },
          },
        },
      ];
      for (const [key, direction] of [
        ["c:b", "up"],
        ["c:a", "down"],
      ] as const)
        expect(
          routeOwned(
            planStructureInstanceEditV1({
              basis: BASIS,
              facts: OWNED,
              instance: HERO,
              intents: reorder(key, direction),
            }),
          ),
        ).toEqual(swapped);
      // A list inside a child restates the list's root slot: the other children, and the moved
      // children's own fills, as recorded.
      const action = (key: string, text: string) => ({
        key,
        item: "project:src/buttons.tsx#Action",
        version: pin,
        fills: { text: { kind: "literal", value: text } },
      });
      const nested = read({
        title: { kind: "literal", value: "Deals" },
        sections: {
          kind: "child-list",
          items: [
            {
              key: "c:a",
              item: "library:Section",
              version: pin,
              fills: {
                actions: {
                  kind: "child-list",
                  items: [action("c:x", "Go"), action("c:y", "Stop")],
                },
              },
            },
            {
              key: "c:b",
              item: "library:Section",
              version: pin,
              fills: { label: { kind: "literal", value: "Two" } },
            },
          ],
        },
      });
      const restatedAction = (key: string, text: string) => ({
        key,
        template: { project: { path: "src/buttons.tsx", export: "Action" } },
        fills: { text: { kind: "literal", value: text } },
      });
      expect(
        routeOwned(
          planStructureInstanceEditV1({
            basis: BASIS,
            facts: OWNED,
            instance: nested,
            intents: reorder("c:y", "up", "sections[0]/actions"),
          }),
        ),
      ).toEqual([
        {
          kind: "instance.update",
          id: "i:hero1",
          changes: {
            fills: {
              sections: {
                kind: "child-list",
                items: [
                  {
                    key: "c:a",
                    template: { library: "Section" },
                    fills: {
                      actions: {
                        kind: "child-list",
                        items: [restatedAction("c:y", "Stop"), restatedAction("c:x", "Go")],
                      },
                    },
                  },
                  restatedB,
                ],
              },
            },
          },
        },
      ]);
    });

    it("restates a moved child's child template, field path with binding, scope binding and external reference exactly", () => {
      const rich = read({
        sections: {
          kind: "child-list",
          items: [
            {
              key: "c:a",
              item: "library:Section",
              version: pin,
              fills: { label: { kind: "literal", value: "One" } },
            },
            {
              key: "c:b",
              item: "library:Section",
              version: pin,
              fills: {
                footer: {
                  kind: "child-template",
                  key: "c:f",
                  item: "library:Footer",
                  version: pin,
                  fills: { note: { kind: "literal", value: "fine print" } },
                },
                title: { kind: "field-path", path: ["deal", "name"], binding: "row" },
                row: { kind: "scope-binding", name: "deal" },
                format: { kind: "external-reference", module: "src/format.ts", export: "money" },
              },
            },
          ],
        },
      });
      expect(
        routeOwned(
          planStructureInstanceEditV1({
            basis: BASIS,
            facts: OWNED,
            instance: rich,
            intents: reorder("c:b", "up"),
          }),
        ),
      ).toEqual([
        {
          kind: "instance.update",
          id: "i:hero1",
          changes: {
            fills: {
              sections: {
                kind: "child-list",
                items: [
                  {
                    key: "c:b",
                    template: { library: "Section" },
                    fills: {
                      footer: {
                        kind: "child-template",
                        key: "c:f",
                        template: { library: "Footer" },
                        fills: { note: { kind: "literal", value: "fine print" } },
                      },
                      title: { kind: "field-path", path: ["deal", "name"], binding: "row" },
                      row: { kind: "scope-binding", name: "deal" },
                      format: {
                        kind: "external-reference",
                        module: "src/format.ts",
                        export: "money",
                      },
                    },
                  },
                  {
                    key: "c:a",
                    template: { library: "Section" },
                    fills: { label: { kind: "literal", value: "One" } },
                  },
                ],
              },
            },
          },
        },
      ]);
    });

    it("offers up except on the first child and down except on the last; a missing key or a combined change is refused", () => {
      expect(structureChildListV1({ facts: OWNED, instance: HERO, slot: "sections" })).toEqual({
        children: [
          { key: "c:a", item: "library:Section", up: false, down: true },
          { key: "c:b", item: "library:Section", up: true, down: false },
        ],
      });
      expect(
        structureChildListV1({ facts: OWNED, instance: HERO, slot: "sections[0]/actions" }),
      ).toEqual({
        children: [{ key: "c:x", item: "project:src/buttons.tsx#Action", up: false, down: false }],
      });
      const plan = (intents: Parameters<typeof planStructureInstanceEditV1>[0]["intents"]) =>
        planStructureInstanceEditV1({ basis: BASIS, facts: OWNED, instance: HERO, intents });
      expect(plan(reorder("c:a", "up"))).toEqual({
        kind: "disabled",
        reason: "list-end",
        slot: "sections",
        key: "c:a",
        direction: "up",
      });
      expect(plan(reorder("c:b", "down"))).toMatchObject({ reason: "list-end", direction: "down" });
      expect(plan(reorder("c:z", "up"))).toEqual({
        kind: "disabled",
        reason: "child-missing",
        slot: "sections",
        key: "c:z",
      });
      expect(plan(reorder("c:a", "up", "title"))).toEqual({
        kind: "disabled",
        reason: "slot-missing",
        slot: "title",
      });
      expect(
        plan([
          ...reorder("c:b", "up"),
          { kind: "slot.set", slot: "title", value: { kind: "literal", value: "x" } },
        ]),
      ).toEqual({ kind: "disabled", reason: "reorder-alone" });
    });

    it("does not offer a list with a child it cannot restate, or whose root slot it cannot, or an assembly part's list without the override", () => {
      const unrestatable = read({
        sections: {
          kind: "child-list",
          items: [
            {
              key: "c:a",
              item: "library:Section",
              version: pin,
              fills: { label: { kind: "literal", value: "One" } },
            },
            {
              key: "c:b",
              item: "library:Section",
              version: pin,
              fills: { label: { kind: "expression", nf: { kind: "Ident" } } },
            },
          ],
        },
      });
      const why = { kind: "disabled", reason: "unrestatable", slot: "sections", key: "c:b" };
      expect(
        structureChildListV1({ facts: OWNED, instance: unrestatable, slot: "sections" }),
      ).toEqual({
        children: [
          { key: "c:a", item: "library:Section", up: false, down: false },
          { key: "c:b", item: "library:Section", up: false, down: false },
        ],
        disabled: why,
      });
      expect(
        planStructureInstanceEditV1({
          basis: BASIS,
          facts: OWNED,
          instance: unrestatable,
          intents: reorder("c:a", "down"),
        }),
      ).toEqual(why);
      // The list restates, but its root slot holds another value that does not.
      const rootUnrestatable = read({
        footer: {
          kind: "child-template",
          key: "c:f",
          item: "library:Footer",
          version: pin,
          fills: {
            note: { kind: "expression", nf: { kind: "Ident" } },
            links: {
              kind: "child-list",
              items: [
                { key: "c:1", item: "library:Link", version: pin, fills: {} },
                { key: "c:2", item: "library:Link", version: pin, fills: {} },
              ],
            },
          },
        },
      });
      expect(
        structureChildListV1({ facts: OWNED, instance: rootUnrestatable, slot: "footer/links" })
          .disabled,
      ).toEqual({ kind: "disabled", reason: "unrestatable", slot: "footer", list: "footer/links" });

      const part = read(HERO.record.fills, { id: "a:deals", part: "list" });
      const partWhy = {
        kind: "disabled",
        reason: "assembly-part",
        assembly: "a:deals",
        part: "list",
      };
      expect(structureChildListV1({ facts: OWNED, instance: part, slot: "sections" })).toEqual({
        children: [
          { key: "c:a", item: "library:Section", up: false, down: false },
          { key: "c:b", item: "library:Section", up: false, down: false },
        ],
        disabled: partWhy,
      });
      expect(
        planStructureInstanceEditV1({
          basis: BASIS,
          facts: OWNED,
          instance: part,
          intents: reorder("c:b", "up"),
        }),
      ).toEqual(partWhy);
      expect(
        structureChildListV1({ facts: OWNED, instance: part, slot: "sections", override: true })
          .disabled,
      ).toBeUndefined();
      expect(
        routeOwned(
          planStructureInstanceEditV1({
            basis: BASIS,
            facts: OWNED,
            instance: part,
            intents: reorder("c:b", "up"),
            override: true,
          }),
        ),
      ).toEqual([
        {
          kind: "instance.update",
          id: "i:hero1",
          changes: {
            fills: { sections: { kind: "child-list", items: [restatedB, restatedA] } },
            override: true,
          },
        },
      ]);
    });

    it("takes definition mode where the owned element does not render once; the update then carries no scope", () => {
      const repeatedOwned = facts({
        mount: "i:hero1",
        renderScope: { scope: "repeated", reason: "loop" },
      });
      const definition = { path: "src/cards.tsx", name: "Card" };
      expect(
        structureChildListV1({ facts: repeatedOwned, instance: HERO, slot: "sections" }).disabled,
      ).toEqual({ kind: "disabled", reason: "definition-mode", definition });
      expect(
        planStructureInstanceEditV1({
          basis: BASIS,
          facts: repeatedOwned,
          instance: HERO,
          intents: reorder("c:b", "up"),
        }),
      ).toEqual({ kind: "disabled", reason: "definition-mode", definition });
      const mode = enterStructureDefinitionModeV1(repeatedOwned);
      expect(
        structureChildListV1({ facts: repeatedOwned, mode, instance: HERO, slot: "sections" })
          .disabled,
      ).toBeUndefined();
      expect(
        routeOwned(
          planStructureInstanceEditV1({
            basis: BASIS,
            facts: repeatedOwned,
            mode,
            instance: HERO,
            intents: reorder("c:b", "up"),
          }),
        ),
      ).toEqual([
        {
          kind: "instance.update",
          id: "i:hero1",
          changes: {
            fills: { sections: { kind: "child-list", items: [restatedB, restatedA] } },
          },
        },
      ]);
    });
  });

  it("lowers an assembly parameter to params; a part's fills only through the separate override", () => {
    const part = read(
      { title: { kind: "literal", value: "Deals" } },
      { id: "a:deals", part: "list" },
    );
    const title = [
      { kind: "slot.set", slot: "title", value: { kind: "literal", value: "Leads" } },
    ] as const;
    expect(
      planStructureInstanceEditV1({ basis: BASIS, facts: OWNED, instance: part, intents: title }),
    ).toEqual({ kind: "disabled", reason: "assembly-part", assembly: "a:deals", part: "list" });
    const assembly: SourceTargetCatalogAssemblyV1 = {
      id: "a:deals",
      path: "src/deals.tsx",
      blueprint: { name: "CRUD", version: "1" },
      params: { collection: "deals", withRecordPage: false },
      integrity: "clean",
      upgrade: "none",
      parts: { list: { state: "present", instance: "i:hero1" } },
      borrowed: {},
    };
    expect(
      routeOwned(
        planStructureAssemblyEditV1({
          basis: BASIS,
          facts: OWNED,
          assembly,
          params: { withRecordPage: true },
        }),
      ),
    ).toEqual([
      { kind: "assembly.update", id: "a:deals", changes: { params: { withRecordPage: true } } },
    ]);
    expect(
      planStructureAssemblyEditV1({ basis: BASIS, facts: OWNED, assembly, params: {} }),
    ).toEqual({ kind: "disabled", reason: "empty" });
    expect(
      routeOwned(
        planStructureInstanceEditV1({
          basis: BASIS,
          facts: OWNED,
          instance: part,
          intents: title,
          override: true,
        }),
      ),
    ).toEqual([
      {
        kind: "instance.update",
        id: "i:hero1",
        changes: { fills: { title: { kind: "literal", value: "Leads" } }, override: true },
      },
    ]);
  });

  it("takes definition mode for a slot or parameter edit where the owned element does not render once; the entries carry no scope", () => {
    const repeatedOwned = facts({
      mount: "i:hero1",
      renderScope: { scope: "repeated", reason: "uses" },
    });
    const title = [
      { kind: "slot.set", slot: "title", value: { kind: "literal", value: "Leads" } },
    ] as const;
    const definition = { path: "src/cards.tsx", name: "Card" };
    expect(
      planStructureInstanceEditV1({
        basis: BASIS,
        facts: repeatedOwned,
        instance: HERO,
        intents: title,
      }),
    ).toEqual({ kind: "disabled", reason: "definition-mode", definition });
    const mode = enterStructureDefinitionModeV1(repeatedOwned);
    expect(
      routeOwned(
        planStructureInstanceEditV1({
          basis: BASIS,
          facts: repeatedOwned,
          mode,
          instance: HERO,
          intents: title,
        }),
      ),
    ).toEqual([
      {
        kind: "instance.update",
        id: "i:hero1",
        changes: { fills: { title: { kind: "literal", value: "Leads" } } },
      },
    ]);
    const assembly: SourceTargetCatalogAssemblyV1 = {
      id: "a:deals",
      path: "src/deals.tsx",
      blueprint: { name: "CRUD", version: "1" },
      params: { withRecordPage: false },
      integrity: "clean",
      upgrade: "none",
      parts: { list: { state: "present", instance: "i:hero1" } },
      borrowed: {},
    };
    expect(
      planStructureAssemblyEditV1({
        basis: BASIS,
        facts: repeatedOwned,
        assembly,
        params: { withRecordPage: true },
      }),
    ).toEqual({ kind: "disabled", reason: "definition-mode", definition });
    expect(
      routeOwned(
        planStructureAssemblyEditV1({
          basis: BASIS,
          facts: repeatedOwned,
          mode,
          assembly,
          params: { withRecordPage: true },
        }),
      ),
    ).toEqual([
      { kind: "assembly.update", id: "a:deals", changes: { params: { withRecordPage: true } } },
    ]);
    // A mode of another definition does not cover it.
    const other = enterStructureDefinitionModeV1(
      facts({ address: address("s3", "Sidebar", "src/sidebar.tsx") }),
    );
    expect(
      planStructureInstanceEditV1({
        basis: BASIS,
        facts: repeatedOwned,
        mode: other,
        instance: HERO,
        intents: title,
      }),
    ).toMatchObject({ reason: "definition-mode" });
  });
});

describe("what the inspector shows", () => {
  it("definition mode: its bar while it covers the element, else its button where the element may render more than once", () => {
    const repeated = facts({ renderScope: { scope: "repeated", reason: "uses" } });
    expect(structureDefinitionShownV1(undefined, facts())).toBeNull();
    expect(structureDefinitionShownV1(undefined, repeated)).toBe("button");
    expect(structureDefinitionShownV1(undefined, { ...repeated, writable: false })).toBeNull();
    expect(structureDefinitionShownV1(enterStructureDefinitionModeV1(repeated), repeated)).toBe(
      "bar",
    );
  });
});

describe("child rows", () => {
  const list = {
    children: [
      { key: "c:a", item: "library:Section", up: false, down: true },
      { key: "c:b", item: "library:Section", up: true, down: false },
    ],
  };
  const [first, second] = list.children as [
    (typeof list.children)[number],
    (typeof list.children)[number],
  ];
  const key = (over: Partial<Parameters<typeof structureChildKeyV1>[0]>) =>
    structureChildKeyV1({
      key: "ArrowDown",
      altKey: true,
      onRow: true,
      list,
      child: first,
      blocked: null,
      ...over,
    });

  it("Alt+ArrowUp and Alt+ArrowDown on the row move the child; another key, no Alt or a button inside the row do nothing", () => {
    expect(key({})).toEqual({ kind: "move", direction: "down" });
    expect(key({ key: "ArrowUp", child: second })).toEqual({ kind: "move", direction: "up" });
    expect(key({ altKey: false })).toBeNull();
    expect(key({ onRow: false })).toBeNull();
    expect(key({ key: "ArrowLeft" })).toBeNull();
  });

  it("a child that cannot move says why: the inspector's block, the list's reason, or its end", () => {
    expect(key({ key: "ArrowUp" })).toEqual({ kind: "refuse", text: "c:a is already first." });
    expect(key({ child: second })).toEqual({ kind: "refuse", text: "c:b is already last." });
    expect(key({ blocked: "Saving…" })).toEqual({ kind: "refuse", text: "Saving…" });
    expect(
      key({ list: { ...list, disabled: { kind: "disabled", reason: "unwritable" } } }),
    ).toEqual({
      kind: "refuse",
      text: "The project may not write this element's module.",
    });
  });

  it("a moved child takes the focus once read back at another place; its gesture ending otherwise drops it", () => {
    const pending = {
      id: "i:hero1",
      slot: "sections",
      key: "c:a",
      at: 0,
      field: "slot:i:hero1:sections",
    };
    const row = { id: "i:hero1", slot: "sections", key: "c:a", index: 1 };
    const gesture = { field: "slot:i:hero1:sections" };
    expect(structureChildSettleV1(pending, row, { gesture })).toBe("focus");
    expect(structureChildSettleV1(pending, { ...row, index: 0 }, { gesture })).toBe("wait");
    expect(structureChildSettleV1(pending, { ...row, key: "c:b" }, { gesture })).toBe("wait");
    expect(structureChildSettleV1(null, row, { gesture })).toBe("wait");
    expect(structureChildSettleV1(pending, row, { phase: "idle" })).toBe("drop");
    expect(structureChildSettleV1(pending, row, { gesture: { field: "content" } })).toBe("drop");
  });
});
