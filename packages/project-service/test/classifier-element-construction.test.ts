/**
 * Derived element construction: bounded child positions, source-owned candidates,
 * row-key questions, pending replay and ordinary validated DataSource/DataTable fill.
 *
 * Real: the shipped library tables, schema specialization, expression enumeration, the NF executor, program
 * assembly, the memory store, the standard source coordinator, the program adapter and the tool
 * host. Injected: accepted history and dependency ports, as in `program-template-tools`.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { programClassifierCatalog } from "./helpers/classifier-catalog.js";

import {
  buildClassifierConstructionPool,
  type ClassifierCatalogPort,
  type ClassifierCatalogSlot,
  type ClassifierConstruction,
  type ClassifierFill,
  type ClassifierSlot,
} from "@karst/classifier/construction-pool";
import {
  QuestionBook,
  askSlots,
  interpretSlots,
  resolveSelectedChildren,
  decisionAnswer,
  CLASSIFIER_TIE_RULE,
  questionIds,
  type Interpreted,
} from "@karst/classifier/rounds";
import { buildClassifierSpanPool } from "@karst/classifier/spans";
import { offeredFor } from "./classifier-eval/classify.js";
import {
  APP,
  SESSION,
  controllerFor,
  harness as programHarness,
  instanceModule,
  recorded,
  scriptedClassifier,
  target,
  turn,
} from "./helpers/classifier-program-harness.js";

/** The element-construction cases offer DataSource and DataTableElement unless they name others. */
const harness = (options: Parameters<typeof programHarness>[0] = {}) =>
  programHarness({ exports: ["DataSource", "DataTableElement"], ...options });

const view = (id: string, rest: Partial<ClassifierCatalogSlot>): ClassifierCatalogSlot => ({
  id,
  kind: "literal",
  required: false,
  type: "string",
  literal: { kind: "string" },
  dependsOn: [],
  ...rest,
});
const shell = (slots: readonly ClassifierSlot[]): ClassifierConstruction => ({
  id: "c0",
  template: { library: "Layout" },
  name: "Layout",
  description: null,
  roles: [],
  fixed: {},
  slots,
});
const result = (): Interpreted => ({ fills: {}, interpretations: [], problems: [] });
const readerOf = (book: QuestionBook, decisions: Record<string, string>, used: string[] = []) => ({
  rule: CLASSIFIER_TIE_RULE,
  get: (id: string) => {
    used.push(id);
    const picked = decisions[id];
    return picked === undefined
      ? undefined
      : decisionAnswer(book.entries.get(id)!.question.type, picked);
  },
});
const keyOfLabel = (book: QuestionBook, id: string, label: string): string =>
  Object.entries(book.entries.get(id)!.labels).find(([, text]) => text === label)![0];
const arrayShape = {
  kind: "array" as const,
  members: [
    { name: "key", type: "string", required: true },
    { name: "header", type: "string", required: true },
  ],
};
const sortShape = {
  kind: "object" as const,
  members: [
    { name: "key", type: "string", required: true },
    { name: "descending", type: "boolean | undefined", required: false },
  ],
};

