import type { EntityStatement, FieldSpec, JsonValue } from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import {
  bindAssessedShapeRowRules,
  bindShapeRowRules,
  listShapeMisfits,
  ownShapeRowRules,
  parseShapeMisfitId,
  shapeMisfitId,
  shapeRowRulesKey,
  shapeRowRuleSteps,
} from "../../src/shape/misfits";
import { requireRowRules, type ActivationInput } from "../../src/shape/activation";
import { deriveShapeTransition, type RetainedField } from "../../src/shape/transition";

const S: FieldSpec = { type: { kind: "string" } };
const status = (...values: string[]): FieldSpec => ({ type: { kind: "enum", values } });
const todo = (fields: Record<string, FieldSpec>): EntityStatement => ({
  stmt: "entity",
  name: "Todo",
  fields,
});
const retained = (field: string, declaration: FieldSpec): RetainedField => ({
  entity: "Todo",
  field,
  declaration,
});

function misfitsOf(
  prior: EntityStatement[],
  target: EntityStatement[],
  retainedFields: RetainedField[] = [],
) {
  const transition = deriveShapeTransition({
    prior,
    retained: retainedFields,
    retainedEntities: [],
    target,
    dropRetained: "all",
  });
  return { transition, misfits: listShapeMisfits(transition, target) };
}

describe("misfit ids", () => {
  it("encode kind, entity, field and the removed enum value, and parse back exactly", () => {
    const id = shapeMisfitId({ kind: "enum", entity: "Todo", field: "status", value: "a/b c" });
    expect(id).toBe("enum/Todo/status/a%2Fb%20c");
    expect(parseShapeMisfitId(id)).toEqual({
      kind: "enum",
      entity: "Todo",
      field: "status",
      value: "a/b c",
    });
    expect(parseShapeMisfitId("not-null/Todo/due")).toEqual({
      kind: "not-null",
      entity: "Todo",
      field: "due",
    });
    for (const malformed of [
      "enum/Todo/status",
      "not-null/Todo/due/x",
      "other/Todo/x",
      "unique//x",
      "enum/Todo/s/a b",
      "enum/Todo/s/\ud800",
    ]) {
      expect(parseShapeMisfitId(malformed)).toBeUndefined();
    }
  });

  it("refuses a lone surrogate, which declarations allow in enum values, as malformed", () => {
    expect(() =>
      shapeMisfitId({ kind: "enum", entity: "Todo", field: "status", value: "a\ud800" }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_SHAPE_ROW_RULE_INVALID",
        candidateDisposition: "permanent",
        repair: { id: "resolve-shape-row-rule", params: { reason: "malformed" } },
      }),
    );
    // Without rules, activation lists no misfits and is unaffected.
    const transition = deriveShapeTransition({
      prior: [todo({ title: S, status: status("open", "a\ud800") })],
      retained: [],
      retainedEntities: [],
      target: [todo({ title: S, status: status("open") })],
    });
    expect(shapeRowRuleSteps(transition, [todo({ title: S, status: status("open") })], [])).toEqual(
      [],
    );
  });
});

