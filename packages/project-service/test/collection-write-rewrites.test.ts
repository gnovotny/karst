import { describe, expect, test } from "vitest";
import type { ApplicationOperationV1 } from "@karst/authoring-surface/application-projection-contract";
import {
  applicationWriteRewrittenNoticesV1,
  ownApplicationWriteRewriteRowsV1,
} from "@karst/authoring-surface/application-write-rewrite";
import {
  enumValueRemovedRewriteV1,
  rewriteApplicationCollectionWritesV1,
} from "../src/collection-write-rewrites.js";
import {
  enumFieldValuesChangedV1,
  enumFieldWidenedV1,
  enumUnnamedRemovalRefusalV1,
  enumValueNamedByInstanceV1,
  enumValuesChangeOfV1,
  enumValuesMergedFitV1,
  enumValuesMergedNoticeV1,
} from "../src/enum-widening.js";

const ops = (...entries: readonly object[]) => entries as unknown as ApplicationOperationV1[];
/** A basis of the collections named. */
const names =
  (...given: string[]) =>
  () =>
    new Set(given);
const crud = (collection: string, fields: readonly object[], extra: object = {}) => ({
  kind: "assembly.create",
  blueprint: "CRUD",
  params: { collection, fields, ...extra },
});

describe("a relationship's join-only members", () => {
  // Luna run 20261127T150010480Z-bab75f, ask-first.volunteer-rota.1, line 456.
  const shifts = crud(
    "shifts",
    [
      { name: "date", type: "date", required: true },
      { name: "volunteer", type: "relationship", collection: "volunteers", hasMany: false },
    ],
    { titleField: "date" },
  );

  test("hasMany: false and on: \"id\" are left out of a blueprint's fields, a create's and a field add's, with a row", () => {
    const create = {
      kind: "collection.create",
      name: "recipeIngredient",
      fields: [
        { name: "quantity", type: "text", required: true },
        { name: "recipe", type: "relationship", collection: "recipe", on: "id", required: true },
      ],
    };
    const add = {
      kind: "collection.field.add",
      collection: "shift",
      fields: [
        {
          name: "volunteer",
          type: "relationship",
          collection: "volunteer",
          hasMany: false,
          on: "id",
        },
      ],
    };
    const { operations, rows } = rewriteApplicationCollectionWritesV1(ops(shifts, create, add));
    expect(
      (operations[0] as unknown as { params: { fields: unknown[] } }).params.fields[1],
    ).toEqual({
      name: "volunteer",
      type: "relationship",
      collection: "volunteers",
    });
    expect((operations[1] as unknown as { fields: unknown[] }).fields[1]).toEqual({
      name: "recipe",
      type: "relationship",
      collection: "recipe",
      required: true,
    });
    expect((operations[2] as unknown as { fields: unknown[] }).fields[0]).toEqual({
      name: "volunteer",
      type: "relationship",
      collection: "volunteer",
    });
    const heading = (text: string) => `Karst changed one value of this write: ${text}.`;
    const hint = 'For a list of the records that link here, declare a "join" field instead.';
    expect(rows).toEqual([
      {
        reason: "relationship-option",
        message: [
          heading("`hasMany: false` left out of a relationship field: only a join takes `hasMany`"),
          'Sent: {"name":"volunteer","type":"relationship","collection":"volunteers","hasMany":false}',
          'Applied: {"name":"volunteer","type":"relationship","collection":"volunteers"} (hasMany left out)',
        ].join("\n"),
      },
      {
        reason: "relationship-option",
        message: [
          heading('`on: "id"` left out of a relationship field: a relationship always links by id'),
          'Sent: {"name":"recipe","type":"relationship","collection":"recipe","on":"id","required":true}',
          'Applied: {"name":"recipe","type":"relationship","collection":"recipe","required":true} (on left out)',
        ].join("\n"),
      },
      {
        reason: "relationship-option",
        message: [
          heading(
            '`hasMany: false` and `on: "id"` left out of a relationship field: only a join takes `hasMany`, and a relationship always links by id',
          ),
          'Sent: {"name":"volunteer","type":"relationship","collection":"volunteer","hasMany":false,"on":"id"}',
          'Applied: {"name":"volunteer","type":"relationship","collection":"volunteer"} (hasMany, on left out)',
          hint,
        ].join("\n"),
      },
    ]);
    // Stored as the invocation keeps them, and noticed as KST_APPLICATION_WRITE_REWRITTEN.
    expect(ownApplicationWriteRewriteRowsV1(JSON.parse(JSON.stringify(rows)))).toEqual(rows);
    expect(applicationWriteRewrittenNoticesV1(rows, "settled")[0]).toMatchObject({
      code: "KST_APPLICATION_WRITE_REWRITTEN",
      repair: { id: "check-rewritten-write", params: { reason: "relationship-option" } },
    });
  });

  test("hasMany: true, any other on, a join and a write without them are left as sent", () => {
    // Run bab75f, default.recipe-box.1, line 317: two readings, so the refusal stays.
    const many = crud("ingredient", [
      { name: "recipe", type: "relationship", collection: "recipe", on: "many", hasMany: true },
    ]);
    // Run bab75f, templates-first.recipe-box.1, line 416: `on` may name a join's back-link the
    // next write declares.
    const named = {
      kind: "collection.create",
      name: "recipeIngredient",
      fields: [
        {
          name: "recipe",
          type: "relationship",
          collection: "recipe",
          on: "ingredients",
          required: true,
        },
      ],
    };
    const join = {
      kind: "collection.create",
      name: "users",
      fields: [{ name: "tasks", type: "join", collection: "tasks", on: "owner", hasMany: false }],
    };
    const plain = crud("volunteers", [{ name: "name", type: "text" }]);
    const sent = ops(many, named, join, plain);
    const { operations, rows } = rewriteApplicationCollectionWritesV1(sent, names("recipe"));
    expect(rows).toEqual([]);
    for (const [index, entry] of operations.entries()) expect(entry).toBe(sent[index]);
  });
});