describe("derived element construction questions", () => {
  it("fixes rows before specializing keys, preserves family candidates and defers selected children", async () => {
    const calls: Readonly<Record<string, ClassifierFill>>[] = [];
    const catalog: ClassifierCatalogPort = {
      list: async () =>
        ["Root", "Panel", "Table"].map((name) => ({
          template: { library: name },
          description: null,
          slots: name === "Table" ? [{ id: "rows", kind: "scope-binding", required: true }] : [],
        })),
      expressionSlot: async () => undefined,
      read: async (ref, fills) => {
        calls.push(fills);
        if ("library" in ref && ref.library === "Panel")
          return [
            view("children", { kind: "child-list", candidates: [{ value: { library: "Root" } }] }),
          ];
        if ("library" in ref && ref.library === "Table")
          return [view("rows", { kind: "scope-binding", required: true })];
        const views = [
          view("children", {
            kind: "child-list",
            templates: ["Panel"],
            candidates: [{ value: { library: "Panel" } }],
          }),
          view("views", { kind: "child-list", candidates: [{ value: { library: "Table" } }] }),
        ];
        const selectedFamily = fills.children;
        if (selectedFamily?.kind === "child-list" && selectedFamily.items.length > 0)
          views.push(
            view("children[0]/children", {
              kind: "child-list",
              candidates: [{ value: { library: "Root" } }],
            }),
          );
        const selected = fills.views;
        if (selected?.kind === "child-list" && selected.items.length > 0) {
          const fixed = selected.items[0]!.fills.rows;
          views.push(
            view("views[0]/rows", {
              kind: "scope-binding",
              required: true,
              candidates: [{ value: "rows" }],
            }),
          );
          views.push(
            view("views[0]/columns", {
              from: "row-keys",
              of: "views[0]/rows",
              rowKeys: arrayShape,
              candidates:
                fixed === undefined
                  ? []
                  : [
                      { value: "title", type: "string" },
                      { value: "priority", type: "number" },
                    ],
            }),
          );
        }
        return views;
      },
    };
    const pool = await buildClassifierConstructionPool(catalog);
    if ("refused" in pool) throw new Error("unexpected refusal");
    expect(pool.constructions.map((row) => row.name)).toEqual(["Root"]);
    const root = pool.constructions[0]!;
    const child = root.slots.find((slot) => slot.slot === "views");
    if (child?.kind !== "child-list") throw new Error("missing list");
    expect(calls).toHaveLength(3);
    const selected = await child.children[0]!.load!(0);
    expect(selected?.fixed).toEqual({ rows: { kind: "scope-binding", name: "rows" } });
    expect(selected?.slots[0]).toMatchObject({
      kind: "row-keys",
      fields: [{ name: "title" }, { name: "priority" }],
    });
    const nested = root.slots.find((slot) => slot.slot === "children");
    if (nested?.kind !== "child-list") throw new Error("missing family list");
    const panel = await nested.children[0]!.load!(0);
    // A repeated root remains available without recursively loading its tree.
    expect(panel?.slots[0]).toMatchObject({
      kind: "child-list",
      children: [{ name: "Root", deferred: true }],
    });
  });

  it("keeps duplicate positions, ignores answers after end and asks item slots later", async () => {
    const loaded: number[] = [];
    const slot: ClassifierSlot = {
      kind: "child-list",
      slot: "children",
      path: "children",
      doc: null,
      required: true,
      children: [
        {
          template: { library: "Text" },
          name: "Text",
          description: null,
          fixed: {},
          slots: [],
          deferred: true,
          load: async (index) => {
            loaded.push(index);
            return {
              template: { library: "Text" },
              name: "Text",
              description: null,
              fixed: {},
              slots: [
                {
                  kind: "text",
                  slot: "text",
                  path: `children[${index}]/text`,
                  doc: null,
                  required: true,
                  literal: "string",
                },
              ],
            };
          },
        },
      ],
    };
    const construction = shell([slot]);
    const book = new QuestionBook();
    const spans = buildClassifierSpanPool("greeting");
    const asked = askSlots(book, construction, construction.slots, spans, "", 4);
    expect(book.entries.size).toBe(4);
    const decisions = {
      q1: "o0",
      q2: "o0",
      q3: "end",
      q4: "o0",
      "q1-o0-q1": "s0",
      "q2-o0-q1": "s0",
    };
    const used: string[] = [];
    await resolveSelectedChildren(
      book,
      construction,
      asked,
      spans,
      readerOf(book, decisions, used),
      4,
    );
    expect(loaded).toEqual([0, 1]);
    expect(book.entries.size).toBe(6);
    const out = result();
    interpretSlots(book, readerOf(book, decisions, used), asked, out);
    expect(out.fills.children).toEqual({
      kind: "child-list",
      items: [0, 1].map(() => ({
        template: { library: "Text" },
        fills: { text: { kind: "literal", value: "greeting" } },
      })),
    });
    expect(out.problems).toEqual([]);
    expect(used).not.toContain("q4");
    // Resolve all occupied positions before interpreting the configured capacity boundary.
    await resolveSelectedChildren(
      book,
      construction,
      asked,
      spans,
      readerOf(book, { ...decisions, q3: "o0", q4: "o0" }),
      4,
    );
    expect(loaded).toEqual([0, 1]); // An already invalid list does not request more item slots.
    const bounded = result();
    interpretSlots(
      book,
      readerOf(book, { ...decisions, q3: "o0", q4: "o0", "q3-o0-q1": "s0", "q4-o0-q1": "s0" }),
      asked,
      bounded,
    );
    expect(bounded.problems).toContainEqual(
      expect.objectContaining({ code: "unfillable", reason: expect.stringContaining("all 4") }),
    );
    expect(bounded.fills.children).toBeUndefined();
  });

  it("factors schema-order columns and refuses header overflow without truncating", () => {
    const slot: ClassifierSlot = {
      kind: "row-keys",
      key: "key",
      slot: "columns",
      path: "columns",
      doc: null,
      required: true,
      fields: [{ name: "title" }, { name: "status" }],
      shape: arrayShape,
    };
    const construction = shell([slot]);
    const book = new QuestionBook(2);
    const spans = buildClassifierSpanPool("Custom heading");
    const asked = askSlots(book, construction, [slot], spans);
    const out = result();
    interpretSlots(book, readerOf(book, { q1: "yes", q2: "no" }), asked, out);
    expect(out.problems).toContainEqual(
      expect.objectContaining({
        code: "unfillable",
        reason: expect.stringContaining("header choices"),
      }),
    );
    expect(
      [...book.entries.values()].every(
        (row) => row.question.type !== "choice" || Object.keys(row.question.criteria).length <= 2,
      ),
    ).toBe(true);
  });

  it("omits an unselected column array so the source default can complete it", () => {
    const slot: ClassifierSlot = {
      kind: "row-keys",
      key: "key",
      slot: "columns",
      path: "columns",
      doc: null,
      required: true,
      fields: [{ name: "title" }],
      shape: arrayShape,
    };
    const construction = shell([slot]);
    const book = new QuestionBook();
    const asked = askSlots(book, construction, [slot], buildClassifierSpanPool("table"));
    const out = result();
    interpretSlots(book, readerOf(book, { q1: "no" }), asked, out);
    expect(out.fills).toEqual({});
    expect(out.problems).toEqual([]);
  });

  it("retains a visible request choice for an over-bound optional child list", async () => {
    const catalog: ClassifierCatalogPort = {
      list: async () =>
        ["Root", "One", "Two"].map((library) => ({
          template: { library },
          description: null,
          slots: [],
        })),
      expressionSlot: async () => undefined,
      read: async (ref) =>
        "library" in ref && ref.library === "Root"
          ? [
              view("children", {
                kind: "child-list",
                candidates: [{ value: { library: "One" } }, { value: { library: "Two" } }],
              }),
            ]
          : [],
    };
    const pool = await buildClassifierConstructionPool(catalog, 2);
    if ("refused" in pool) throw new Error("refused");
    const construction = pool.constructions[0]!;
    const book = new QuestionBook(2);
    const asked = askSlots(
      book,
      construction,
      construction.slots,
      buildClassifierSpanPool("children"),
    );
    const requested = result();
    interpretSlots(book, readerOf(book, { q1: "o1" }), asked, requested);
    expect(requested.problems).toContainEqual(
      expect.objectContaining({
        code: "unfillable",
        reason: expect.stringContaining("children exceed"),
      }),
    );
    const defaults = result();
    interpretSlots(book, readerOf(book, { q1: "o0" }), asked, defaults);
    expect(defaults.problems).toEqual([]);
  });

  it("asks menu links keyed by href, with labels and without icons", async () => {
    // AppShellNav's shape: an optional member the classifier cannot enumerate, such as an icon, is
    // never asked.
    const items = view("items", {
      from: "route-links",
      type: "readonly { label: string; href: string; icon?: LucideIcon }[]",
      rowKeys: {
        kind: "array",
        members: [
          { name: "label", type: "string", required: true },
          { name: "href", type: "string", required: true },
          { name: "icon", type: "(LucideIcon) | undefined", required: false },
        ],
      },
      candidates: [{ value: "/" }, { value: "/task-2" }],
    });
    const catalog: ClassifierCatalogPort = {
      list: async () => [{ template: { library: "Nav" }, description: null, slots: [] }],
      read: async () => [items],
      expressionSlot: async () => undefined,
    };
    const pool = await buildClassifierConstructionPool(catalog);
    if ("refused" in pool) throw new Error("refused");
    const construction = pool.constructions[0]!;
    const book = new QuestionBook();
    const asked = askSlots(
      book,
      construction,
      construction.slots,
      buildClassifierSpanPool("a night menu"),
    );
    // Per page: membership, then its label (the derived label first).
    expect([...book.entries.values()].map((row) => row.question.type)).toEqual([
      "noul",
      "choice",
      "noul",
      "choice",
    ]);
    expect(book.entries.get("q4")!.labels.o0).toBe("Task 2");
    const chosen = result();
    interpretSlots(book, readerOf(book, { q1: "no", q3: "yes", q4: "o0" }), asked, chosen);
    expect(chosen.fills.items).toEqual({
      kind: "literal",
      value: [{ label: "Task 2", href: "/task-2" }],
    });
    const plain = result();
    interpretSlots(book, readerOf(book, { q1: "yes", q2: "o0", q3: "no" }), asked, plain);
    expect(plain.fills.items).toEqual({ kind: "literal", value: [{ label: "Home", href: "/" }] });
  });

  it("offers a nullable literal union's members from the view's literal, keeping a member spelled with `|` whole", async () => {
    const catalog: ClassifierCatalogPort = {
      list: async () => [{ template: { library: "Tone" }, description: null, slots: [] }],
      expressionSlot: async () => undefined,
      read: async () => [
        view("tone", {
          required: true,
          type: '"a|b" | "c" | null',
          literal: { kind: "union", values: ["a|b", "c"] },
        }),
      ],
    };
    const pool = await buildClassifierConstructionPool(catalog);
    if ("refused" in pool) throw new Error("refused");
    expect(pool.constructions[0]!.slots).toMatchObject([
      {
        slot: "tone",
        kind: "choice",
        options: [
          { label: "a|b", fill: { kind: "literal", value: "a|b" } },
          { label: "c", fill: { kind: "literal", value: "c" } },
        ],
      },
    ]);
  });

  it("asks a date literal from the request's strict ISO dates only", async () => {
    const catalog: ClassifierCatalogPort = {
      list: async () => [{ template: { library: "Due" }, description: null, slots: [] }],
      expressionSlot: async () => undefined,
      read: async () => [view("due", { required: true, type: "Date", literal: { kind: "date" } })],
    };
    const pool = await buildClassifierConstructionPool(catalog);
    if ("refused" in pool) throw new Error("refused");
    const slots = pool.constructions[0]!.slots;
    expect(slots).toMatchObject([{ slot: "due", kind: "text", literal: "date" }]);
    const construction = shell(slots);
    const book = new QuestionBook();
    // `today` and the spaced date-time are in the span pool's dates but are not strict ISO text.
    const asked = askSlots(
      book,
      construction,
      slots,
      buildClassifierSpanPool("due 2026-03-01, not today or 2026-03-02 10:00"),
    );
    expect(Object.values(book.entries.get("q1")!.labels)).toEqual(
      expect.arrayContaining(["2026-03-01"]),
    );
    expect(Object.values(book.entries.get("q1")!.labels)).not.toEqual(
      expect.arrayContaining(["today"]),
    );
    const out = result();
    interpretSlots(book, readerOf(book, { q1: "s0" }), asked, out);
    expect(out.fills.due).toEqual({ kind: "literal", value: "2026-03-01" });
  });

  it("does not offer a nonexistent default for required sort objects", () => {
    const slot: ClassifierSlot = {
      kind: "row-keys",
      key: "key",
      slot: "sort",
      path: "sort",
      doc: null,
      required: true,
      fields: [{ name: "priority" }],
      shape: sortShape,
    };
    const construction = shell([slot]);
    const book = new QuestionBook();
    askSlots(book, construction, [slot], buildClassifierSpanPool("sort"));
    expect(book.entries.get("q1")?.labels).toEqual({ o0: "priority" });
    const out = result();
    interpretSlots(
      book,
      readerOf(book, { q1: "o0", q2: "o1" }),
      askSlots(new QuestionBook(), construction, [slot], buildClassifierSpanPool("sort")),
      out,
    );
    expect(out.fills.sort).toEqual({
      kind: "literal",
      value: { key: "priority", descending: true },
    });
  });

  it("asks filter inputs keyed by name, labeled as headers are, copying each field's kind and options", async () => {
    // FieldFilter's: defaulted to every field, so it is asked (RecordList's, without one, is not).
    const fields = view("fields", {
      default: "every field",
      from: "filter-fields",
      of: "collection",
      dependsOn: ["collection"],
      type: "readonly { ... }[]",
      literal: undefined,
      rowKeys: {
        kind: "array",
        members: [
          { name: "name", type: "string", required: true },
          { name: "label", type: "string", required: true },
          {
            name: "kind",
            type: '"enum" | "boolean" | "date"',
            required: true,
            values: ["enum", "boolean", "date"],
          },
          { name: "options", type: "readonly string[] | undefined", required: false },
        ],
      },
      whereFields: [
        { name: "done", kind: "boolean", required: false },
        { name: "status", kind: "enum", required: true, values: ["active", "archived"] },
      ],
    });
    const catalog: ClassifierCatalogPort = {
      list: async () => [{ template: { library: "Filters" }, description: null, slots: [] }],
      read: async () => [fields],
      expressionSlot: async () => undefined,
    };
    const pool = await buildClassifierConstructionPool(catalog);
    if ("refused" in pool) throw new Error("refused");
    const construction = pool.constructions[0]!;
    expect(construction.slots).toMatchObject([
      {
        kind: "row-keys",
        key: "name",
        fields: [
          { name: "done", fixed: { kind: "boolean" } },
          { name: "status", fixed: { kind: "enum", options: ["active", "archived"] } },
        ],
      },
    ]);
    const book = new QuestionBook();
    const asked = askSlots(
      book,
      construction,
      construction.slots,
      buildClassifierSpanPool("Stage"),
    );
    // Per field: membership and its label; kind and options are never asked.
    expect([...book.entries.values()].map((row) => [row.question.type, row.label])).toEqual([
      ["noul", "fields/done membership"],
      ["choice", "fields/done/label"],
      ["noul", "fields/status membership"],
      ["choice", "fields/status/label"],
    ]);
    expect((book.entries.get("q3")!.question as { instructions: string }).instructions).toContain(
      "Does the request ask to filter by status?",
    );
    expect(book.entries.get("q4")!.labels).toEqual({ o0: "status", o1: "Stage" });
    const chosen = result();
    interpretSlots(book, readerOf(book, { q1: "no", q3: "yes", q4: "o1" }), asked, chosen);
    expect(chosen).toMatchObject({
      problems: [],
      fills: {
        fields: {
          kind: "literal",
          value: [
            { name: "status", label: "Stage", kind: "enum", options: ["active", "archived"] },
          ],
        },
      },
    });
    // Nothing chosen leaves the source default (every field).
    const none = result();
    interpretSlots(book, readerOf(book, { q1: "no", q3: "no" }), asked, none);
    expect(none.fills).toEqual({});
  });

  it("makes filter inputs unfillable for a collection with no enum, boolean, date or number field", async () => {
    // Required, as the catalog read shows a filter-fields slot whose default refuses.
    const fields = view("fields", {
      from: "filter-fields",
      of: "collection",
      dependsOn: ["collection"],
      required: true,
      type: "readonly { ... }[]",
      literal: undefined,
      rowKeys: { kind: "array", members: [{ name: "name", type: "string", required: true }] },
      whereFields: [],
    });
    const catalog: ClassifierCatalogPort = {
      list: async () => [{ template: { library: "Filters" }, description: null, slots: [] }],
      read: async () => [fields],
      expressionSlot: async () => undefined,
    };
    const pool = await buildClassifierConstructionPool(catalog);
    if ("refused" in pool) throw new Error("refused");
    expect(JSON.stringify(pool)).toContain("no enum, boolean, date or number field to filter");
    expect(
      pool.constructions.flatMap((row) => row.slots).some((slot) => slot.kind === "row-keys"),
    ).toBe(false);
  });

  it("asks unknown accessors and exact-typed scalar accessors as Choices over their eligible existing bindings", async () => {
    const catalog: ClassifierCatalogPort = {
      expressionSlot: async () => undefined,
      list: async () =>
        ["State", "Conditional", "Toggle"].map((library) => ({
          template: { library },
          description: null,
          slots:
            library === "State"
              ? []
              : [
                  {
                    id: library === "Conditional" ? "when" : "checked",
                    kind: "scope-binding",
                    required: true,
                  },
                ],
        })),
      read: async (ref, fills) => {
        if (!("library" in ref) || ref.library !== "State") return [];
        const views = [
          view("content", {
            kind: "child-list",
            candidates: [{ value: { library: "Conditional" } }, { value: { library: "Toggle" } }],
          }),
        ];
        const item = fills.content?.kind === "child-list" ? fills.content.items[0] : undefined;
        if (
          item !== undefined &&
          "template" in item &&
          "library" in item.template &&
          item.template.library === "Conditional"
        ) {
          views.push(
            view("content[0]/when", {
              kind: "scope-binding",
              required: true,
              type: "() => unknown",
              anyAccessor: true,
              candidates: [
                { value: "loading", type: "() => boolean" },
                { value: "value", type: "() => boolean" },
              ],
            }),
          );
        }
        if (
          item !== undefined &&
          "template" in item &&
          "library" in item.template &&
          item.template.library === "Toggle"
        ) {
          views.push(
            view("content[0]/checked", {
              kind: "scope-binding",
              required: true,
              type: "() => boolean",
              candidates: [
                { value: "loading", type: "() => boolean", typeChecked: false } as never,
                { value: "value", type: "() => boolean" },
              ],
            }),
          );
        }
        return views;
      },
    };
    const pool = await buildClassifierConstructionPool(catalog);
    if ("refused" in pool) throw new Error("refused");
    // Neither child is a root: each has a required scope-binding slot.
    expect(pool.constructions.map((row) => row.name)).toEqual(["State"]);
    const content = pool.constructions[0]!.slots[0];
    if (content?.kind !== "child-list") throw new Error("no content");
    const toggle = (await content.children[1]!.load!(0))!;
    expect(toggle.slots).toMatchObject([
      {
        slot: "checked",
        kind: "choice",
        options: [
          { label: "loading", fill: { kind: "scope-binding", name: "loading" } },
          { label: "value", fill: { kind: "scope-binding", name: "value" } },
        ],
      },
    ]);
    const conditional = (await content.children[0]!.load!(0))!;
    expect(conditional.fixed).toEqual({});
    expect(conditional.slots).toMatchObject([
      {
        slot: "when",
        path: "content[0]/when",
        kind: "choice",
        required: true,
        options: [
          {
            label: "loading",
            criterion: "the binding loading (() => boolean)",
            fill: { kind: "scope-binding", name: "loading" },
          },
          { label: "value", fill: { kind: "scope-binding", name: "value" } },
        ],
      },
    ]);
    const book = new QuestionBook();
    const construction = shell(conditional.slots);
    const asked = askSlots(
      book,
      construction,
      conditional.slots,
      buildClassifierSpanPool("show while on"),
    );
    const out = result();
    interpretSlots(book, readerOf(book, { q1: "o1" }), asked, out);
    expect(out.fills).toEqual({ when: { kind: "scope-binding", name: "value" } });
  });

  it("reads a section's dependents per related collection, dropping the default that would leave them waiting", async () => {
    const catalog: ClassifierCatalogPort = {
      expressionSlot: async () => undefined,
      list: async () => [{ template: { library: "Section" }, description: null, slots: [] }],
      read: async (_ref, fills) => {
        const chosen =
          fills.relatedCollection?.kind === "literal" ? fills.relatedCollection.value : undefined;
        return [
          view("collection", { required: true, candidates: [{ value: "projects" }] }),
          view("relatedCollection", {
            from: "related-collections",
            dependsOn: ["collection"],
            candidates: [{ value: "comment" }, { value: "note" }],
          }),
          chosen === undefined
            ? view("parentField", {
                kind: "field-path",
                required: true,
                type: null,
                dependsOn: ["relatedCollection"],
                waitingFor: ["relatedCollection"],
              })
            : view("parentField", {
                kind: "field-path",
                required: true,
                dependsOn: ["relatedCollection"],
                candidates: chosen === "comment" ? [{ value: "parentId" }] : [],
              }),
        ];
      },
    };
    const pool = await buildClassifierConstructionPool(catalog);
    if ("refused" in pool) throw new Error("refused");
    // `note` has no link field to pick, so only `comment` is offered, with its parent field.
    expect(pool.constructions[0]!.slots).toMatchObject([
      {
        slot: "relatedCollection",
        kind: "choice",
        options: [
          {
            label: "comment",
            dependents: [{ slot: "parentField", kind: "choice", options: [{ label: "parentId" }] }],
          },
        ],
      },
    ]);
    expect(
      (pool.constructions[0]!.slots[0] as ClassifierSlot & { kind: "choice" }).options,
    ).toHaveLength(1);
  });

  it("makes a section unfillable when no related collection leaves its required dependents fillable", async () => {
    const catalog: ClassifierCatalogPort = {
      expressionSlot: async () => undefined,
      list: async () => [{ template: { library: "Section" }, description: null, slots: [] }],
      read: async (_ref, fills) => [
        view("collection", { required: true, candidates: [{ value: "projects" }] }),
        view("relatedCollection", {
          from: "related-collections",
          dependsOn: ["collection"],
          candidates: [{ value: "note" }],
        }),
        fills.relatedCollection === undefined
          ? view("parentField", {
              kind: "field-path",
              required: true,
              type: null,
              dependsOn: ["relatedCollection"],
              waitingFor: ["relatedCollection"],
            })
          : view("parentField", {
              kind: "field-path",
              required: true,
              dependsOn: ["relatedCollection"],
              candidates: [],
            }),
      ],
    };
    const pool = await buildClassifierConstructionPool(catalog);
    if ("refused" in pool) throw new Error("refused");
    expect(JSON.stringify(pool)).toContain("no option leaves its required dependents fillable");
    expect(
      pool.constructions
        .flatMap((row) => row.slots)
        .some((slot) => slot.kind === "choice" && slot.slot === "relatedCollection"),
    ).toBe(false);
  });

  it("keeps enum and date group choices, asks only date buckets and never asks derived enum order", async () => {
    const catalog: ClassifierCatalogPort = {
      expressionSlot: async () => undefined,
      list: async () => [{ template: { library: "Chart" }, description: null, slots: [] }],
      read: async (_ref, fills) => {
        const field =
          fills.groupField?.kind === "field-path" ? fills.groupField.path[0] : undefined;
        return [
          view("groupField", {
            kind: "field-path",
            required: true,
            candidates: [
              { value: "due", type: "Date" },
              { value: "status", type: "string" },
            ],
          }),
          ...(field === "status"
            ? [
                view("groupOrder", {
                  from: "group-order",
                  of: "groupField",
                  dependsOn: ["groupField"],
                  type: "readonly string[]",
                  literal: undefined,
                }),
              ]
            : []),
          ...(field === "status"
            ? []
            : [
                view("bucket", {
                  from: "date-bucket",
                  dependsOn: ["groupField"],
                  ...(field === undefined
                    ? { type: null, literal: undefined, waitingFor: ["groupField"] }
                    : {
                        type: '"day" | "week" | "month"',
                        literal: { kind: "union" as const, values: ["day", "week", "month"] },
                      }),
                }),
              ]),
        ];
      },
    };
    const pool = await buildClassifierConstructionPool(catalog);
    if ("refused" in pool) throw new Error("refused");
    expect(pool.constructions[0]!.slots).toMatchObject([
      {
        slot: "groupField",
        options: [
          {
            label: "due",
            dependents: [
              {
                slot: "bucket",
                kind: "choice",
                options: [
                  { label: "template default" },
                  { label: "day" },
                  { label: "week" },
                  { label: "month" },
                ],
              },
            ],
          },
          { label: "status" },
        ],
      },
    ]);
    expect(
      (pool.constructions[0]!.slots[0] as ClassifierSlot & { kind: "choice" }).options[1]!
        .dependents,
    ).toBeUndefined();
  });

  // ChangeFieldAction's `label` and RecordKanban's `statusLabel` are `of` their field: asked, each
  // chosen field would add a text question nobody asked for.
  it("never asks a field's label, which a page's labels or the field's name fill", async () => {
    const catalog: ClassifierCatalogPort = {
      expressionSlot: async () => undefined,
      list: async () => [
        { template: { library: "ChangeFieldAction" }, description: null, slots: [] },
      ],
      read: async (_ref, fills) => {
        const chosen = fills.field?.kind === "field-path";
        const waiting = chosen ? {} : { type: null, literal: undefined, waitingFor: ["field"] };
        return [
          view("field", {
            kind: "field-path",
            required: true,
            candidates: [
              { value: "status", type: "string" },
              { value: "priority", type: "string" },
            ],
          }),
          view("values", {
            from: "group-order",
            of: "field",
            dependsOn: ["field"],
            type: "readonly string[]",
            literal: undefined,
            ...waiting,
          }),
          view("label", { from: "field-label", of: "field", dependsOn: ["field"], ...waiting }),
        ];
      },
    };
    const pool = await buildClassifierConstructionPool(catalog);
    if ("refused" in pool) throw new Error("refused");
    const slots = pool.constructions[0]!.slots;
    expect(slots.map((slot) => slot.slot)).toEqual(["field"]);
    expect(
      (slots[0] as ClassifierSlot & { kind: "choice" }).options.map((option) => option.dependents),
    ).toEqual([undefined, undefined]);
  });

  it("asks a bound subject only for a comparison: a differently named rows binding still does not fit", async () => {
    const catalog: ClassifierCatalogPort = {
      expressionSlot: async () => undefined,
      list: async () =>
        ["Root", "Table", "Compare"].map((library) => ({
          template: { library },
          description: null,
          slots:
            library === "Root"
              ? []
              : [
                  {
                    id: library === "Table" ? "rows" : "subject",
                    kind: "scope-binding",
                    required: true,
                  },
                ],
        })),
      read: async (_ref, fills) => {
        const views = [
          view("views", {
            kind: "child-list",
            candidates: [{ value: { library: "Table" } }, { value: { library: "Compare" } }],
          }),
        ];
        const item = fills.views?.kind === "child-list" ? fills.views.items[0] : undefined;
        const name =
          item !== undefined && "template" in item && "library" in item.template
            ? item.template.library
            : undefined;
        const bound = item !== undefined && "fills" in item && Object.keys(item.fills).length > 0;
        if (name === "Table")
          views.push(
            view("views[0]/rows", {
              kind: "scope-binding",
              required: true,
              candidates: [{ value: "items", type: "() => readonly unknown[]" }],
            }),
            view("views[0]/columns", {
              from: "row-keys",
              of: "views[0]/rows",
              dependsOn: ["views[0]/rows"],
              waitingFor: ["views[0]/rows"],
              rowKeys: arrayShape,
            }),
          );
        if (name === "Compare")
          views.push(
            view("views[0]/subject", {
              kind: "scope-binding",
              required: true,
              candidates: [{ value: "count", type: "() => number" }],
            }),
            view("views[0]/operator", {
              from: "comparison-operators",
              of: "views[0]/subject",
              dependsOn: ["views[0]/subject"],
              required: true,
              ...(bound
                ? {
                    type: '"equals"',
                    literal: { kind: "union" as const, values: ["equals"] },
                    candidates: [{ value: "equals" }],
                  }
                : { type: null, waitingFor: ["views[0]/subject"] }),
            }),
          );
        return views;
      },
    };
    const pool = await buildClassifierConstructionPool(catalog);
    if ("refused" in pool) throw new Error("refused");
    const views = pool.constructions[0]!.slots[0];
    if (views?.kind !== "child-list") throw new Error("no views");
    expect(await views.children[0]!.load!(0)).toBeUndefined();
    const compare = await views.children[1]!.load!(0);
    expect(compare?.slots).toMatchObject([
      {
        slot: "subject",
        kind: "choice",
        options: [{ label: "count", dependents: [{ slot: "operator", comparison: true }] }],
      },
    ]);
  });

  it("keeps a lone relationship field fixed under an optional member's option, so the fill names it", async () => {
    const catalog: ClassifierCatalogPort = {
      expressionSlot: async () => undefined,
      list: async () => [{ template: { library: "Edit" }, description: null, slots: [] }],
      read: async (_ref, fills) => [
        view("relationship", {
          type: "boolean",
          literal: { kind: "boolean" },
          optionalMember: true,
        }),
        ...(fills.relationship?.kind === "literal" && fills.relationship.value === true
          ? [
              view("relationshipField", {
                kind: "field-path",
                required: true,
                type: "string",
                candidates: [{ value: "projectId", type: "string | null" }],
              }),
            ]
          : []),
      ],
    };
    const pool = await buildClassifierConstructionPool(catalog);
    if ("refused" in pool) throw new Error("refused");
    const relationship = pool.constructions[0]!.slots[0];
    if (relationship?.kind !== "choice") throw new Error("no relationship Choice");
    expect(
      relationship.options.find((option) => option.label === "true")!.dependents,
    ).toMatchObject([{ slot: "relationshipField", kind: "fixed", label: "projectId" }]);
    const book = new QuestionBook();
    const asked = askSlots(
      book,
      shell([relationship]),
      [relationship],
      buildClassifierSpanPool("move a task"),
    );
    const out = result();
    interpretSlots(book, readerOf(book, { q1: keyOfLabel(book, "q1", "true") }), asked, out);
    expect(out).toEqual({
      fills: {
        relationship: { kind: "literal", value: true },
        relationshipField: { kind: "field-path", path: ["projectId"] },
      },
      interpretations: ["relationship: true", "relationshipField: projectId (only candidate)"],
      problems: [],
    });
  });

  it("makes an unavailable optional sort explicit while retaining the default", async () => {
    const catalog: ClassifierCatalogPort = {
      list: async () => [{ template: { library: "Table" }, description: null, slots: [] }],
      expressionSlot: async () => undefined,
      read: async () => [
        view("sort", {
          from: "row-keys",
          rowKeys: sortShape,
          candidates: ["a", "b"].map((value) => ({ value })),
        }),
      ],
    };
    const pool = await buildClassifierConstructionPool(catalog, 2);
    if ("refused" in pool) throw new Error("refused");
    const construction = pool.constructions[0]!;
    const book = new QuestionBook(2);
    const asked = askSlots(
      book,
      construction,
      construction.slots,
      buildClassifierSpanPool("sort b"),
    );
    const sorted = result();
    interpretSlots(book, readerOf(book, { q1: "o1" }), asked, sorted);
    expect(sorted.problems).toContainEqual(expect.objectContaining({ code: "unfillable" }));
    const defaults = result();
    interpretSlots(book, readerOf(book, { q1: "o0" }), asked, defaults);
    expect(defaults.problems).toEqual([]);
    expect(defaults.fills).toEqual({});
  });
});