describe("listing misfits", () => {
  it("lists one enum misfit per removed value with a map to every target value and a delete", () => {
    const { misfits } = misfitsOf(
      [todo({ title: S, status: status("open", "done", "archived", "void") })],
      [todo({ title: S, status: status("open", "done") })],
    );
    expect(misfits).toEqual([
      {
        id: "enum/Todo/status/archived",
        kind: "enum",
        entity: "Todo",
        field: "status",
        value: "archived",
        options: [
          { action: "map-value", to: "open" },
          { action: "map-value", to: "done" },
          { action: "delete-rows" },
        ],
      },
      {
        id: "enum/Todo/status/void",
        kind: "enum",
        entity: "Todo",
        field: "status",
        value: "void",
        options: [
          { action: "map-value", to: "open" },
          { action: "map-value", to: "done" },
          { action: "delete-rows" },
        ],
      },
    ]);
  });

  it("offers set-value by kind for a field that becomes required without a default; a default fills instead", () => {
    const { misfits } = misfitsOf(
      [todo({ title: S })],
      [
        todo({
          title: S,
          priority: { type: { kind: "number" } },
          level: status("low", "high"),
          owner: { type: { kind: "reference", entity: "Todo" } },
          note: { ...S, default: "none" },
        }),
      ],
    );
    expect(misfits.map(({ id, options }) => ({ id, options }))).toEqual([
      {
        id: "not-null/Todo/level",
        options: [
          { action: "set-value", value: "low" },
          { action: "set-value", value: "high" },
          { action: "delete-rows" },
        ],
      },
      // A reference value cannot be typed: only delete is offered.
      { id: "not-null/Todo/owner", options: [{ action: "delete-rows" }] },
      {
        id: "not-null/Todo/priority",
        options: [{ action: "set-value", input: "number" }, { action: "delete-rows" }],
      },
    ]);
  });

  it("offers keep-one for a new unique and delete-retained-column for a retained collision", () => {
    const { misfits } = misfitsOf(
      [todo({ title: S, code: { ...S, optional: true } })],
      [
        todo({
          title: S,
          code: { ...S, optional: true, unique: true },
          due: { type: { kind: "date" }, optional: true },
        }),
      ],
      [retained("due", S)],
    );
    expect(misfits).toEqual([
      {
        id: "retained-collision/Todo/due",
        kind: "retained-collision",
        entity: "Todo",
        field: "due",
        retainedType: "string",
        declaredType: "date",
        options: [{ action: "delete-retained-column" }],
      },
      {
        id: "unique/Todo/code",
        kind: "unique",
        entity: "Todo",
        field: "code",
        options: [{ action: "keep-one", keep: "lowest-id" }],
      },
    ]);
  });
});

describe("removed data", () => {
  const tag = (fields: Record<string, FieldSpec>): EntityStatement => ({
    stmt: "entity",
    name: "Tag",
    fields,
  });

  it("lists each newly retained field and entity once, the entity with an empty field", () => {
    const { transition, misfits } = misfitsOf(
      [todo({ title: S, note: { ...S, optional: true } }), tag({ label: S })],
      [todo({ title: S })],
    );
    expect(misfits).toEqual([
      {
        id: "removed-data/Tag/",
        kind: "removed-data",
        entity: "Tag",
        field: "",
        options: [{ action: "delete-removed" }],
      },
      {
        id: "removed-data/Todo/note",
        kind: "removed-data",
        entity: "Todo",
        field: "note",
        options: [{ action: "delete-removed" }],
      },
    ]);
    expect(parseShapeMisfitId("removed-data/Tag/")).toEqual({
      kind: "removed-data",
      entity: "Tag",
      field: "",
    });
    // A field already retained before is not removed again by this transition.
    const again = deriveShapeTransition({
      prior: [todo({ title: S })],
      retained: transition.retainedAfter,
      retainedEntities: transition.retainedEntitiesAfter,
      target: [todo({ title: S })],
      dropRetained: "all",
    });
    expect(listShapeMisfits(again, [todo({ title: S })])).toEqual([]);
  });

  it("owns a delete-removed rule only for removed data and lowers it to an after-drain drop", () => {
    const target = [todo({ title: S })];
    const { transition } = misfitsOf(
      [todo({ title: S, note: { ...S, optional: true } }), tag({ label: S })],
      target,
    );
    const rules = ownShapeRowRules([
      { misfit: "removed-data/Tag/", action: "delete-removed" },
      { misfit: "removed-data/Todo/note", action: "delete-removed" },
    ]);
    expect(shapeRowRuleSteps(transition, target, rules)).toEqual([
      { kind: "drop-removed", misfit: "removed-data/Tag/", entity: "Tag", field: "" },
      { kind: "drop-removed", misfit: "removed-data/Todo/note", entity: "Todo", field: "note" },
    ]);
    expect(() =>
      ownShapeRowRules([{ misfit: "removed-data/Todo/note", action: "delete-rows" }]),
    ).toThrowError(expect.objectContaining({ code: "KST_SHAPE_ROW_RULE_INVALID" }));
    expect(() =>
      ownShapeRowRules([{ misfit: "not-null/Todo/due", action: "delete-removed" }]),
    ).toThrowError(expect.objectContaining({ code: "KST_SHAPE_ROW_RULE_INVALID" }));
  });

  it("refuses a delete-removed rule the assessment withheld because references keep the table", () => {
    const blocked = [
      {
        id: "removed-data/Tag/",
        kind: "removed-data" as const,
        entity: "Tag",
        field: "",
        rows: 2,
        options: [],
        blockedBy: [{ entity: "Todo", field: "tag", rows: 1 }],
      },
    ];
    expect(() =>
      bindAssessedShapeRowRules(
        blocked,
        ownShapeRowRules([{ misfit: "removed-data/Tag/", action: "delete-removed" }]),
      ),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_SHAPE_ROW_RULE_INVALID",
        repair: {
          id: "resolve-shape-row-rule",
          params: expect.objectContaining({
            reason: "delete-blocked",
            misfit: "removed-data/Tag/",
          }),
        },
      }),
    );
  });
});