describe("a new collection's snake_case name", () => {
  test("collection.create is named in camelCase, with a row", () => {
    // Run bab75f, templates-first.editorial.1, line 3239.
    const sent = ops(
      { kind: "collection.create", name: "stories", fields: [{ name: "title", type: "text" }] },
      {
        kind: "collection.create",
        name: "newsletter_subscribers",
        fields: [{ name: "email", type: "text", required: true, unique: true }],
      },
    );
    const { operations, rows } = rewriteApplicationCollectionWritesV1(sent, names("tasks"));
    expect(operations[0]).toBe(sent[0]);
    expect((operations[1] as unknown as { name: string }).name).toBe("newsletterSubscribers");
    expect(rows).toEqual([
      {
        reason: "collection-name",
        message: [
          "Karst changed one value of this write: a snake_case collection name read as its camelCase form.",
          'Sent: "newsletter_subscribers"',
          'Applied: "newsletterSubscribers"',
          'Use "newsletterSubscribers" wherever later calls or source code name this collection.',
        ].join("\n"),
      },
    ]);
  });

  test("a CRUD collection and every reference to it in the write are renamed", () => {
    // Run 20261127T202104610Z-6cf4c5, ask-first.recipe-box.1, line 311, with a field add naming it.
    const sent = ops(
      crud("recipes", [{ name: "title", type: "text", required: true }], { titleField: "title" }),
      crud(
        "recipe_ingredients",
        [
          { name: "recipe", type: "relationship", collection: "recipes", required: true },
          { name: "quantity", type: "text", required: true },
        ],
        { titleField: "quantity", title: "Recipe ingredients" },
      ),
      crud("notes", [{ name: "line", type: "relationship", collection: "recipe_ingredients" }]),
      {
        kind: "collection.field.add",
        collection: "recipe_ingredients",
        fields: [{ name: "unit", type: "text" }],
      },
    );
    const { operations, rows } = rewriteApplicationCollectionWritesV1(sent, names());
    const params = (index: number) =>
      (operations[index] as unknown as { params: Record<string, unknown> }).params;
    expect(params(1).collection).toBe("recipeIngredients");
    expect(params(1).title).toBe("Recipe ingredients");
    expect((params(2).fields as { collection: string }[])[0]!.collection).toBe("recipeIngredients");
    expect((operations[3] as unknown as { collection: string }).collection).toBe(
      "recipeIngredients",
    );
    expect(operations[0]).toBe(sent[0]);
    expect(rows.map((row) => row.message.split("\n").at(-1))).toEqual([
      'operations[2].params.fields[0].collection and operations[3].collection now name "recipeIngredients" too. Use "recipeIngredients" wherever later calls or source code name this collection.',
    ]);
  });

  test("a taken name, a place that may not name the collection, or a program target keeps the refusal", () => {
    const create = {
      kind: "collection.create",
      name: "recipe_items",
      fields: [{ name: "a", type: "text" }],
    };
    const unchanged = (operations: readonly object[], collections?: () => ReadonlySet<string>) => {
      const sent = ops(...operations);
      const rewritten = rewriteApplicationCollectionWritesV1(sent, collections);
      expect(rewritten.rows).toEqual([]);
      for (const [index, entry] of rewritten.operations.entries()) expect(entry).toBe(sent[index]);
    };
    // The camelCase name is a basis collection, or the snake one is.
    unchanged([create], names("recipeItems"));
    unchanged([create], names("recipe_items"));
    // The write holds the camelCase name, or the snake one where it may be other text.
    unchanged([create, crud("recipeItems", [{ name: "a", type: "text" }])], names());
    unchanged(
      [
        create,
        {
          kind: "instance.create",
          template: { library: "RecordList" },
          fills: { collection: { kind: "literal", value: "recipe_items" } },
          placement: { kind: "module", path: "src/x.tsx" },
        },
      ],
      names(),
    );
    // Two snake names that read as one camelCase name.
    unchanged(
      [create, { kind: "collection.create", name: "recipe_item_s", fields: [] }].map((row, at) =>
        at === 0 ? { ...row, name: "a_1_b" } : { ...row, name: "a1_b" },
      ),
      names(),
    );
    // No basis names: a program target.
    unchanged([create]);
  });
});