it("constructs DataSource plus derived DataTable through ordinary validated fill", async () => {
  const h = await harness();
  const classifier = scriptedClassifier({
    members: ["DataSource of projects"],
    rules: [
      { q: /at views\[0\], or end/u, pick: /^DataTableElement/u },
      {
        q: /DataSource of projects:.*Does the latest request ask for a condition on status/u,
        pick: true,
      },
      {
        q: /DataSource of projects:.*If the request constrains status, which condition/u,
        pick: /status equals "archived"/u,
      },
      { q: /Does the request ask for a (title|status) column/u, pick: true },
      { q: /header for title/u, pick: '"Project name"' },
      { q: /header for status/u, pick: '"status"' },
      { q: /Initial ordering/u, pick: /sort by the field priority/u },
      { q: /descending for priority/u, pick: /descending order/u },
      { q: /Shows one search box/u, pick: "true" },
    ],
  });
  const outcome = await controllerFor(h, classifier).run(
    turn(
      'Show archived projects in a searchable table with title headed "Project name" and status, sorted by priority descending.',
    ),
  );
  expect(outcome, JSON.stringify(outcome)).toMatchObject({ next: { kind: "done" } });
  recorded(outcome);
  expect((outcome.trace as any).requests.map((row: any) => row.purpose)).toContain(
    "classifier-round-1-items",
  );
  const firstItems = classifier.requests.findIndex((row) =>
    Object.values(row.questions).some((question) =>
      /header for title/u.test(question.instructions),
    ),
  );
  expect(firstItems).toBeGreaterThan(0);
  expect(
    Object.values(classifier.requests[firstItems]!.questions).some((row) =>
      /header for title/u.test(row.instructions),
    ),
  ).toBe(true);
  expect(
    Object.values(classifier.requests[firstItems - 1]!.questions).some((row) =>
      /at views\[0\]/u.test(row.instructions),
    ),
  ).toBe(true);
  expect(await h.headMain()).toContain("<ProjectsDataSource />");
  const own = await h.headAt(instanceModule("projects-data-source"));
  expect(own).toContain(
    'columns={[{ key: "title", header: "Project name" }, { key: "status", header: "status" }]}',
  );
  expect(own).toContain('initialSort={{ key: "priority", descending: true }}');
  expect(own).toContain('status: { equals: "archived" }');
  expect(own).toMatch(/searchable(?:[\s/>]|=\{true\})/u);
  expect(own).not.toContain("hole(");
  expect(await h.revisions()).toBe(2);
}, 120_000);

