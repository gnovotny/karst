import type { EntityStatement, FieldSpec, JsonValue } from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import { sqliteTablesOf } from "../../src/collection-dialect-sqlite";
import { ENUM_SET_SQL } from "../../src/shape/enum-set-sql";
import type { ShapePlanEngine } from "../../src/shape/generation";
import { previewShapeLocks, previewViews } from "../../src/shape/preview-views";
import { projectShape } from "../../src/shape/projection";
import type { ShapeRowRule } from "../../src/shape/misfits";
import type { ShapeRename } from "../../src/shape/renames";
import {
  deriveShapeTransition,
  type RetainedEntity,
  type RetainedField,
} from "../../src/shape/transition";

const S: FieldSpec = { type: { kind: "string" } };
const optional = (kind: "string" | "number" | "boolean"): FieldSpec => ({
  type: { kind },
  optional: true,
});
const entity = (name: string, fields: Record<string, FieldSpec>): EntityStatement => ({
  stmt: "entity",
  name,
  fields,
});

interface Step {
  readonly prior: readonly EntityStatement[];
  readonly target: readonly EntityStatement[];
  readonly retained?: readonly RetainedField[];
  readonly retainedEntities?: readonly RetainedEntity[];
  readonly renames?: readonly ShapeRename[];
  readonly dropRetained?: readonly { entity: string; field: string }[];
  readonly rowRules?: readonly ShapeRowRule[];
}

/** The views of one step, derived as activation derives its transition. */
const views = (engine: ShapePlanEngine, step: Step) =>
  previewViews({
    ...(engine === "sqlite" ? { engine, sqliteTablesOf } : { engine }),
    transition: deriveShapeTransition({
      prior: step.prior,
      retained: step.retained ?? [],
      retainedEntities: step.retainedEntities ?? [],
      target: step.target,
      ...(step.renames === undefined ? {} : { renames: step.renames }),
      ...(step.dropRetained === undefined ? {} : { dropRetained: step.dropRetained }),
    }),
    target: projectShape(step.target),
    ...(step.rowRules === undefined ? {} : { rowRules: step.rowRules }),
  });
const sqlOf = (engine: ShapePlanEngine, step: Step) => views(engine, step).map((view) => view.sql);

const ENGINES = [
  ["sqlite", '"main"'],
  ["postgres", '"public"'],
] as const;