describe("an enum value left out unnamed", () => {
  test("its row names the remove form as Applied and what the save does with a held value", () => {
    const sent = { name: "role", type: "enum", values: ["driver", "packer"] };
    expect(enumValueRemovedRewriteV1(sent, ["front desk"], "role", "volunteers")).toEqual({
      reason: "enum-value-removed",
      message: [
        "Karst changed one value of this write: a declared enum value that `values`, `rename` and `remove` leave out is removed.",
        'Sent: {"name":"role","type":"enum","values":["driver","packer"]}',
        'Applied: {"name":"role","type":"enum","values":["driver","packer"],"remove":["front desk"]}',
        'The save removes "front desk" from enum field "role" of volunteers if no stored record holds it; otherwise it refuses and prints the rename and remove forms.',
      ].join("\n"),
    });
  });

  // A node over the collection that holds the value would match nothing once it is removed.
  test("a template instance node over the collection holding the value, or unreadable instances, keep the refusal", () => {
    const literal = (value: unknown) => ({ kind: "literal", value });
    const ROLES = ["driver", "front desk", "x"];
    const named = (fills: unknown, collection = "volunteers") =>
      enumValueNamedByInstanceV1([{ id: "i1", fills }], collection, ["front desk", "x"], ROLES);
    expect(
      named({
        collection: literal("volunteers"),
        filterPresets: literal([{ label: "Desk", conditions: [{ role: { in: ["front desk"] } }] }]),
      }),
    ).toBe(
      'Template instance i1 has a filter preset on "front desk", so leaving "front desk" out of values does not remove it. To remove it, first take it out of that instance\'s filterPresets, then send the remove form.',
    );
    expect(
      named(
        {
          collection: literal("volunteers"),
          // Read after the column over shifts, since it filters volunteers' own field.
          filterPresets: literal([{ label: "X", conditions: [{ role: { in: ["x"] } }] }]),
          aggregateColumns: literal([
            { key: "deskShifts", relatedCollection: "shifts", where: { role: { equals: "x" } } },
          ]),
        },
        "shifts",
      ),
    ).toBe(
      'Aggregate column "deskShifts" of template instance i1 filters on "x", so leaving "x" out of values does not remove it. Change that column\'s where first, then send the remove form.',
    );
    // A count card's where, in a child template's fills; a condition's value.
    for (const [fills, slot] of [
      [
        {
          card: {
            kind: "child-template",
            fills: {
              collection: literal("volunteers"),
              where: literal({ role: { equals: "front desk" } }),
            },
          },
        },
        "where",
      ],
      [{ collection: "volunteers", when: { field: "role", value: "front desk" } }, "when"],
    ] as const)
      expect(named(fills)).toBe(
        `Template instance i1 names "front desk" in its ${slot}, so leaving "front desk" out of values does not remove it. Change that instance first, then send the remove form.`,
      );
    // Count cards labelled with the values they count are filters, never a complete value list.
    expect(
      named({
        collection: literal("volunteers"),
        counts: literal(ROLES.map((role) => ({ label: role, where: { role: { equals: role } } }))),
      }),
    ).toBe(
      'Template instance i1 names "front desk" in its counts, so leaving "front desk" out of values does not remove it. Change that instance first, then send the remove form.',
    );
    // A node over another collection filtering through a relationship path to this one.
    expect(
      named(
        { collection: literal("shifts"), where: literal({ volunteer: { role: "front desk" } }) },
        "volunteers",
      ),
    ).toBe(
      'Template instance i1 names "front desk" in its where, which may filter this collection through a relationship; if it does, change it first, then send the remove form.',
    );
    // A relatedCollection node two levels down, over this collection, is read as its own node.
    expect(
      named({
        collection: literal("shifts"),
        aggregateColumns: literal([
          {
            key: "crew",
            relatedCollection: "assignments",
            columns: [
              { relatedCollection: "volunteers", where: { role: { equals: "front desk" } } },
            ],
          },
        ]),
      }),
    ).toBe(
      'Template instance i1 names "front desk" in its where, so leaving "front desk" out of values does not remove it. Change that instance first, then send the remove form.',
    );
    // An aggregate column whose header equals the value: only its where filters.
    expect(
      named(
        {
          collection: literal("volunteers"),
          aggregateColumns: literal([
            { key: "xCount", header: "x", relatedCollection: "shifts", aggregate: "count" },
          ]),
        },
        "shifts",
      ),
    ).toBe(
      'Template instance i1 names "x" in its header, so leaving "x" out of values does not remove it. Change that instance first, then send the remove form.',
    );
    // Naming no value: one reading.
    expect(named({ collection: literal("volunteers"), title: literal("Desk") })).toBeUndefined();
    // The field's own value lists and a filter on every value.
    expect(
      named({
        collection: literal("volunteers"),
        fields: literal([{ name: "role", type: "enum", values: ROLES }]),
        columns: literal([{ value: "driver" }, { value: "front desk" }, { value: "x" }]),
        filterPresets: literal([{ label: "All", conditions: [{ role: { in: ROLES } }] }]),
      }),
    ).toBeUndefined();
    // An in list of every value and one more selects every record too.
    expect(
      named({
        collection: literal("volunteers"),
        filterPresets: literal([
          { label: "All", conditions: [{ role: { in: [...ROLES, "retired"] } }] },
        ]),
      }),
    ).toBeUndefined();
    expect(enumValueNamedByInstanceV1(undefined, "volunteers", ["front desk"], ROLES)).toBe(
      'The template instances could not be read to check that none names "front desk", so leaving it out of values does not remove it.',
    );
  });
});