it("preserves the review correction in lazily selected item questions", async () => {
  const h = await harness();
  const classifier = scriptedClassifier((state) => ({
    members: ["DataSource of projects"],
    rules: [
      { q: /at views\[0\], or end/u, pick: /^DataTableElement/u },
      { q: /Does the request ask for a title column/u, pick: true },
      {
        q: /header for title/u,
        pick: state.not_done === "Project name" ? '"Project name"' : '"Wrong"',
      },
    ],
    review: [{ leftover: "Project name", next: /^DataSource of projects/u }],
  }));
  const outcome = await controllerFor(h, classifier).run(
    turn('Show a projects table with title headed "Project name", replacing "Wrong".'),
  );
  expect(outcome, outcome.summary).toMatchObject({ next: { kind: "done" } });
  const corrected = classifier.requests.find(
    (row) =>
      row.state.not_done === "Project name" &&
      Object.values(row.questions).some((question) =>
        /header for title/u.test(question.instructions),
      ),
  );
  expect(corrected).toBeDefined();
  expect(await h.headAt(instanceModule("projects-data-source"))).toContain(
    'header: "Project name"',
  );
  expect(await h.revisions()).toBe(2);
}, 120_000);

it("bounds recursive selected-child requests and writes nothing", async () => {
  const h = await harness();
  const catalog: ClassifierCatalogPort = {
    expressionSlot: async () => undefined,
    list: async () => [{ template: { library: "Loop" }, description: null, slots: [] }],
    read: async (_ref, fills) => {
      let own = fills;
      let prefix = "";
      while (own.children?.kind === "child-list" && own.children.items.length > 0) {
        own = own.children.items[0]!.fills;
        prefix += "children[0]/";
      }
      return [
        view(`${prefix}children`, {
          kind: "child-list",
          required: true,
          candidates: [{ value: { library: "Loop" } }],
        }),
      ];
    },
  };
  const classifier = scriptedClassifier({
    members: ["Loop"],
    rules: [{ q: /at .+children\[0\], or end|at children\[0\], or end/u, pick: /^Loop/u }],
  });
  const outcome = await controllerFor(h, classifier, {
    catalog: async () => catalog,
    childSlotRounds: 2,
  }).run(turn("nested loops"));
  expect(outcome).toMatchObject({
    next: {
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        repair: { params: { reason: "unfillable-slot" } },
      },
    },
    summary: expect.stringContaining("2 question expansion rounds"),
  });
  expect(classifier.requests).toHaveLength(3);
  expect(await h.revisions()).toBe(1);
  expect(await h.draftMain()).toBe(await h.headMain());
  const handed = await controllerFor(h, classifier, {
    catalog: async () => catalog,
    childSlotRounds: 2,
  }).run(turn("nested loops", { route: "classifier-then-agent" }));
  expect(handed).toMatchObject({
    next: { kind: "handoff", prompt: expect.stringContaining("question expansion rounds") },
  });
  expect(await h.revisions()).toBe(1);
  expect(await h.draftMain()).toBe(await h.headMain());
}, 120_000);