describe("owning untrusted rules", () => {
  it("returns canonical frozen rules", () => {
    const rules = ownShapeRowRules([
      { action: "map-value", to: "done", misfit: "enum/Todo/status/archived" },
      { misfit: "not-null/Todo/priority", action: "set-value", value: 0 },
      { misfit: "unique/Todo/code", action: "keep-one" },
    ]);
    expect(JSON.stringify(rules)).toBe(
      JSON.stringify([
        { misfit: "enum/Todo/status/archived", action: "map-value", to: "done" },
        { misfit: "not-null/Todo/priority", action: "set-value", value: 0 },
        { misfit: "unique/Todo/code", action: "keep-one" },
      ]),
    );
    expect(Object.isFrozen(rules) && Object.isFrozen(rules[0])).toBe(true);
  });

  it("sorts the object keys of a set value, so a reordered stored copy keys equal", () => {
    const supplied = ownShapeRowRules([
      { misfit: "not-null/Todo/meta", action: "set-value", value: { b: 1, aa: [{ z: 1, y: 2 }] } },
    ]);
    expect(JSON.stringify(supplied[0]!)).toBe(
      JSON.stringify({
        misfit: "not-null/Todo/meta",
        action: "set-value",
        value: { aa: [{ y: 2, z: 1 }], b: 1 },
      }),
    );
    const reordered = [
      {
        misfit: "not-null/Todo/meta",
        action: "set-value" as const,
        value: { aa: [{ z: 1, y: 2 }], b: 1 },
      },
    ];
    expect(shapeRowRulesKey(reordered)).toBe(shapeRowRulesKey(supplied));
    expect(shapeRowRulesKey(undefined)).toBe("");
  });

  it.each([
    ["an empty list", []],
    ["a non-array", { misfit: "unique/Todo/code", action: "keep-one" }],
    ["an unknown action", [{ misfit: "unique/Todo/code", action: "drop" }]],
    ["an extra key", [{ misfit: "unique/Todo/code", action: "keep-one", to: "x" }]],
    ["a missing value", [{ misfit: "not-null/Todo/p", action: "set-value" }]],
    ["a non-string map target", [{ misfit: "enum/Todo/s/a", action: "map-value", to: 1 }]],
    ["a null set value", [{ misfit: "not-null/Todo/p", action: "set-value", value: null }]],
    [
      "a non-JSON set value",
      [{ misfit: "not-null/Todo/p", action: "set-value", value: Number.NaN }],
    ],
    ["a rule naming no misfit id", [{ misfit: "Todo.status", action: "delete-rows" }]],
    [
      "unsorted rules",
      [
        { misfit: "unique/Todo/b", action: "keep-one" },
        { misfit: "unique/Todo/a", action: "keep-one" },
      ],
    ],
    [
      "two rules for one misfit",
      [
        { misfit: "unique/Todo/a", action: "keep-one" },
        { misfit: "unique/Todo/a", action: "keep-one" },
      ],
    ],
    // eslint-disable-next-line no-sparse-arrays
    ["a sparse list", [, { misfit: "unique/Todo/a", action: "keep-one" }]],
  ])("refuses %s as malformed", (_, value) => {
    expect(() => ownShapeRowRules(value)).toThrowError(
      expect.objectContaining({
        code: "KST_SHAPE_ROW_RULE_INVALID",
        fault: "user",
        candidateDisposition: "permanent",
        repair: expect.objectContaining({
          params: expect.objectContaining({ reason: "malformed" }),
        }),
      }),
    );
  });

  it("refuses an action of another misfit kind as an invalid option", () => {
    expect(() =>
      ownShapeRowRules([{ misfit: "unique/Todo/code", action: "delete-rows" }]),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_SHAPE_ROW_RULE_INVALID",
        candidateDisposition: "transient",
        repair: {
          id: "resolve-shape-row-rule",
          params: { reason: "invalid-option", misfit: "unique/Todo/code" },
        },
      }),
    );
  });

  it("validates ActivationInput.rowRules when present", () => {
    const input = { tenantId: "t" } as ActivationInput;
    expect(requireRowRules(input)).toBeUndefined();
    expect(() => requireRowRules({ ...input, rowRules: [] })).toThrowError(
      expect.objectContaining({ code: "KST_SHAPE_ROW_RULE_INVALID" }),
    );
  });
});