// A rename pairs a left-out value with a new one only when the write leaves out exactly one value
// and sends exactly one new one; otherwise each left-out value takes a placeholder.
describe("the rename form of a refused enum value list", () => {
  const declared = [
    {
      name: "role",
      descriptor: { type: "enum", values: ["driver", "packer", "desk"], default: "driver" },
    },
  ] as unknown as Parameters<typeof enumValuesChangeOfV1>[1];
  const planned = (values: readonly string[]) => {
    const change = enumValuesChangeOfV1("volunteers", declared, [
      { name: "role", type: "enum", values },
    ]);
    if (change.kind !== "refused") throw new Error(JSON.stringify(change));
    return /To rename, send (.*?); records/u.exec(change.message)![1];
  };
  const saved = (values: readonly string[], held: readonly string[]) =>
    /To rename, send (.*?); records/u.exec(
      enumUnnamedRemovalRefusalV1(
        held.map((value) => ({
          kind: "enum",
          entity: "volunteers",
          field: "role",
          value,
          rows: 1,
        })) as unknown as Parameters<typeof enumUnnamedRemovalRefusalV1>[0],
        [
          {
            kind: "collection.field.add",
            collection: "volunteers",
            fields: [{ name: "role", type: "enum", values }],
          },
        ] as never,
        () => ["driver", "packer", "desk"],
      )!.message,
    )![1];

  test("one value left out and one new value pair", () => {
    const one =
      '{"name":"role","type":"enum","values":["driver","packer","front desk"],"rename":{"desk":"front desk"}}';
    expect(planned(["driver", "packer", "front desk"])).toBe(one);
    expect(saved(["driver", "packer", "front desk"], ["desk"])).toBe(one);
  });

  test("two left out and two new take placeholders, not positions", () => {
    // New values were sent: the placeholders stand in rename only, for the values they become.
    expect(planned(["driver", "loader", "front desk"])).toBe(
      '{"name":"role","type":"enum","values":["driver","loader","front desk"],"rename":{"packer":"<new name for packer>","desk":"<new name for desk>"}}, replacing each "<new name for packer>", "<new name for desk>" with the value in values it becomes',
    );
    expect(saved(["driver", "loader", "front desk"], ["desk"])).toBe(
      '{"name":"role","type":"enum","values":["driver","loader","front desk"],"rename":{"desk":"<new name for desk>"}}, replacing each "<new name for desk>" with the value in values it becomes',
    );
  });

  test("with no new value sent, the placeholders are listed in values too", () => {
    expect(planned(["driver"])).toBe(
      '{"name":"role","type":"enum","values":["driver","<new name for packer>","<new name for desk>"],"rename":{"packer":"<new name for packer>","desk":"<new name for desk>"}}, replacing each "<new name for packer>", "<new name for desk>" with the new name',
    );
  });
});