describe.each(ENGINES)("%s preview views", (engine, schema) => {
  const pg = engine === "postgres";

  it("shows a new collection as its columns with no rows", () => {
    const person = entity("Person", { name: S, age: optional("number") });
    expect(views(engine, { prior: [], target: [person] })).toEqual([
      {
        entity: "Person",
        table: "person",
        sql: pg
          ? 'CREATE TEMP VIEW "person" AS SELECT NULL::uuid AS "id", NULL::text AS "name", NULL::double precision AS "age" WHERE false'
          : 'CREATE TEMP VIEW "person" AS SELECT NULL AS "id", NULL AS "name", NULL AS "age" WHERE 0',
      },
    ]);
  });

  it("rebinds a redeclared collection to its retained table, by schema", () => {
    const gone = entity("Gone", { label: S });
    const back = entity("Gone", { label: S, note: optional("string") });
    expect(
      sqlOf(engine, {
        prior: [],
        retainedEntities: [{ entity: "Gone", declaration: gone }],
        target: [back],
      }),
    ).toEqual([
      `CREATE TEMP VIEW "gone" AS SELECT src."id", src."label", ${pg ? "NULL::text" : "NULL"} AS "note" FROM ${schema}."gone" AS src`,
    ]);
    // A rebind that adds no column reads the retained table itself.
    expect(
      sqlOf(engine, {
        prior: [],
        retainedEntities: [{ entity: "Gone", declaration: gone }],
        target: [gone],
      }),
    ).toEqual([]);
  });

  it("adds a field as NULL, or as its default in every row, over its own table by schema", () => {
    const before = entity("Task", { title: S });
    const after = entity("Task", {
      title: S,
      note: optional("string"),
      priority: { type: { kind: "enum", values: ["normal", "high"] }, default: "normal" },
    });
    expect(sqlOf(engine, { prior: [before], target: [after] })).toEqual([
      `CREATE TEMP VIEW "task" AS SELECT src."id", src."title", ${pg ? "NULL::text" : "NULL"} AS "note", ${pg ? "'normal'::text" : "'normal'"} AS "priority" FROM ${schema}."task" AS src`,
    ]);
  });

  it("fills the NULLs of a column made required with a default, as activation does", () => {
    const before = entity("Task", { title: S, done: optional("boolean") });
    const after = entity("Task", { title: S, done: { type: { kind: "boolean" }, default: false } });
    expect(sqlOf(engine, { prior: [before], target: [after] })).toEqual([
      `CREATE TEMP VIEW "task" AS SELECT src."id", src."title", COALESCE(src."done", ${pg ? "false" : "0"}) AS "done" FROM ${schema}."task" AS src`,
    ]);
  });

  it("reads a redeclared retained column's values, with no fill when it stays optional", () => {
    const retained: RetainedField = {
      entity: "Task",
      field: "legacy",
      declaration: { type: { kind: "string" } },
    };
    const after = entity("Task", {
      title: S,
      legacy: { type: { kind: "string" }, optional: true, default: "x" },
    });
    // The column exists and nothing is filled, so the saved table serves as it is.
    expect(
      sqlOf(engine, {
        prior: [entity("Task", { title: S })],
        retained: [retained],
        target: [after],
      }),
    ).toEqual([]);
    const required = entity("Task", {
      title: S,
      legacy: { type: { kind: "string" }, default: "x" },
    });
    expect(
      sqlOf(engine, {
        prior: [entity("Task", { title: S })],
        retained: [retained],
        target: [required],
      }),
    ).toEqual([
      `CREATE TEMP VIEW "task" AS SELECT src."id", src."title", COALESCE(src."legacy", ${pg ? "'x'::text" : "'x'"}) AS "legacy" FROM ${schema}."task" AS src`,
    ]);
  });

  it("shows a retained column an answered collision drops as a new column", () => {
    const step: Step = {
      prior: [entity("Task", { title: S })],
      retained: [{ entity: "Task", field: "score", declaration: { type: { kind: "string" } } }],
      target: [entity("Task", { title: S, score: { type: { kind: "number" }, default: 1 } })],
    };
    // Derived as activation derives it: the unanswered collision refuses.
    expect(() => views(engine, step)).toThrowError(
      expect.objectContaining({ code: "KST_RETAINED_FIELD_COLLISION" }),
    );
    expect(sqlOf(engine, { ...step, dropRetained: [{ entity: "Task", field: "score" }] })).toEqual([
      `CREATE TEMP VIEW "task" AS SELECT src."id", src."title", ${pg ? "'1'::double precision" : "1.0"} AS "score" FROM ${schema}."task" AS src`,
    ]);
  });

  it("shows a field rename as the saved column under the new name", () => {
    expect(
      sqlOf(engine, {
        prior: [entity("Task", { title: S, state: S })],
        target: [entity("Task", { title: S, status: S })],
        renames: [{ kind: "field", entity: "Task", from: "state", to: "status" }],
      }),
    ).toEqual([
      `CREATE TEMP VIEW "task" AS SELECT src."id", src."title", src."state" AS "status" FROM ${schema}."task" AS src`,
    ]);
  });

  it("shows an entity rename over the saved table, with a new field on the renamed entity", () => {
    const renames: ShapeRename[] = [{ kind: "entity", from: "Item", to: "Thing" }];
    expect(
      sqlOf(engine, {
        prior: [entity("Item", { label: S })],
        target: [entity("Thing", { label: S })],
        renames,
      }),
    ).toEqual([
      `CREATE TEMP VIEW "thing" AS SELECT src."id", src."label" FROM ${schema}."item" AS src`,
    ]);
    expect(
      sqlOf(engine, {
        prior: [entity("Item", { label: S })],
        target: [entity("Thing", { label: S, size: optional("number") })],
        renames,
      }),
    ).toEqual([
      `CREATE TEMP VIEW "thing" AS SELECT src."id", src."label", ${pg ? "NULL::double precision" : "NULL"} AS "size" FROM ${schema}."item" AS src`,
    ]);
  });

  it("names the base of a case-only entity rename by schema, since the view has its name", () => {
    expect(
      sqlOf(engine, {
        prior: [entity("Task", { title: S })],
        target: [entity("TASK", { title: S })],
        renames: [{ kind: "entity", from: "Task", to: "TASK" }],
      }),
    ).toEqual([
      `CREATE TEMP VIEW "task" AS SELECT src."id", src."title" FROM ${schema}."task" AS src`,
    ]);
  });

  it("renames a retained field to its values", () => {
    expect(
      sqlOf(engine, {
        prior: [entity("Task", { title: S })],
        retained: [{ entity: "Task", field: "old", declaration: S }],
        target: [entity("Task", { title: S, fresh: { type: { kind: "string" }, optional: true } })],
        renames: [{ kind: "field", entity: "Task", from: "old", to: "fresh" }],
      }),
    ).toEqual([
      `CREATE TEMP VIEW "task" AS SELECT src."id", src."title", src."old" AS "fresh" FROM ${schema}."task" AS src`,
    ]);
  });

  it("renames a field onto a retained column the answered collision drops: the renamed values", () => {
    const step: Step = {
      prior: [entity("Task", { title: S, body: S })],
      retained: [{ entity: "Task", field: "note", declaration: S }],
      target: [entity("Task", { title: S, note: S })],
      renames: [{ kind: "field", entity: "Task", from: "body", to: "note" }],
    };
    expect(() => views(engine, step)).toThrowError(
      expect.objectContaining({ code: "KST_RETAINED_FIELD_COLLISION" }),
    );
    expect(sqlOf(engine, { ...step, dropRetained: [{ entity: "Task", field: "note" }] })).toEqual([
      `CREATE TEMP VIEW "task" AS SELECT src."id", src."title", src."body" AS "note" FROM ${schema}."task" AS src`,
    ]);
  });

  it("adds a relationship field as a reference column", () => {
    const home = entity("Home", { name: S });
    const id = "00000000-0000-8000-8000-00000000ABCD";
    expect(
      sqlOf(engine, {
        prior: [home, entity("Task", { title: S })],
        target: [
          home,
          entity("Task", {
            title: S,
            homeId: { type: { kind: "reference", entity: "Home" }, default: id },
          }),
        ],
      }),
    ).toEqual([
      `CREATE TEMP VIEW "task" AS SELECT src."id", src."title", ${pg ? `'${id}'::uuid` : `'${id.toLowerCase()}'`} AS "homeId" FROM ${schema}."task" AS src`,
    ]);
  });

  it("makes no view where nothing physical changes", () => {
    const task = entity("Task", {
      title: S,
      kind: { type: { kind: "enum", values: ["a"] } },
      note: S,
    });
    const keep = entity("Keep", { name: S });
    const home = entity("Home", { name: S });
    const homeTask: EntityStatement = {
      ...entity("Task", { title: S, homeId: { type: { kind: "reference", entity: "Home" } } }),
      relations: {
        home: {
          kind: "relationship",
          target: "Home",
          sourceField: "homeId",
          targetField: "id",
          required: true,
          unique: false,
        },
      },
    };
    const steps: Step[] = [
      // Unchanged; a removed field alone; a removed collection.
      { prior: [task], target: [task] },
      { prior: [task], target: [entity("Task", { title: S, kind: task.fields.kind! })] },
      { prior: [task, keep], target: [task] },
      // Title, access, an enum value appended, required to optional, unique.
      {
        prior: [task],
        target: [
          {
            ...entity("Task", {
              title: { ...S, unique: true },
              kind: { type: { kind: "enum", values: ["a", "b"] } },
              note: { ...S, optional: true },
            }),
            title: "title",
            access: { read: "public" },
          },
        ],
      },
      // A new reverse relation over unchanged fields: a join has no column.
      {
        prior: [home, homeTask],
        target: [
          {
            ...home,
            relations: {
              tasks: {
                kind: "join",
                target: "Task",
                on: "home",
                sourceField: "id",
                targetField: "homeId",
                hasMany: true,
              },
            },
          },
          homeTask,
        ],
      },
    ];
    for (const step of steps) expect(sqlOf(engine, step)).toEqual([]);
  });

  it("propagates the derivation's refusals: a swap, a retype, an unanswered collision", () => {
    const a = entity("A", { x: S });
    const b = entity("B", { y: S });
    expect(() =>
      views(engine, {
        prior: [a, b],
        target: [entity("B", { x: S }), entity("A", { y: S })],
        renames: [
          { kind: "entity", from: "A", to: "B" },
          { kind: "entity", from: "B", to: "A" },
        ],
      }),
    ).toThrowError(expect.objectContaining({ code: "KST_SHAPE_RENAMES_INVALID" }));
    expect(() =>
      views(engine, { prior: [a], target: [entity("A", { x: { type: { kind: "number" } } })] }),
    ).toThrowError(expect.objectContaining({ code: "KST_FIELD_TYPE_CHANGE_UNSUPPORTED" }));
  });

  const STATUS = (values: readonly string[]): FieldSpec => ({
    type: { kind: "enum", values: [...values] },
    optional: true,
  });

  it("layers a map-value before a keep-one on one field, so the keep-one groups the mapped values", () => {
    const before = entity("Task", { title: S, status: STATUS(["open", "done", "archived"]) });
    const after = entity("Task", {
      title: S,
      status: { ...STATUS(["open", "done"]), unique: true },
    });
    const text = pg ? "::text" : "";
    expect(
      sqlOf(engine, {
        prior: [before],
        target: [after],
        rowRules: [
          { misfit: "enum/Task/status/archived", action: "map-value", to: "done" },
          { misfit: "unique/Task/status", action: "keep-one" },
        ],
      }),
    ).toEqual([
      `CREATE TEMP VIEW "task" AS SELECT src."id", src."title", src."status" FROM ` +
        `(SELECT src."id", src."title", src."status" FROM ` +
        `(SELECT src.*, row_number() OVER (PARTITION BY src."status" ORDER BY src."id") AS "karst rank" FROM ` +
        `(SELECT src."id", src."title", CASE WHEN src."status" = 'archived'${text} THEN 'done'${text} ELSE src."status" END AS "status" FROM ` +
        `(SELECT src."id", src."title", src."status" FROM ${schema}."task" AS src) AS src) AS src) AS src ` +
        `WHERE src."status" IS NULL OR src."karst rank" = 1) AS src`,
    ]);
  });

  it("keeps the rows a delete-rows does not delete: NULLs beside a removed enum value, non-NULLs, or none", () => {
    const before = entity("Task", {
      title: S,
      status: STATUS(["open", "archived"]),
      note: optional("string"),
    });
    const after = entity("Task", { title: S, status: STATUS(["open"]), note: S });
    const [sql] = sqlOf(engine, {
      prior: [before],
      target: [after],
      rowRules: [
        { misfit: "enum/Task/status/archived", action: "delete-rows" },
        { misfit: "not-null/Task/note", action: "delete-rows" },
      ],
    });
    const text = pg ? `src."status"::text` : `cast(src."status" as text)`;
    expect(sql).toContain(`WHERE NOT (${text} = 'archived') OR src."status" IS NULL)`);
    expect(sql).toContain(`WHERE src."note" IS NOT NULL)`);
    // The enum misfit's id sorts first, so its filter is the inner layer.
    expect(sql!.indexOf("archived")).toBeLessThan(sql!.indexOf("IS NOT NULL"));
    // A required field with no default added to a populated collection deletes every row.
    const [all] = sqlOf(engine, {
      prior: [entity("Task", { title: S })],
      target: [entity("Task", { title: S, owner: S })],
      rowRules: [{ misfit: "not-null/Task/owner", action: "delete-rows" }],
    });
    expect(all).toBe(
      `CREATE TEMP VIEW "task" AS SELECT src."id", src."title", ${pg ? "NULL::text" : "NULL"} AS "owner" FROM ` +
        `(SELECT src."id", src."title" FROM (SELECT src."id", src."title" FROM ${schema}."task" AS src) AS src WHERE ${pg ? "false" : "0"}) AS src`,
    );
  });

  it("lowers a multiple enum's map, drop and delete over the set, as activation does", () => {
    const shares = (values: readonly string[]): FieldSpec => ({
      type: { kind: "enum-set", values: [...values] },
      optional: true,
    });
    const set = ENUM_SET_SQL[engine];
    const column = `src."shares"`;
    const step = (rowRules: readonly ShapeRowRule[]) =>
      sqlOf(engine, {
        prior: [entity("Task", { title: S, shares: shares(["ana", "ben", "cy", "dev"]) })],
        target: [entity("Task", { title: S, shares: shares(["dev", "ana"]) })],
        rowRules,
      })[0]!;
    expect(
      step([
        { misfit: "enum/Task/shares/ben", action: "map-value", to: "dev" },
        { misfit: "enum/Task/shares/cy", action: "remove-value" },
      ]),
    ).toBe(
      `CREATE TEMP VIEW "task" AS SELECT src."id", src."title", src."shares" FROM ` +
        `(SELECT src."id", src."title", ${set.rewrite(column, "cy", undefined, ["dev", "ana"])} AS "shares" FROM ` +
        `(SELECT src."id", src."title", ${set.rewrite(column, "ben", "dev", ["dev", "ana"])} AS "shares" FROM ` +
        `(SELECT src."id", src."title", src."shares" FROM ${schema}."task" AS src) AS src) AS src) AS src`,
    );
    expect(step([{ misfit: "enum/Task/shares/ben", action: "delete-rows" }])).toContain(
      `AS src WHERE NOT ${set.holds(column, ["ben"])}) AS src`,
    );
  });

  it("fills an existing column's NULLs with a set value, and a new column's every row after its default", () => {
    const [existing] = sqlOf(engine, {
      prior: [entity("Task", { title: S, score: optional("number") })],
      target: [entity("Task", { title: S, score: { type: { kind: "number" } } })],
      rowRules: [{ misfit: "not-null/Task/score", action: "set-value", value: 2 }],
    });
    expect(existing).toContain(
      `COALESCE(src."score", ${pg ? "'2'::double precision" : "2.0"}) AS "score"`,
    );
    const [added] = sqlOf(engine, {
      prior: [entity("Task", { title: S })],
      target: [entity("Task", { title: S, owner: S })],
      rowRules: [{ misfit: "not-null/Task/owner", action: "set-value", value: "ann" }],
    });
    expect(added).toBe(
      `CREATE TEMP VIEW "task" AS SELECT src."id", src."title", ${pg ? "'ann'::text" : "'ann'"} AS "owner" FROM ${schema}."task" AS src`,
    );
  });

  it("groups a keep-one's NULLs with its default, and keeps one row of a new column with a default", () => {
    const [existing] = sqlOf(engine, {
      prior: [entity("Task", { title: S, code: optional("string") })],
      target: [entity("Task", { title: S, code: { ...S, unique: true, default: "x" } })],
      rowRules: [{ misfit: "unique/Task/code", action: "keep-one" }],
    });
    const x = pg ? "'x'::text" : "'x'";
    expect(existing).toContain(`PARTITION BY COALESCE(src."code", ${x}) ORDER BY src."id"`);
    expect(existing).toContain(`WHERE src."karst rank" = 1)`);
    expect(existing).toContain(`COALESCE(src."code", ${x}) AS "code" FROM`);
    const [added] = sqlOf(engine, {
      prior: [entity("Task", { title: S })],
      target: [entity("Task", { title: S, code: { ...S, unique: true, default: "x" } })],
      rowRules: [{ misfit: "unique/Task/code", action: "keep-one" }],
    });
    expect(added).toContain(`PARTITION BY 1 ORDER BY src."id"`);
    expect(
      added!.startsWith(
        `CREATE TEMP VIEW "task" AS SELECT src."id", src."title", ${x} AS "code" FROM`,
      ),
    ).toBe(true);
  });

  it("skips a rule whose misfit the transition no longer has, and refuses a set value the field does not take", () => {
    const task = entity("Task", { title: S });
    expect(
      sqlOf(engine, {
        prior: [task],
        target: [task],
        rowRules: [{ misfit: "not-null/Task/gone", action: "delete-rows" }],
      }),
    ).toEqual([]);
    expect(() =>
      views(engine, {
        prior: [entity("Task", { title: S, score: optional("number") })],
        target: [entity("Task", { title: S, score: { type: { kind: "number" } } })],
        rowRules: [{ misfit: "not-null/Task/score", action: "set-value", value: "two" }],
      }),
    ).toThrowError(expect.objectContaining({ code: "KST_SHAPE_ROW_RULE_INVALID" }));
  });

  it("filters a renamed field by its new name over the renamed column", () => {
    const [sql] = sqlOf(engine, {
      prior: [entity("Task", { title: S, label: optional("string") })],
      target: [entity("Task", { title: S, name: S })],
      renames: [{ kind: "field", entity: "Task", from: "label", to: "name" }],
      rowRules: [{ misfit: "not-null/Task/name", action: "delete-rows" }],
    });
    expect(sql).toBe(
      `CREATE TEMP VIEW "task" AS SELECT src."id", src."title", src."name" FROM ` +
        `(SELECT src."id", src."title", src."name" FROM (SELECT src."id", src."title", src."label" AS "name" FROM ${schema}."task" AS src) AS src WHERE src."name" IS NOT NULL) AS src`,
    );
  });

  it("refuses a default that does not prepare, as activation does", () => {
    expect(() =>
      views(engine, {
        prior: [entity("Task", { title: S })],
        target: [entity("Task", { title: S, meta: { type: { kind: "json" }, default: null } })],
      }),
    ).toThrowError(expect.objectContaining({ code: "KST_DATABASE_EXECUTION_FAILED" }));
    // A new collection's view shows no row, but activation prepares its defaults all the same.
    expect(() =>
      views(engine, {
        prior: [],
        target: [entity("Task", { title: S, meta: { type: { kind: "json" }, default: null } })],
      }),
    ).toThrowError(expect.objectContaining({ code: "KST_DATABASE_EXECUTION_FAILED" }));
    // Optional, a null default is SQL NULL, never JSON `null`.
    expect(
      sqlOf(engine, {
        prior: [entity("Task", { title: S })],
        target: [
          entity("Task", {
            title: S,
            meta: { type: { kind: "json" }, optional: true, default: null },
          }),
        ],
      }),
    ).toEqual([
      `CREATE TEMP VIEW "task" AS SELECT src."id", src."title", ${pg ? "NULL::jsonb" : "NULL"} AS "meta" FROM ${schema}."task" AS src`,
    ]);
  });
});