describe("binding rules to a transition", () => {
  const { transition, misfits } = misfitsOf(
    [
      todo({
        title: S,
        status: status("open", "done", "archived"),
        code: { ...S, optional: true },
      }),
    ],
    [
      todo({
        title: S,
        status: status("open", "done"),
        code: { ...S, optional: true, unique: true },
        priority: { type: { kind: "number" } },
        due: { type: { kind: "date" } },
      }),
    ],
  );
  const target = [
    todo({
      title: S,
      status: status("open", "done"),
      code: { ...S, optional: true, unique: true },
      priority: { type: { kind: "number" } },
      due: { type: { kind: "date" } },
    }),
  ];

  it("accepts offered options and validates a typed set value against the field kind", () => {
    const rules = ownShapeRowRules([
      { misfit: "enum/Todo/status/archived", action: "map-value", to: "done" },
      { misfit: "not-null/Todo/due", action: "set-value", value: 1_700_000_000_000 },
      { misfit: "not-null/Todo/priority", action: "set-value", value: 3 },
      { misfit: "unique/Todo/code", action: "keep-one" },
    ]);
    expect(
      bindShapeRowRules(misfits, rules, { unknown: "refuse" }).map(({ misfit }) => misfit.id),
    ).toEqual(rules.map((rule) => rule.misfit));
    expect(shapeRowRuleSteps(transition, target, rules)).toEqual([
      {
        kind: "map-value",
        misfit: "enum/Todo/status/archived",
        entity: "Todo",
        field: "status",
        from: "archived",
        to: "done",
      },
      {
        kind: "set-value",
        misfit: "not-null/Todo/due",
        entity: "Todo",
        field: "due",
        value: 1_700_000_000_000,
        existing: false,
      },
      {
        kind: "set-value",
        misfit: "not-null/Todo/priority",
        entity: "Todo",
        field: "priority",
        value: 3,
        existing: false,
      },
      {
        kind: "keep-one",
        misfit: "unique/Todo/code",
        entity: "Todo",
        field: "code",
        existing: true,
      },
    ]);
  });

  it.each([
    [
      "a map to a value the target does not allow",
      { misfit: "enum/Todo/status/archived", action: "map-value", to: "archived" },
    ],
    [
      "a set value of the wrong kind",
      { misfit: "not-null/Todo/priority", action: "set-value", value: "three" },
    ],
    [
      "a date that is not epoch milliseconds",
      { misfit: "not-null/Todo/due", action: "set-value", value: "2026-01-01" },
    ],
  ])("refuses %s as an invalid option", (_, rule) => {
    expect(() =>
      bindShapeRowRules(misfits, ownShapeRowRules([rule]), { unknown: "refuse" }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_SHAPE_ROW_RULE_INVALID",
        repair: expect.objectContaining({
          params: { reason: "invalid-option", misfit: rule.misfit },
        }),
      }),
    );
  });

  it("refuses a rule for no listed misfit at admission and skips it at activation", () => {
    const rules = ownShapeRowRules([{ misfit: "enum/Todo/status/void", action: "delete-rows" }]);
    expect(() => bindShapeRowRules(misfits, rules, { unknown: "refuse" })).toThrowError(
      expect.objectContaining({
        code: "KST_SHAPE_ROW_RULE_INVALID",
        repair: expect.objectContaining({
          params: { reason: "unknown-misfit", misfit: "enum/Todo/status/void" },
        }),
      }),
    );
    expect(bindShapeRowRules(misfits, rules, { unknown: "skip" })).toEqual([]);
    expect(shapeRowRuleSteps(transition, target, rules)).toEqual([]);
  });

  it("names why an assessed choice is not offered: blocked delete, duplicating value or invalid option", () => {
    const blockedBy = [{ entity: "Comment", field: "todo", rows: 1 }];
    const assessed = [
      {
        id: "enum/Todo/status/archived",
        kind: "enum" as const,
        entity: "Todo",
        field: "status",
        value: "archived",
        options: [{ action: "map-value" as const, to: "open", rows: 3 }],
        rows: 3,
        blockedBy,
        duplicating: [{ action: "map-value" as const, to: "done" }],
      },
      {
        id: "not-null/Todo/priority",
        kind: "not-null" as const,
        entity: "Todo",
        field: "priority",
        options: [{ action: "delete-rows" as const, rows: 2 }],
        rows: 2,
        duplicating: [{ action: "set-value" as const, input: "number" as const }],
      },
    ];
    const refusal = (rule: Record<string, unknown>) => {
      try {
        bindAssessedShapeRowRules(assessed, ownShapeRowRules([rule]));
      } catch (error) {
        return error as { code: string; repair: { params: unknown } };
      }
      throw new Error("expected a refusal");
    };
    expect(refusal({ misfit: "enum/Todo/status/archived", action: "delete-rows" })).toMatchObject({
      code: "KST_SHAPE_ROW_RULE_INVALID",
      repair: {
        params: { reason: "delete-blocked", misfit: "enum/Todo/status/archived", blockedBy },
      },
    });
    expect(
      refusal({ misfit: "enum/Todo/status/archived", action: "map-value", to: "done" }).repair
        .params,
    ).toEqual({ reason: "creates-duplicates", misfit: "enum/Todo/status/archived" });
    expect(
      refusal({ misfit: "not-null/Todo/priority", action: "set-value", value: 4 }).repair.params,
    ).toEqual({ reason: "creates-duplicates", misfit: "not-null/Todo/priority" });
    expect(
      refusal({ misfit: "not-null/Todo/priority", action: "set-value", value: "four" }).repair
        .params,
    ).toEqual({ reason: "invalid-option", misfit: "not-null/Todo/priority" });
    expect(refusal({ misfit: "not-null/Todo/due", action: "delete-rows" }).repair.params).toEqual({
      reason: "unknown-misfit",
      misfit: "not-null/Todo/due",
    });
    expect(
      bindAssessedShapeRowRules(
        assessed,
        ownShapeRowRules([
          { misfit: "enum/Todo/status/archived", action: "map-value", to: "open" },
          { misfit: "not-null/Todo/priority", action: "delete-rows" },
        ]),
      ).map(({ rule }) => rule.action),
    ).toEqual(["map-value", "delete-rows"]);
  });

  it("lowers deletes to the rows each misfit selects", () => {
    const rules = ownShapeRowRules([
      { misfit: "enum/Todo/status/archived", action: "delete-rows" },
      { misfit: "not-null/Todo/priority", action: "delete-rows" },
    ]);
    expect(shapeRowRuleSteps(transition, target, rules)).toEqual([
      {
        kind: "delete-rows",
        misfit: "enum/Todo/status/archived",
        entity: "Todo",
        field: "status",
        where: "equals",
        value: "archived",
      },
      {
        kind: "delete-rows",
        misfit: "not-null/Todo/priority",
        entity: "Todo",
        field: "priority",
        where: "all",
      },
    ]);
  });
});