// BACKLOG #6478 (HUMAN 2026-11-28): a rename that gives two values one name merges their records;
// it saves as sent and its result names the merge.
describe("enum values a rename merges", () => {
  const declared = [
    { name: "state", descriptor: { type: "enum", values: ["a", "b", "c", "d"], default: "a" } },
  ] as unknown as Parameters<typeof enumValuesChangeOfV1>[1];
  const change = (values: readonly string[], rename: Readonly<Record<string, string>>) => {
    const read = enumValuesChangeOfV1("tasks", declared, [
      { name: "state", type: "enum", values, rename },
    ]);
    if (read.kind !== "changed") throw new Error(JSON.stringify(read));
    return read;
  };

  test("two values onto a new one, and one onto a kept one, merge; a one-to-one rename does not", () => {
    expect(change(["a", "x"], { b: "x", c: "x", d: "x" }).merges).toEqual([
      { from: ["b", "c", "d"], to: "x", kept: false },
    ]);
    expect(change(["a", "c", "d"], { b: "a" }).merges).toEqual([
      { from: ["b"], to: "a", kept: true },
    ]);
    // The renamed default follows its rename.
    expect(change(["x", "c", "d"], { a: "x", b: "x" })).toMatchObject({
      default: "x",
      merges: [{ from: ["a", "b"], to: "x", kept: false }],
    });
    expect(change(["a", "x", "y", "d"], { b: "x", c: "y" }).merges).toEqual([]);
  });

  test("a field add's merges are one notice; its stored form is closed", () => {
    const merged = {
      collection: "tasks",
      field: "state",
      values: ["a", "x"],
      merges: [
        { from: ["b", "c", "d"], to: "x", kept: false },
        { from: ["e"], to: "a", kept: true },
      ],
    };
    expect(enumValuesMergedFitV1(merged)).toBe(true);
    expect(enumValuesMergedFitV1({ ...merged, merges: [] })).toBe(false);
    expect(enumValuesMergedNoticeV1(merged).repair).toEqual({
      id: "check-merged-enum-values",
      params: {
        collection: "tasks",
        field: "state",
        merges: [
          { from: ["b", "c", "d"], to: "x" },
          { from: ["e"], to: "a" },
        ],
        write: {
          kind: "collection.field.add",
          collection: "tasks",
          fields: [{ name: "state", type: "enum", values: ["a", "x", "b", "c", "d", "e"] }],
        },
      },
    });
  });

  const refusal = (values: readonly string[], rename: Readonly<Record<string, string>>) => {
    const read = enumValuesChangeOfV1("tasks", declared, [
      { name: "state", type: "enum", values, rename },
    ]);
    if (read.kind !== "refused") throw new Error(JSON.stringify(read));
    return read.message;
  };

  // Before, `b -> a` with `a -> x` was refused for leaving "a" out of values, then for listing it.
  test("a rename whose new name is renamed too refuses with the field adds that apply it in turn, and the merge", () => {
    const form = (values: readonly string[], rename: Readonly<Record<string, string>>) =>
      JSON.stringify({ name: "state", type: "enum", values, rename });
    const steps = [form(["x", "b", "c", "d"], { a: "x" }), form(["x", "a", "c", "d"], { b: "a" })];
    for (const values of [
      ["x", "c", "d"],
      ["x", "a", "c", "d"],
    ])
      expect(refusal(values, { b: "a", a: "x" })).toBe(
        `rename gives "b" the name "a" and renames "a" too, but one field add renames each value once. To rename them in turn, send each of these as the only field of its own collection.field.add, one application_write after another: ${steps.join(" then ")}. If "b" should become "x" too, send ${form(["x", "c", "d"], { a: "x", b: "x" })} instead; it merges the records of "a" and "b".`,
      );
    expect(refusal(["a", "b", "c", "d"], { a: "a" })).toBe(
      'rename maps "a" to itself; to keep "a", leave it out of rename and list it in values',
    );
  });

  // A remove of a chained value is refused first: the chain's last step would carry that remove
  // and refuse it, and the refusals would send each other back and forth again.
  test("a chain beside a remove of one of its values refuses the remove first; another remove rides in the last step, which plans", () => {
    const sent = (remove: readonly string[]) => {
      const read = enumValuesChangeOfV1("tasks", declared, [
        {
          name: "state",
          type: "enum",
          values: ["x", "a", "d"],
          rename: { b: "a", a: "x" },
          remove,
        },
      ]);
      if (read.kind !== "refused") throw new Error(JSON.stringify(read));
      return read.message;
    };
    for (const value of ["a", "b"])
      expect(sent([value])).toBe(
        `"${value}" is in both rename and remove; keep it in rename to rename it, or in remove to remove it`,
      );
    const message = sent(["c"]);
    const last = JSON.parse(/ then (\{.*?\})\. If /u.exec(message)![1]!) as Record<string, unknown>;
    expect(last).toEqual({
      name: "state",
      type: "enum",
      values: ["x", "a", "d"],
      rename: { b: "a" },
      remove: ["c"],
    });
    // Read against the values the first step leaves, the last step is a change.
    const afterFirst = [
      { name: "state", descriptor: { type: "enum", values: ["x", "b", "c", "d"] } },
    ] as unknown as Parameters<typeof enumValuesChangeOfV1>[1];
    expect(enumValuesChangeOfV1("tasks", afterFirst, [last])).toMatchObject({
      kind: "changed",
      values: ["x", "a", "d"],
      removed: ["c"],
    });
  });
});