const BLOB = `sha256-${"a".repeat(64)}`;

describe("the literal of a default, as activation stores it", () => {
  /** The expression a new field with `spec` reads as, on `engine`. */
  const literal = (engine: ShapePlanEngine, spec: FieldSpec): string => {
    const [view] = views(engine, {
      prior: [entity("Task", { title: S })],
      target: [entity("Task", { title: S, f: spec })],
    });
    const match = /src\."title", (.*) AS "f" FROM/.exec(view!.sql);
    return match![1]!;
  };
  const of = (kind: "string" | "number" | "boolean" | "date" | "json", value: JsonValue) => ({
    type: { kind },
    default: value,
  });
  const cases: readonly (readonly [string, FieldSpec, string, string])[] = [
    ["text", of("string", "plain"), "'plain'", "'plain'::text"],
    [
      "text with quotes, a backslash and an astral character",
      of("string", `it's "q" \\ \u{1D11E}`),
      `'it''s "q" \\ \u{1D11E}'`,
      `'it''s "q" \\ \u{1D11E}'::text`,
    ],
    ["the empty string", of("string", ""), "''", "''::text"],
    ["an integral number", of("number", 1), "1.0", "'1'::double precision"],
    ["a negative number", of("number", -1.5), "-1.5", "'-1.5'::double precision"],
    ["negative zero", of("number", -0), "0.0", "'0'::double precision"],
    ["2^53", of("number", 2 ** 53), "9007199254740992.0", "'9007199254740992'::double precision"],
    [
      "2^70",
      of("number", 2 ** 70),
      "1.1805916207174113e+21",
      "'1.1805916207174113e+21'::double precision",
    ],
    ["1e21", of("number", 1e21), "1e+21", "'1e+21'::double precision"],
    ["5e-324", of("number", 5e-324), "5e-324", "'5e-324'::double precision"],
    ["1/3", of("number", 1 / 3), "0.3333333333333333", "'0.3333333333333333'::double precision"],
    [
      "0.1 + 0.2",
      of("number", 0.1 + 0.2),
      "0.30000000000000004",
      "'0.30000000000000004'::double precision",
    ],
    ["true", of("boolean", true), "1", "true"],
    ["false", of("boolean", false), "0", "false"],
    [
      "a date, truncated to the millisecond",
      of("date", 1700000000123.9),
      "1700000000123",
      "'2023-11-14T22:13:20.123Z'::timestamptz",
    ],
    ["a date before 1970", of("date", -1), "-1", "'1969-12-31T23:59:59.999Z'::timestamptz"],
    [
      "a date in year 100",
      of("date", Date.UTC(100, 0, 1)),
      String(Date.UTC(100, 0, 1)),
      "'0100-01-01T00:00:00.000Z'::timestamptz",
    ],
    [
      "a date in year 9999",
      of("date", Date.UTC(9999, 11, 31, 23, 59, 59, 999)),
      String(Date.UTC(9999, 11, 31, 23, 59, 59, 999)),
      "'9999-12-31T23:59:59.999Z'::timestamptz",
    ],
    [
      "a JSON object, canonical on SQLite",
      of("json", { b: 1, a: [1, 2, { z: null, y: "x" }], é: "ü", q: "it's" }),
      `'{"a":[1,2,{"y":"x","z":null}],"b":1,"q":"it''s","é":"ü"}'`,
      `'{"b":1,"a":[1,2,{"z":null,"y":"x"}],"é":"ü","q":"it''s"}'::jsonb`,
    ],
    ["a JSON string", of("json", "s"), `'"s"'`, `'"s"'::jsonb`],
    ["a JSON number", of("json", 1.5), "'1.5'", "'1.5'::jsonb"],
    // Engine-checked only here: a blob default on Postgres needs a storage inventory row for the
    // blob guard, which the engine literal test does not build.
    [
      "a blob",
      { type: { kind: "blob" }, optional: true, default: { ref: BLOB, name: "a'b" } },
      `'{"name":"a''b","ref":"${BLOB}"}'`,
      `'{"ref":"${BLOB}","name":"a''b"}'::jsonb`,
    ],
    [
      "a reference in upper case",
      {
        type: { kind: "reference", entity: "Task" },
        default: "00000000-0000-8000-8000-00000000ABCD",
      },
      "'00000000-0000-8000-8000-00000000abcd'",
      "'00000000-0000-8000-8000-00000000ABCD'::uuid",
    ],
  ];
  it.each(cases)("prints %s", (_name, spec, sqlite, postgres) => {
    expect(literal("sqlite", spec)).toBe(sqlite);
    expect(literal("postgres", spec)).toBe(postgres);
  });
});

it("locks every entity of the saved shape, sorted", () => {
  const transition = deriveShapeTransition({
    prior: [entity("b", { x: S }), entity("A", { x: S })],
    retained: [],
    retainedEntities: [{ entity: "Kept", declaration: entity("Kept", { x: S }) }],
    target: [entity("New", { x: S })],
  });
  expect(previewShapeLocks(transition)).toEqual(["A", "Kept", "b"]);
});