it("resumes a child-list position tie with stable selected-item question ids", async () => {
  const h = await harness();
  const message = "Show a projects table with title.";
  const classifier = scriptedClassifier({
    members: ["DataSource of projects"],
    rules: [
      { q: /at views\[0\], or end/u, tie: [/^DataTableElement/u, /^Banner/u] },
      { q: /Does the request ask for a title column/u, pick: true },
    ],
  });
  const controller = controllerFor(h, classifier);
  const pending = await controller.run(turn(message));
  expect(pending.next).toEqual({ kind: "pending" });
  expect(await h.revisions()).toBe(1);
  const form = pending.pending!.form;
  if (form.kind !== "pick") throw new Error(`a ${form.kind} form`);
  const option = form.options.find((row) => row.label === "DataTableElement")!;
  const resumed = await controller.run(
    turn(option.label, {
      pending: { turnId: "classifier_tie", request: message, pending: pending.pending! },
      answer: { turnId: "classifier_tie", answer: { option: option.key } },
    }),
  );
  expect(resumed, resumed.summary).toMatchObject({ next: { kind: "done" } });
  expect((resumed.trace as any).requests.map((row: any) => row.purpose)).toEqual([
    "classifier-round-1-items",
    "classifier-review-1",
  ]);
  expect(await h.headAt(instanceModule("projects-data-source"))).toContain('header: "title"');
  expect(await h.revisions()).toBe(2);
}, 120_000);

// ---------------------------------------------------------------------------------------------
// Wave 7 reach: conditions, rows, timeline and the edit
// relationship picker, read through the real catalog.