describe("a multiple enum's removed values", () => {
  const shares = (values: readonly string[], extra: Partial<FieldSpec> = {}): FieldSpec => ({
    type: { kind: "enum-set", values },
    ...extra,
  });
  const before = [todo({ title: S, shares: shares(["ana", "ben", "dev"], { optional: true }) })];
  const target = [todo({ title: S, shares: shares(["ana", "dev"], { optional: true }) })];
  const { transition, misfits } = misfitsOf(before, target);

  it("lists an enum misfit whose options map, drop the value, or delete the rows", () => {
    expect(transition.rowChecks).toEqual([
      { entity: "Todo", field: "shares", check: "enum", existing: true, removed: ["ben"] },
    ]);
    expect(misfits).toEqual([
      {
        id: "enum/Todo/shares/ben",
        kind: "enum",
        entity: "Todo",
        field: "shares",
        value: "ben",
        options: [
          { action: "map-value", to: "ana" },
          { action: "map-value", to: "dev" },
          { action: "remove-value" },
          { action: "delete-rows" },
        ],
      },
    ]);
    // A single enum's misfit has no remove-value.
    expect(
      misfitsOf(
        [todo({ title: S, status: status("open", "done") })],
        [todo({ title: S, status: status("open") })],
      ).misfits[0]!.options.map((option) => option.action),
    ).toEqual(["map-value", "delete-rows"]);
  });

  it("lowers each option to a step over the set, with the target values in order", () => {
    const step = (rule: Record<string, unknown>) =>
      shapeRowRuleSteps(transition, target, ownShapeRowRules([rule]));
    const base = { misfit: "enum/Todo/shares/ben", entity: "Todo", field: "shares" };
    expect(step({ misfit: base.misfit, action: "map-value", to: "dev" })).toEqual([
      { kind: "map-value", ...base, from: "ben", to: "dev", values: ["ana", "dev"] },
    ]);
    expect(step({ misfit: base.misfit, action: "remove-value" })).toEqual([
      { kind: "remove-value", ...base, value: "ben", values: ["ana", "dev"] },
    ]);
    expect(step({ misfit: base.misfit, action: "delete-rows" })).toEqual([
      { kind: "delete-rows", ...base, where: "includes", value: "ben" },
    ]);
    expect(
      shapeRowRulesKey(ownShapeRowRules([{ misfit: base.misfit, action: "remove-value" }])),
    ).toBe('[{"misfit":"enum/Todo/shares/ben","action":"remove-value"}]');
  });

  it("refuses remove-value of a single enum's value, and one the assessment left out as emptying a required set", () => {
    const single = misfitsOf(
      [todo({ title: S, status: status("open", "done") })],
      [todo({ title: S, status: status("open") })],
    ).misfits;
    expect(() =>
      bindShapeRowRules(
        single,
        ownShapeRowRules([{ misfit: "enum/Todo/status/done", action: "remove-value" }]),
        { unknown: "refuse" },
      ),
    ).toThrowError(
      expect.objectContaining({
        repair: expect.objectContaining({
          params: { reason: "invalid-option", misfit: "enum/Todo/status/done" },
        }),
      }),
    );
    const assessed = [
      {
        ...misfits[0]!,
        options: [{ action: "delete-rows" as const, rows: 2 }],
        rows: 2,
        emptying: 1,
      },
    ];
    expect(() =>
      bindAssessedShapeRowRules(
        assessed,
        ownShapeRowRules([{ misfit: "enum/Todo/shares/ben", action: "remove-value" }]),
      ),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_SHAPE_ROW_RULE_INVALID",
        repair: expect.objectContaining({
          params: { reason: "empties-required", misfit: "enum/Todo/shares/ben" },
        }),
      }),
    );
  });

  it("offers a set of listed values when a multiple enum becomes required, and binds only such a set", () => {
    const misfits = misfitsOf(
      [todo({ title: S, shares: shares(["ana", "ben"], { optional: true }) })],
      [todo({ title: S, shares: shares(["ana", "ben"]) })],
    ).misfits;
    expect(misfits).toEqual([
      {
        id: "not-null/Todo/shares",
        kind: "not-null",
        entity: "Todo",
        field: "shares",
        options: [
          { action: "set-value", input: "values", values: ["ana", "ben"] },
          { action: "delete-rows" },
        ],
      },
    ]);
    const bind = (value: JsonValue) =>
      bindShapeRowRules(
        misfits,
        ownShapeRowRules([{ misfit: "not-null/Todo/shares", action: "set-value", value }]),
        { unknown: "refuse" },
      );
    // A repeated value counts once, as a write's does.
    for (const value of [
      ["ben", "ana"],
      ["ana", "ana"],
    ])
      expect(bind(value)).toHaveLength(1);
    for (const value of [[], ["cy"], "ana", { ana: true }])
      expect(() => bind(value), JSON.stringify(value)).toThrowError(
        expect.objectContaining({
          repair: expect.objectContaining({
            params: { reason: "invalid-option", misfit: "not-null/Todo/shares" },
          }),
        }),
      );
  });
});