// A multiple enum (`multiple: true`, a set of its values) takes the field add a single enum does:
// append, rename and remove; giving it another `multiple` is a retype (design D1).
describe("a field add of a multiple enum", () => {
  const declared = [
    {
      name: "sharedBy",
      descriptor: {
        type: "enum",
        values: ["Ana", "Ben", "Dev"],
        multiple: true,
        required: false,
        default: ["Ana", "Ben"],
      },
    },
    { name: "status", descriptor: { type: "enum", values: ["open", "settled"], required: true } },
  ] as unknown as Parameters<typeof enumValuesChangeOfV1>[1];
  const change = (entry: Readonly<Record<string, unknown>>) =>
    enumValuesChangeOfV1("expenses", declared, [entry]);

  test("appends, renames (the default follows, each value once) and removes; multiple: true is kept", () => {
    expect(
      change({ name: "sharedBy", type: "enum", values: ["Ana", "Ben", "Dev", "Eve"] }),
    ).toMatchObject({ kind: "changed", values: ["Ana", "Ben", "Dev", "Eve"], removed: [] });
    expect(
      change({
        name: "sharedBy",
        type: "enum",
        values: ["Ana", "Bea", "Dev"],
        multiple: true,
        rename: { Ben: "Bea" },
      }),
    ).toMatchObject({ kind: "changed", renames: { Ben: "Bea" }, default: ["Ana", "Bea"] });
    // Two default values merged into one stay one.
    expect(
      change({
        name: "sharedBy",
        type: "enum",
        values: ["Al", "Dev"],
        rename: { Ana: "Al", Ben: "Al" },
      }),
    ).toMatchObject({ kind: "changed", default: ["Al"] });
    expect(
      change({ name: "sharedBy", type: "enum", values: ["Ana", "Ben"], remove: ["Dev"] }),
    ).toMatchObject({ kind: "changed", removed: ["Dev"], default: ["Ana", "Ben"] });
    expect(
      change({ name: "sharedBy", type: "enum", values: ["Ana", "Dev"], remove: ["Ben"] }),
    ).toEqual({
      kind: "refused",
      field: "sharedBy",
      message: '"Ben" is in the default of sharedBy, so it cannot be removed; rename it instead',
    });
  });

  test("a field add giving either kind the other multiple refuses, naming the new-field path", () => {
    expect(
      change({ name: "status", type: "enum", values: ["open", "settled"], multiple: true }),
    ).toEqual({
      kind: "refused",
      field: "status",
      message:
        'this field add makes expenses field status a multiple enum; it is declared a single enum, and a stored value keeps its form, so the sets go in a new field. In order: 1. Leave multiple out of the entry for status, and add the multiple enum as a new optional field with collection.field.add, such as {"name":"statusList","type":"enum","values":["open","settled"],"multiple":true}. 2. Once that save is live, fill statusList with one data_update per value of status, such as where {"status":"open"} and data {"statusList":["open"]}; each fills only empty values, so it runs without asking the person. 3. Move reads, writes and bindings to statusList, then remove status. Check: step 1\'s save returns "saved", and data_find shows a statusList value on every record that has a status.',
    });
    expect(
      change({
        name: "sharedBy",
        type: "enum",
        values: ["Ana", "Ben", "Dev", "Eve"],
        multiple: false,
      }),
    ).toEqual({
      kind: "refused",
      field: "sharedBy",
      message:
        'this field add makes expenses field sharedBy a single enum; it is declared a multiple enum, and a stored value keeps its form, so single values go in a new field. In order: 1. Leave multiple out of the entry for sharedBy, and add the single enum as a new optional field with collection.field.add, such as {"name":"sharedBySingle","type":"enum","values":["Ana","Ben","Dev"]}. 2. Once that save is live, fill sharedBySingle with one data_update per value of sharedBy, in order of preference (the person\'s if they gave one, else the order of values), since a record that holds several values keeps the first that fills it: start with where {"sharedBy":{"includes":"Ana"}} and data {"sharedBySingle":"Ana"}, then add "sharedBySingle":{"exists":false} to each later where, such as where {"sharedBy":{"includes":"Ben"},"sharedBySingle":{"exists":false}} and data {"sharedBySingle":"Ben"}; each fills only empty values, so it runs without asking the person. 3. Move reads, writes and bindings to sharedBySingle, then remove sharedBy. Check: step 1\'s save returns "saved", and data_find shows a sharedBySingle value on every record that has a sharedBy.',
    });
  });

  test("the saved declaration's change reads as a widening or a values change only within one kind", () => {
    const spec = (kind: "enum" | "enum-set", values: readonly string[]) =>
      ({ type: { kind, values }, optional: true }) as unknown as Parameters<
        typeof enumFieldWidenedV1
      >[0];
    expect(enumFieldWidenedV1(spec("enum-set", ["a"]), spec("enum-set", ["a", "b"]))).toBe(true);
    expect(enumFieldValuesChangedV1(spec("enum-set", ["a"]), spec("enum-set", ["b"]))).toBe(true);
    expect(enumFieldWidenedV1(spec("enum", ["a"]), spec("enum-set", ["a", "b"]))).toBe(false);
    expect(enumFieldValuesChangedV1(spec("enum-set", ["a"]), spec("enum", ["b"]))).toBe(false);
  });
});