describe("row and condition constructions", () => {
  const SCHEMA = `import { collection } from "karst/db";
export const Projects = collection("projects", { title: { type: "text", required: true } });
export const Tasks = collection("tasks", {
  label: { type: "text", required: true },
  done: { type: "boolean" },
  dueDate: { type: "date" },
  project: { type: "relationship", collection: "projects" },
});
`;
  const EXPORTS = [
    "DataSource",
    "RowsEach",
    "FieldCondition",
    "EditRecordAction",
    "RowsTimeline",
    "StateNumber",
    "ValueCondition",
    "FieldSwitch",
    "FieldCase",
    "ValueCase",
  ];
  const binding = (name: string): ClassifierFill => ({ kind: "scope-binding", name });
  const slotOf = (slots: readonly ClassifierSlot[] | undefined, name: string): ClassifierSlot => {
    const found = slots?.find((slot) => slot.slot === name);
    if (found === undefined)
      throw new Error(`no slot ${name} in ${JSON.stringify(slots?.map((slot) => slot.slot))}`);
    return found;
  };
  const choiceOf = (
    slots: readonly ClassifierSlot[] | undefined,
    name: string,
  ): ClassifierSlot & { kind: "choice" } => {
    const found = slotOf(slots, name);
    if (found.kind !== "choice") throw new Error(`${name} is a ${found.kind}`);
    return found;
  };
  const optionOf = (slot: ClassifierSlot & { kind: "choice" }, label: string) =>
    slot.options.find((option) => option.label === label)!;
  const labelsOf = (slot: ClassifierSlot & { kind: "choice" }) =>
    slot.options.map((option) => option.label);
  async function childOf(slot: ClassifierSlot, name: string) {
    if (slot.kind !== "child" && slot.kind !== "child-list")
      throw new Error(`${slot.slot} is a ${slot.kind}`);
    const plan = await slot.children.find((child) => child.name === name)?.load?.(0);
    if (plan === undefined) throw new Error(`${name} does not fit ${slot.path}`);
    return plan;
  }
  /** A question of `book` by slot path whose instructions match `context`. */
  const questionOf = (book: QuestionBook, path: string, context: RegExp): string => {
    const found = [...book.entries].find(
      ([, entry]) =>
        entry.label === path &&
        context.test((entry.question as { instructions: string }).instructions),
    );
    if (found === undefined) throw new Error(`no question ${path} ${String(context)}`);
    return found[0];
  };
  const keyOf = (book: QuestionBook, id: string, label: string): string =>
    Object.entries(book.entries.get(id)!.labels).find(([, text]) => text === label)![0];

  let pool: Exclude<
    Awaited<ReturnType<typeof buildClassifierConstructionPool>>,
    { refused: unknown }
  >;
  const construction = (name: string, anchor?: string) =>
    pool.constructions.find(
      (row) => row.name === name && (anchor === undefined || row.anchor?.value === anchor),
    )!;
  beforeAll(async () => {
    const h = await harness({ exports: EXPORTS, schema: SCHEMA });
    const observed = await h.coordinator.observe(SESSION, "draft");
    const port = await programClassifierCatalog(() => h.service)({ target, observed } as never);
    if ("refused" in port) throw new Error(JSON.stringify(port));
    const built = await buildClassifierConstructionPool(port);
    if ("refused" in built) throw new Error(JSON.stringify(built));
    pool = built;
  }, 120_000);
  const rowContent = async (name: string) => {
    const tasks = construction("DataSource", "tasks");
    const each = await childOf(slotOf(tasks.slots, "views"), "RowsEach");
    return { tasks, each, plan: await childOf(slotOf(each.slots, "content"), name) };
  };

  it("RowsEach asks its layout and children; a FieldCondition row binds record and keeps the date field in its field Choice", async () => {
    const { each, plan } = await rowContent("FieldCondition");
    expect(each.fixed).toEqual({ rows: binding("rows") });
    expect(labelsOf(choiceOf(each.slots, "layout"))).toEqual(["stack", "grid"]);
    expect(plan.fixed).toEqual({ record: binding("record") });
    const field = choiceOf(plan.slots, "field");
    expect(labelsOf(field)).toEqual(["done", "dueDate", "label"]);
    // The operator Choice is read per field: its options are that field kind's operators.
    const operator = (label: string) => choiceOf(optionOf(field, label).dependents, "operator");
    expect(labelsOf(operator("done"))).toEqual(["equals", "not-equals"]);
    expect(labelsOf(operator("label"))).toEqual(["equals", "not-equals"]);
    expect(labelsOf(operator("dueDate"))).toEqual(["before", "after", "before-now", "after-now"]);
    // The value is asked under each operator that takes one, and is required there; never beside the operator.
    expect(optionOf(field, "dueDate").dependents!.map((slot) => slot.slot)).toEqual(["operator"]);
    expect(optionOf(operator("dueDate"), "before").dependents).toMatchObject([
      { slot: "value", kind: "text", literal: "date", required: true },
    ]);
    expect(optionOf(operator("dueDate"), "before-now").dependents).toBeUndefined();
    expect(optionOf(operator("dueDate"), "after-now").dependents).toBeUndefined();
    expect(optionOf(operator("done"), "equals").dependents).toMatchObject([
      {
        slot: "value",
        kind: "choice",
        required: true,
        options: [{ label: "true" }, { label: "false" }],
      },
    ]);
  });

  it("a -now operator fills no value; before fills the request's ISO date", async () => {
    const { tasks, plan } = await rowContent("FieldCondition");
    const book = new QuestionBook();
    // Only the comparison is interpreted here; the content and fallback children are not chosen.
    const asked = askSlots(
      book,
      tasks,
      plan.slots,
      buildClassifierSpanPool("show overdue before 2026-03-01"),
    ).filter((item) => item.slot.slot === "field");
    const field = questionOf(book, "views[0]/content[0]/field", /./u);
    const operator = questionOf(book, "views[0]/content[0]/operator", /field dueDate:/u);
    const value = questionOf(book, "views[0]/content[0]/value", /operator before:/u);
    // No value question exists under before-now or after-now.
    expect(
      [...book.entries.values()].some(
        (entry) =>
          entry.label === "views[0]/content[0]/value" &&
          /operator (before|after)-now:/u.test(
            (entry.question as { instructions: string }).instructions,
          ),
      ),
    ).toBe(false);
    const now = result();
    interpretSlots(
      book,
      readerOf(book, {
        [field]: keyOf(book, field, "dueDate"),
        [operator]: keyOf(book, operator, "before-now"),
      }),
      asked,
      now,
    );
    expect(now).toMatchObject({ problems: [] });
    expect(now.fills).toEqual({
      field: { kind: "field-path", path: ["dueDate"] },
      operator: { kind: "literal", value: "before-now" },
    });
    const before = result();
    interpretSlots(
      book,
      readerOf(book, {
        [field]: keyOf(book, field, "dueDate"),
        [operator]: keyOf(book, operator, "before"),
        [value]: keyOf(book, value, "2026-03-01"),
      }),
      asked,
      before,
    );
    expect(before.fills).toMatchObject({
      operator: { kind: "literal", value: "before" },
      value: { kind: "literal", value: "2026-03-01" },
    });
  });

  it("ValueCondition asks its subject among the comparable accessors, its operator and value following the binding's type", async () => {
    const content = slotOf(construction("StateNumber").slots, "content");
    const plan = await childOf(content, "ValueCondition");
    // StateNumber's setters and actions are not subjects.
    const subject = choiceOf(plan.slots, "subject");
    expect(subject.options).toMatchObject([{ label: "value", fill: binding("value") }]);
    const operator = choiceOf(subject.options[0]!.dependents, "operator");
    expect(labelsOf(operator)).toEqual(["equals", "not-equals", "greater-than", "less-than"]);
    expect(optionOf(operator, "greater-than").dependents).toMatchObject([
      { slot: "value", kind: "text", literal: "number", required: true },
    ]);
  });

  it("EditRecordAction asks only its optional button text: its field list, links included, is the template's default", async () => {
    const { plan } = await rowContent("EditRecordAction");
    expect(plan.fixed).toEqual({ rowId: binding("rowId") });
    expect(plan.slots.map((slot) => [slot.slot, slot.required, slot.kind])).toEqual([
      ["label", false, "text"],
    ]);
  });

  it("RowsTimeline fixes its only date field and asks the title field and order", async () => {
    const plan = await childOf(
      slotOf(construction("DataSource", "tasks").slots, "views"),
      "RowsTimeline",
    );
    expect(plan.fixed).toEqual({ rows: binding("rows") });
    expect(plan.slots.map((slot) => slot.slot)).toEqual(
      expect.arrayContaining(["titleField", "order"]),
    );
    // The only date field is filled without a question, and traced.
    expect(slotOf(plan.slots, "dateField")).toMatchObject({
      kind: "fixed",
      fill: { kind: "field-path", path: ["dueDate"] },
      label: "dueDate",
    });
    const book = new QuestionBook();
    const asked = askSlots(
      book,
      construction("DataSource", "tasks"),
      [slotOf(plan.slots, "dateField")],
      buildClassifierSpanPool("a timeline"),
    );
    expect(book.entries.size).toBe(0);
    const out = result();
    interpretSlots(book, readerOf(book, {}), asked, out);
    expect(out).toEqual({
      fills: { dateField: { kind: "field-path", path: ["dueDate"] } },
      interpretations: ["views[0]/dateField: dueDate (only candidate)"],
      problems: [],
    });
    expect(labelsOf(choiceOf(plan.slots, "order"))).toEqual([
      "template default",
      "newest",
      "oldest",
    ]);
  });

  it("FieldSwitch asks the case kind and subject once, then each case's comparison and content, and fills the subject into every case", async () => {
    const { tasks, plan } = await rowContent("FieldSwitch");
    const cases = slotOf(plan.slots, "cases");
    if (cases.kind !== "cases") throw new Error(`cases is a ${cases.kind}`);
    expect(cases.kinds.map((kind) => kind.plan.name)).toEqual(["FieldCase", "ValueCase"]);
    const book = new QuestionBook();
    const spans = buildClassifierSpanPool("a done banner or an open banner");
    const asked = askSlots(book, tasks, [cases], spans);
    // One question: the kind and subject together.
    expect(book.entries.size).toBe(1);
    expect(Object.values(book.entries.get("q1")!.labels)).toEqual(
      expect.arrayContaining(["FieldCase on done", "FieldCase on dueDate", "FieldCase on label"]),
    );
    const decisions: Record<string, string> = { q1: keyOf(book, "q1", "FieldCase on done") };
    const decideAt = (path: string, context: RegExp, label: string) => {
      const id = questionOf(book, path, context);
      decisions[id] = keyOf(book, id, label);
    };
    const at = (index: number, rest: string) => `views[0]/content[0]/cases[${index}]/${rest}`;
    await resolveSelectedChildren(book, tasks, asked, spans, readerOf(book, decisions), 4);
    // Per position: the comparison (end first) with the value nested under each operator; no subject question.
    expect(
      [...book.entries.values()].some((entry) => /cases\[\d\]\/field$/u.test(entry.label)),
    ).toBe(false);
    expect(
      Object.values(book.entries.get(questionOf(book, at(0, "operator"), /./u))!.labels),
    ).toEqual(["end", "equals", "not-equals", "not stated"]);
    decideAt(at(0, "operator"), /./u, "equals");
    decideAt(at(0, "value"), /operator equals:/u, "true");
    decideAt(at(1, "operator"), /./u, "equals");
    decideAt(at(1, "value"), /operator equals:/u, "false");
    decideAt(at(2, "operator"), /./u, "end");
    await resolveSelectedChildren(book, tasks, asked, spans, readerOf(book, decisions), 4);
    decideAt(at(0, "content"), /./u, "Banner");
    decideAt(at(1, "content"), /./u, "Banner");
    await resolveSelectedChildren(book, tasks, asked, spans, readerOf(book, decisions), 4);
    const [done, open] = ["done", "open"].map((word) =>
      spans.spans.find((span) => span.includes(word))!,
    );
    decideAt(at(0, "content/text"), /./u, done!);
    decideAt(at(1, "content/text"), /./u, open!);
    const out = result();
    interpretSlots(book, readerOf(book, decisions), asked, out);
    expect(out.problems).toEqual([]);
    const banner = (text: string) => ({
      kind: "child-template",
      template: { project: expect.anything() },
      fills: { text: { kind: "literal", value: text } },
    });
    expect(out.fills.cases).toEqual({
      kind: "child-list",
      items: (
        [
          [true, done!],
          [false, open!],
        ] as const
      ).map(([value, text]) => ({
        template: { library: "FieldCase" },
        fills: {
          record: binding("record"),
          field: { kind: "field-path", path: ["done"] },
          operator: { kind: "literal", value: "equals" },
          value: { kind: "literal", value },
          content: banner(text),
        },
      })),
    });
  });
});

it("chart valueField options carry aggregate choices while the field default still counts", async () => {
  const h = await harness({ exports: ["CollectionChart"] });
  const observed = await h.coordinator.observe(SESSION, "draft");
  const port = await programClassifierCatalog(() => h.service)({ target, observed } as never);
  if ("refused" in port) throw new Error(JSON.stringify(port));
  const pool = await buildClassifierConstructionPool(port);
  if ("refused" in pool) throw new Error(JSON.stringify(pool));
  const chart = pool.constructions.find(
    (row) => row.name === "CollectionChart" && row.anchor?.value === "projects",
  )!;
  const field = chart.slots.find((slot) => slot.slot === "valueField");
  if (field?.kind !== "choice") throw new Error(JSON.stringify(field));
  expect(field.options.map((option) => option.label)).toEqual(["template default", "priority"]);
  expect(field.options[0]!.dependents).toBeUndefined();
  for (const option of field.options.slice(1)) {
    expect(option.dependents).toMatchObject([
      {
        slot: "aggregate",
        kind: "choice",
        required: false,
        options: [
          { label: "template default" },
          { label: "sum" },
          { label: "average" },
          { label: "min" },
          { label: "max" },
        ],
      },
    ]);
  }
  expect(chart.slots.some((slot) => slot.slot === "aggregate")).toBe(false);
  await h.service.close();
}, 120_000);

describe("grouping, tone and chart classifier choices", () => {
  const tones = ["default", "secondary", "destructive", "outline", "success", "warning"];

  it("asks field membership then one seven-option tone Choice per value, ignoring unselected fields", async () => {
    const catalog: ClassifierCatalogPort = {
      list: async () => [{ template: { library: "List" }, description: null, slots: [] }],
      expressionSlot: async () => undefined,
      read: async () => [
        view("tones", {
          from: "field-tones",
          of: "collection",
          dependsOn: ["collection"],
          literal: undefined,
          rowKeys: {
            kind: "array",
            members: [
              { name: "key", type: "string", required: true },
              { name: "value", type: "string", required: true },
              {
                name: "tone",
                type: tones.map((value) => JSON.stringify(value)).join(" | "),
                required: true,
                values: tones,
              },
            ],
          },
          whereFields: [
            { name: "status", kind: "enum", required: false, values: ["todo", "done"] },
            { name: "flag", kind: "boolean", required: false },
          ],
        }),
      ],
    };
    const pool = await buildClassifierConstructionPool(catalog);
    if ("refused" in pool) throw new Error(JSON.stringify(pool));
    const construction = pool.constructions[0]!;
    expect(construction.slots).toMatchObject([
      {
        kind: "field-tones",
        fields: [
          { name: "status", values: ["todo", "done"] },
          { name: "flag", values: ["true", "false"] },
        ],
      },
    ]);
    const book = new QuestionBook();
    const asked = askSlots(
      book,
      construction,
      construction.slots,
      buildClassifierSpanPool("done is success"),
    );
    expect([...book.entries.values()].map((entry) => entry.question.type)).toEqual([
      "noul",
      "choice",
      "choice",
      "noul",
      "choice",
      "choice",
    ]);
    expect(Object.values(book.entries.get("q2")!.labels)).toEqual(["no tone", ...tones]);
    expect(questionIds(asked)).toEqual(["q1", "q2", "q3", "q4", "q5", "q6"]);
    expect(
      await offeredFor(
        [
          {
            template: { library: "List" },
            fills: {
              tones: {
                kind: "literal",
                value: [{ key: "status", value: "done", tone: "success" }],
              },
            },
          },
        ],
        pool,
        buildClassifierSpanPool("done success"),
      ),
    ).toEqual({ reachable: true, unchecked: [] });
    expect(
      await offeredFor(
        [
          {
            template: { library: "List" },
            fills: {
              tones: { kind: "literal", value: [{ key: "status", value: "done", tone: "pink" }] },
            },
          },
        ],
        pool,
        buildClassifierSpanPool("done pink"),
      ),
    ).toMatchObject({ reachable: false, gap: "catalog" });
    const used: string[] = [];
    const out = result();
    interpretSlots(
      book,
      readerOf(
        book,
        { q1: "yes", q2: "o0", q3: keyOfLabel(book, "q3", "success"), q4: "no" },
        used,
      ),
      asked,
      out,
    );
    expect(out).toEqual({
      fills: {
        tones: { kind: "literal", value: [{ key: "status", value: "done", tone: "success" }] },
      },
      interpretations: ["tones/status/done: success"],
      problems: [],
    });
    expect(used).not.toContain("q5");
    expect(used).not.toContain("q6");
    const off = result();
    interpretSlots(book, readerOf(book, { q1: "no", q4: "no" }), asked, off);
    expect(off).toEqual({ fills: {}, interpretations: [], problems: [] });
    const boolean = result();
    interpretSlots(
      book,
      readerOf(book, { q1: "no", q4: "yes", q5: keyOfLabel(book, "q5", "warning"), q6: "o0" }),
      asked,
      boolean,
    );
    expect(boolean.fills).toEqual({
      tones: { kind: "literal", value: [{ key: "flag", value: "true", tone: "warning" }] },
    });
  });

  it("keeps a tone tie pending and refuses a selected field whose seven tones exceed the configured bound", async () => {
    const slot: ClassifierSlot = {
      kind: "field-tones",
      slot: "tones",
      path: "tones",
      doc: null,
      required: false,
      fields: [{ name: "status", values: ["done"] }],
      tones,
    };
    const book = new QuestionBook();
    const asked = askSlots(book, shell([slot]), [slot], buildClassifierSpanPool("done"));
    const out = result();
    interpretSlots(
      book,
      {
        rule: CLASSIFIER_TIE_RULE,
        get: (id) =>
          id === "q1" ? decisionAnswer("noul", "yes") : decisionAnswer("choice", ["o5", "o6"]),
      },
      asked,
      out,
    );
    expect(out.problems).toMatchObject([
      {
        kind: "tie",
        label: "tones/status/done",
        options: [{ label: "success" }, { label: "warning" }],
      },
    ]);
    const narrow = new QuestionBook(6);
    const limited = askSlots(narrow, shell([slot]), [slot], buildClassifierSpanPool("done"));
    const rejected = result();
    interpretSlots(narrow, readerOf(narrow, { q1: "yes" }), limited, rejected);
    expect(rejected.problems).toMatchObject([{ kind: "uncovered", code: "unfillable" }]);
  });

  it("Selection offers open modes; relationship-only FieldFilter and assignment actions use their eligible fields", async () => {
    const h = await harness({
      exports: ["Selection", "RecordList", "RecordDetail", "FieldFilter", "AssignToMeAction"],
      schema: APP["src/schema.ts"]!.replace(
        'done: { type: "boolean" },',
        'memo: { type: "text" }, project: { type: "relationship", collection: "projects" },',
      ).replace(
        'priority: { type: "number" },\n});',
        'priority: { type: "number" },\n}, { title: "title" });',
      ),
    });
    const observed = await h.coordinator.observe(SESSION, "draft");
    const port = await programClassifierCatalog(() => h.service)({ target, observed } as never);
    if ("refused" in port) throw new Error(JSON.stringify(port));
    const pool = await buildClassifierConstructionPool(port);
    if ("refused" in pool) throw new Error(JSON.stringify(pool));
    const selection = pool.constructions.find((row) => row.name === "Selection")!;
    const open = selection.slots.find((slot) => slot.slot === "open");
    if (open?.kind !== "choice") throw new Error(JSON.stringify(open));
    expect(open.options.map((option) => option.label)).toEqual([
      "template default",
      "beside",
      "sheet",
      "dialog",
    ]);
    const filter = pool.constructions.find(
      (row) => row.name === "FieldFilter" && row.anchor?.value === "tasks",
    )!;
    const relationship = filter.slots.find((slot) => slot.slot === "relationship");
    if (relationship?.kind !== "choice") throw new Error(JSON.stringify(relationship));
    const field = relationship.options
      .find((option) => option.label === "true")!
      .dependents!.find((slot) => slot.slot === "relationshipField");
    if (field?.kind !== "choice" && field?.kind !== "fixed") throw new Error(JSON.stringify(field));
    expect(JSON.stringify(field)).toContain("projectId");
    expect(JSON.stringify(filter.slots)).not.toMatch(
      /relationshipRequired|relationshipLabelField/u,
    );
    expect(filter.slots.some((slot) => slot.kind === "unfillable")).toBe(false);
    expect(
      relationship.options.find((option) => option.label === "false")!.dependents,
    ).toMatchObject([{ kind: "unfillable" }]);
    // A titled collection's RecordList titleField may be left to its default; an untitled one is asked.
    const titleField = (anchor: string) =>
      pool.constructions
        .find((row) => row.name === "RecordList" && row.anchor?.value === anchor)!
        .slots.find((slot) => slot.slot === "titleField");
    expect(titleField("projects")).toMatchObject({
      kind: "choice",
      required: false,
      options: expect.arrayContaining([expect.objectContaining({ label: "template default" })]),
    });
    expect(titleField("tasks")).toMatchObject({ required: true });
    expect(JSON.stringify(titleField("tasks"))).not.toContain("template default");
    const list = pool.constructions.find(
      (row) => row.name === "RecordList" && row.anchor?.value === "tasks",
    )!;
    const actions = list.slots.find((slot) => slot.slot === "rowActions");
    if (actions?.kind !== "child-list") throw new Error(JSON.stringify(actions));
    const assign = await actions.children.find((child) => child.name === "AssignToMeAction")!.load!(
      0,
    );
    expect(assign!.fixed).toEqual({ rowId: { kind: "scope-binding", name: "rowId" } });
    const assignField = assign!.slots.find((slot) => slot.slot === "field");
    if (assignField?.kind !== "choice") throw new Error(JSON.stringify(assignField));
    expect(assignField.options.map((option) => option.label)).toEqual(["label", "memo"]);
    await h.service.close();
  }, 120_000);
});

it("The classifier builds a grouped toned task list in a sheet Selection through ordinary validated fill", async () => {
  const schema = APP["src/schema.ts"]!.replace(
    'done: { type: "boolean" },',
    'done: { type: "boolean" }, status: { type: "enum", values: ["todo", "done"] },',
  );
  const h = await harness({
    exports: ["Selection", "RecordList", "RecordDetail", "OpenRecordAction"],
    schema,
  });
  const classifier = scriptedClassifier({
    members: ["Selection"],
    rules: [
      { q: /The collection shared by the list and detail/u, pick: '"tasks"' },
      { q: /Open the selected detail/u, pick: '"sheet"' },
      { q: /The record list\./u, pick: /^RecordList/u },
      { q: /The record detail\./u, pick: /^RecordDetail/u },
      { q: /Show the records as a table or as cards/u, pick: '"table"' },
      { q: /True sorts from the largest value down/u, pick: "false" },
      { q: /field shown as each record's title/u, pick: /the field label/u },
      { q: /field shown as each record's detail/u, pick: /the field status/u },
      { q: /Group records by this/u, pick: /the field status/u },
      { q: /Does the request ask for badge tones on status/u, pick: true },
      { q: /Badge tone for status equal to "done"/u, pick: "success" },
      { q: /Badge tone for status equal to "todo"/u, pick: "warning" },
      { q: /at list\/rowActions\[0\], or end/u, pick: /^OpenRecordAction/u },
    ],
  });
  const outcome = await controllerFor(h, classifier).run(
    turn(
      "Show tasks in a table grouped by status, done success and todo warning, opening task details in a sheet.",
    ),
  );
  expect(outcome, JSON.stringify(outcome)).toMatchObject({ next: { kind: "done" } });
  recorded(outcome);
  expect(await h.headMain()).toContain("<TasksSelection />");
  const own = await h.headAt(instanceModule("tasks-selection"));
  expect(own).toContain("<Sheet");
  expect(own).toContain('key: "status"');
  expect(own).toContain('["todo", "done"]');
  expect(own).toContain('value: "done", tone: "success"');
  expect(own).toContain('value: "todo", tone: "warning"');
  expect(own).toContain("<RecordDetailView");
  expect(own).not.toContain("hole(");
  expect(await h.revisions()).toBe(2);
  await h.service.close();
}, 120_000);

it("The classifier reports DataChart's arbitrary data expression uncovered and leaves the program unchanged", async () => {
  const h = await harness({ exports: ["DataChart"] });
  const classifier = scriptedClassifier({ members: ["DataChart"] });
  const outcome = await controllerFor(h, classifier).run(
    turn("Show a bar chart of custom request data."),
  );
  expect(outcome).toMatchObject({
    next: {
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        repair: { params: { reason: "unfillable-slot" } },
      },
    },
  });
  expect(outcome.summary).toContain("data");
  expect(await h.revisions()).toBe(1);
  expect(await h.draftMain()).toBe(await h.headMain());
  await h.service.close();
}, 120_000);

it("The classifier asks AggregateCard's required numeric field and offers sum as its default", async () => {
  const h = await harness({
    exports: ["AggregateCard"],
    schema: APP["src/schema.ts"]!.replace(
      'priority: { type: "number" },',
      'priority: { type: "number" }, cost: { type: "number" },',
    ),
  });
  const classifier = scriptedClassifier({
    members: ["AggregateCard of projects"],
    rules: [
      { q: /The numeric field to aggregate/u, pick: /the field priority/u },
      { q: /label|Label/u, pick: /Total priority/u },
    ],
  });
  const outcome = await controllerFor(h, classifier).run(
    turn('Show total project priority as "Total priority".'),
  );
  expect(outcome, JSON.stringify(outcome)).toMatchObject({ next: { kind: "done" } });
  const field = classifier.requests
    .flatMap((request) => Object.values(request.questions))
    .find((question) =>
      Object.values(question.criteria ?? {}).includes("the field priority (number | null)"),
    );
  expect(field).toBeDefined();
  expect(Object.values(field!.criteria!)).not.toContain(
    "Not asked for: leave it to the template's default",
  );
  const aggregate = classifier.requests
    .flatMap((request) => Object.values(request.questions))
    .find(
      (question) =>
        /aggregate|Aggregate/u.test(question.instructions) &&
        Object.values(question.criteria ?? {}).includes('"sum"'),
    );
  expect(Object.values(aggregate!.criteria!)).toContain(
    "Not asked for: leave it to the template's default",
  );
  expect(await h.headAt(instanceModule("projects-aggregate-card"))).toContain('"sum"');
  expect(await h.revisions()).toBe(2);
  await h.service.close();
}, 120_000);
