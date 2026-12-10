import type { EntityStatement, FieldSpec } from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import {
  deriveShapeTransition,
  type RetainedEntity,
  type RetainedField,
} from "../../src/shape/transition";

const S: FieldSpec = { type: { kind: "string" } };
const task = (fields: Record<string, FieldSpec>): EntityStatement => ({
  stmt: "entity",
  name: "Task",
  fields,
});
const retained = (field: string, declaration: FieldSpec): RetainedField => ({
  entity: "Task",
  field,
  declaration,
});

describe("a rule change", () => {
  it("has no physical effect: no change, no row checks, no retained state", () => {
    const rule = (read: "public" | "none"): EntityStatement => ({
      ...task({ title: S }),
      access: { read },
    });
    const transition = deriveShapeTransition({
      prior: [rule("none")],
      retained: [],
      retainedEntities: [],
      target: [rule("public")],
    });
    expect(transition.changed).toBe(false);
    expect(transition.rowChecks).toEqual([]);
    expect(transition.physicalAfter).toEqual(transition.physicalBefore);
    expect(transition.physicalAfter[0]).not.toHaveProperty("access");
  });

  it("does not stay on a removed entity's retained declaration", () => {
    const transition = deriveShapeTransition({
      prior: [{ ...task({ title: S }), access: { read: "public" } }],
      retained: [],
      retainedEntities: [],
      target: [],
    });
    expect(transition.retainedEntitiesAfter[0]!.declaration).not.toHaveProperty("access");
  });
});

describe("removing a field retains it", () => {
  it("keeps the prior declaration and the column as an optional physical field", () => {
    const transition = deriveShapeTransition({
      prior: [task({ title: S, notes: { type: { kind: "string" }, default: "x", unique: true } })],
      retained: [],
      retainedEntities: [],
      target: [task({ title: S })],
    });
    expect(transition.changed).toBe(true);
    expect(transition.rowChecks).toEqual([]);
    expect(transition.retainedAfter).toEqual([
      retained("notes", { type: { kind: "string" }, default: "x", unique: true }),
    ]);
    expect(transition.physicalAfter[0]!.fields.notes).toEqual({
      type: { kind: "string" },
      unique: true,
      optional: true,
    });
  });

  it("leaves retained fields the target does not declare in the registry", () => {
    const transition = deriveShapeTransition({
      prior: [task({ title: S })],
      retained: [retained("notes", S)],
      retainedEntities: [],
      target: [task({ title: S, done: { type: { kind: "boolean" }, optional: true } })],
    });
    expect(transition.retainedAfter).toEqual([retained("notes", S)]);
    expect(Object.keys(transition.physicalBefore[0]!.fields).sort()).toEqual(["notes", "title"]);
    expect(Object.keys(transition.physicalAfter[0]!.fields).sort()).toEqual([
      "done",
      "notes",
      "title",
    ]);
  });
});

describe("redeclaring a retained field", () => {
  it("checks a required redeclaration against NULLs even when it equals the retained declaration", () => {
    const transition = deriveShapeTransition({
      prior: [task({ title: S })],
      retained: [retained("notes", S)],
      retainedEntities: [],
      target: [task({ title: S, notes: S })],
    });
    expect(transition.changed).toBe(true);
    expect(transition.retainedAfter).toEqual([]);
    expect(transition.rowChecks).toEqual([
      { entity: "Task", field: "notes", check: "not-null", existing: true },
    ]);
    expect(transition.physicalAfter[0]!.fields.notes).toEqual(S);
  });

  it("fills NULLs from a declared default", () => {
    const transition = deriveShapeTransition({
      prior: [task({ title: S })],
      retained: [retained("notes", S)],
      retainedEntities: [],
      target: [task({ title: S, notes: { type: { kind: "string" }, default: "none" } })],
    });
    expect(transition.rowChecks).toEqual([
      { entity: "Task", field: "notes", check: "fill-default", existing: true, default: "none" },
    ]);
  });

  it("checks removed enum members against the retained declaration", () => {
    const transition = deriveShapeTransition({
      prior: [task({ title: S })],
      retained: [
        retained("state", {
          type: { kind: "enum", values: ["open", "done", "void"] },
          optional: true,
        }),
      ],
      retainedEntities: [],
      target: [
        task({
          title: S,
          state: { type: { kind: "enum", values: ["open", "done"] }, optional: true },
        }),
      ],
    });
    expect(transition.rowChecks).toEqual([
      { entity: "Task", field: "state", check: "enum", existing: true, removed: ["void"] },
    ]);
  });

  it("refuses a redeclaration whose type differs from the retained column with KST_RETAINED_FIELD_COLLISION", () => {
    expect(() =>
      deriveShapeTransition({
        prior: [task({ title: S })],
        retained: [retained("notes", S)],
        retainedEntities: [],
        target: [task({ title: S, notes: { type: { kind: "number" }, optional: true } })],
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_RETAINED_FIELD_COLLISION",
        fault: "user",
        repair: {
          id: "resolve-retained-field-collision",
          params: {
            entity: "Task",
            field: "notes",
            retainedType: "string",
            declaredType: "number",
          },
        },
      }),
    );
  });

  it("drops a colliding retained column a rule names and adds the declared field as new", () => {
    const input = {
      prior: [task({ title: S })],
      retained: [retained("notes", S), retained("kept", S)],
      retainedEntities: [],
      target: [task({ title: S, notes: { type: { kind: "number" } } })],
    } as const;
    for (const dropRetained of ["all", [{ entity: "Task", field: "notes" }]] as const) {
      const transition = deriveShapeTransition({ ...input, dropRetained });
      expect(transition.droppedRetained).toEqual([retained("notes", S)]);
      // The registry it was derived from keeps the dropped row; after, it is gone.
      expect(transition.retainedBefore).toEqual([retained("kept", S), retained("notes", S)]);
      expect(transition.retainedAfter).toEqual([retained("kept", S)]);
      expect(Object.keys(transition.physicalBefore[0]!.fields).sort()).toEqual(["kept", "title"]);
      expect(transition.physicalAfter[0]!.fields.notes).toEqual({ type: { kind: "number" } });
      expect(transition.rowChecks).toEqual([
        { entity: "Task", field: "notes", check: "not-null", existing: false },
      ]);
    }
    // A drop for another field does not resolve this collision.
    expect(() =>
      deriveShapeTransition({ ...input, dropRetained: [{ entity: "Task", field: "kept" }] }),
    ).toThrowError(expect.objectContaining({ code: "KST_RETAINED_FIELD_COLLISION" }));
  });

  it("does not steer a retained re-add plus a removal as a rename", () => {
    const transition = deriveShapeTransition({
      prior: [task({ title: S, body: S })],
      retained: [retained("notes", S)],
      retainedEntities: [],
      target: [task({ title: S, notes: { ...S, optional: true } })],
    });
    expect(transition.retainedAfter).toEqual([retained("body", S)]);
    expect(transition.rowChecks).toEqual([]);
  });
});

describe("row checks for declared fields", () => {
  it("checks newly required and newly unique fields, existing or new", () => {
    const transition = deriveShapeTransition({
      prior: [task({ title: { ...S, optional: true } })],
      retained: [],
      retainedEntities: [],
      target: [
        task({ title: { ...S, unique: true }, code: { type: { kind: "number" }, default: 0 } }),
      ],
    });
    expect(transition.rowChecks).toEqual([
      { entity: "Task", field: "code", check: "fill-default", existing: false, default: 0 },
      { entity: "Task", field: "title", check: "not-null", existing: true },
      { entity: "Task", field: "title", check: "unique", existing: true },
    ]);
  });

  it("retains the old field and adds the new one empty for a type-equal remove plus add without a rename", () => {
    const transition = deriveShapeTransition({
      prior: [task({ title: S, body: S })],
      retained: [],
      retainedEntities: [],
      target: [task({ title: S, text: { ...S, optional: true } })],
    });
    expect(transition.retainedAfter).toEqual([retained("body", S)]);
    expect(transition.rowChecks).toEqual([]);
    expect(transition.physicalAfter[0]!.fields).toEqual({
      title: S,
      text: { ...S, optional: true },
      body: { ...S, optional: true },
    });
  });

  it("refuses an entity renamed only in letter case with KST_ENTITY_NAME_CASE_CHANGE", () => {
    const todo = (name: string): EntityStatement => ({
      stmt: "entity",
      name,
      fields: { title: S, note: { ...S, optional: true } },
    });
    expect(() =>
      deriveShapeTransition({
        prior: [todo("Todo")],
        retained: [],
        retainedEntities: [],
        target: [{ stmt: "entity", name: "todo", fields: { title: S, note: S } }],
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_ENTITY_NAME_CASE_CHANGE",
        fault: "user",
        repair: { id: "restore-entity-name", params: { entity: "Todo", declaredName: "todo" } },
      }),
    );
  });

  it("checks a default filled into a unique field for duplicates before the fill", () => {
    const transition = deriveShapeTransition({
      prior: [task({ title: S, code: { ...S, optional: true, unique: true } })],
      retained: [],
      retainedEntities: [],
      target: [task({ title: S, code: { ...S, unique: true, default: "x" } })],
    });
    expect(transition.rowChecks).toEqual([
      { entity: "Task", field: "code", check: "fill-default", existing: true, default: "x" },
      { entity: "Task", field: "code", check: "unique", existing: true, default: "x" },
    ]);
  });

  it("refuses a retained registry row that names a declared field as a system fault", () => {
    expect(() =>
      deriveShapeTransition({
        prior: [task({ title: S })],
        retained: [retained("title", S)],
        retainedEntities: [],
        target: [task({ title: S })],
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system",
        repair: expect.objectContaining({
          params: expect.objectContaining({ reason: "retained-storage-inconsistent" }),
        }),
      }),
    );
  });
});

describe("removing and redeclaring an entity", () => {
  const todo = (fields: Record<string, FieldSpec>): EntityStatement => ({
    stmt: "entity",
    name: "Todo",
    fields,
  });
  const retainedTodo = (fields: Record<string, FieldSpec>): RetainedEntity => ({
    entity: "Todo",
    declaration: todo(fields),
  });
  const todoField = (field: string, declaration: FieldSpec): RetainedField => ({
    entity: "Todo",
    field,
    declaration,
  });

  it("retains a removed entity with its declaration, retained fields and physical table", () => {
    const transition = deriveShapeTransition({
      prior: [task({ title: S }), { ...todo({ title: S }), title: "title" }],
      retained: [todoField("note", S)],
      retainedEntities: [],
      target: [task({ title: S })],
    });
    expect(transition.changed).toBe(true);
    expect(transition.rowChecks).toEqual([]);
    expect(transition.retainedEntitiesAfter).toEqual([retainedTodo({ title: S })]);
    expect(transition.retainedAfter).toEqual([todoField("note", S)]);
    expect(transition.physicalAfter.map((entity) => entity.name)).toEqual(["Task", "Todo"]);
    expect(transition.physicalAfter[1]!.fields).toEqual({
      title: S,
      note: { ...S, optional: true },
    });
  });

  it("keeps a retained entity retained while the target does not declare it", () => {
    const transition = deriveShapeTransition({
      prior: [task({ title: S })],
      retained: [],
      retainedEntities: [retainedTodo({ title: S })],
      target: [task({ title: S })],
    });
    expect(transition.changed).toBe(false);
    expect(transition.retainedEntitiesAfter).toEqual([retainedTodo({ title: S })]);
    expect(transition.physicalBefore).toEqual(transition.physicalAfter);
  });

  it("rebinds a redeclared entity against its retained declaration and fields", () => {
    const transition = deriveShapeTransition({
      prior: [],
      retained: [todoField("note", S)],
      retainedEntities: [
        retainedTodo({ title: S, done: { type: { kind: "boolean" }, optional: true } }),
      ],
      target: [
        todo({ title: S, done: { type: { kind: "boolean" } }, note: { ...S, default: "-" } }),
      ],
    });
    expect(transition.changed).toBe(true);
    expect(transition.retainedEntitiesAfter).toEqual([]);
    expect(transition.retainedAfter).toEqual([]);
    expect(transition.rowChecks).toEqual([
      { entity: "Todo", field: "done", check: "not-null", existing: true },
      { entity: "Todo", field: "note", check: "fill-default", existing: true, default: "-" },
    ]);
    expect(transition.physicalBefore).toEqual([
      todo({
        title: S,
        done: { type: { kind: "boolean" }, optional: true },
        note: { ...S, optional: true },
      }),
    ]);
  });

  it("refuses a rebind that renames the entity in letter case or retypes a retained field", () => {
    expect(() =>
      deriveShapeTransition({
        prior: [],
        retained: [],
        retainedEntities: [retainedTodo({ title: S })],
        target: [{ stmt: "entity", name: "TODO", fields: { title: S } }],
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_ENTITY_NAME_CASE_CHANGE",
        repair: { id: "restore-entity-name", params: { entity: "Todo", declaredName: "TODO" } },
      }),
    );
    expect(() =>
      deriveShapeTransition({
        prior: [],
        retained: [],
        retainedEntities: [retainedTodo({ title: S })],
        target: [todo({ title: { type: { kind: "number" } } })],
      }),
    ).toThrowError(expect.objectContaining({ code: "KST_FIELD_TYPE_CHANGE_UNSUPPORTED" }));
  });

  it("refuses a retained entity row that names a declared entity as a system fault", () => {
    expect(() =>
      deriveShapeTransition({
        prior: [todo({ title: S })],
        retained: [],
        retainedEntities: [retainedTodo({ title: S })],
        target: [todo({ title: S })],
      }),
    ).toThrowError(
      expect.objectContaining({ code: "KST_DATABASE_EXECUTION_FAILED", fault: "system" }),
    );
  });
});

describe("declared renames", () => {
  const ref = (entity: string): FieldSpec => ({ type: { kind: "reference", entity } });
  const entity = (name: string, fields: Record<string, FieldSpec>): EntityStatement => ({
    stmt: "entity",
    name,
    fields,
  });
  const none = { retained: [], retainedEntities: [] } as const;

  it("renames a field: the column and its values carry over and checks use the new name", () => {
    const transition = deriveShapeTransition({
      ...none,
      prior: [task({ title: { ...S, optional: true } })],
      target: [task({ name: S })],
      renames: [{ kind: "field", entity: "Task", from: "title", to: "name" }],
    });
    expect(transition.changed).toBe(true);
    expect(transition.retainedAfter).toEqual([]);
    expect(transition.rowChecks).toEqual([
      { entity: "Task", field: "name", check: "not-null", existing: true },
    ]);
    expect(transition.physicalCurrent).toEqual([task({ title: { ...S, optional: true } })]);
    expect(transition.physicalBefore).toEqual([task({ name: { ...S, optional: true } })]);
  });

  it("renames an entity with the references to it, its retained fields and its table", () => {
    const transition = deriveShapeTransition({
      prior: [entity("Todo", { title: S }), entity("Comment", { todo: ref("Todo") })],
      retained: [{ entity: "Todo", field: "owner", declaration: ref("Todo") }],
      retainedEntities: [],
      target: [entity("Task", { title: S }), entity("Comment", { todo: ref("Task") })],
      renames: [{ kind: "entity", from: "Todo", to: "Task" }],
    });
    expect(transition.rowChecks).toEqual([]);
    expect(transition.retainedAfter).toEqual([
      { entity: "Task", field: "owner", declaration: ref("Task") },
    ]);
    expect(transition.physicalBefore).toEqual([
      entity("Task", { title: S, owner: { ...ref("Task"), optional: true } }),
      entity("Comment", { todo: ref("Task") }),
    ]);
    expect(transition.physicalBefore).toEqual(transition.physicalAfter);
  });

  it("renames a retained field onto a new declared name, rebinding its column with its values", () => {
    const transition = deriveShapeTransition({
      prior: [task({ name: S })],
      retained: [retained("title", S)],
      retainedEntities: [],
      target: [task({ name: S, heading: { ...S, optional: true } })],
      renames: [{ kind: "field", entity: "Task", from: "title", to: "heading" }],
    });
    expect(transition.retainedAfter).toEqual([]);
    expect(transition.physicalBefore).toEqual([
      task({ name: S, heading: { ...S, optional: true } }),
    ]);
  });

  it("renames a retained entity onto a new declared name", () => {
    const transition = deriveShapeTransition({
      prior: [],
      retained: [],
      retainedEntities: [{ entity: "Todo", declaration: entity("Todo", { title: S }) }],
      target: [entity("Task", { title: S })],
      renames: [{ kind: "entity", from: "Todo", to: "Task" }],
    });
    expect(transition.retainedEntitiesAfter).toEqual([]);
    expect(transition.physicalBefore).toEqual([entity("Task", { title: S })]);
  });

  it("declares a letter-case entity rename, which KST_ENTITY_NAME_CASE_CHANGE refuses undeclared", () => {
    const transition = deriveShapeTransition({
      ...none,
      prior: [entity("Todo", { title: S })],
      target: [entity("TODO", { title: S })],
      renames: [{ kind: "entity", from: "Todo", to: "TODO" }],
    });
    expect(transition.changed).toBe(true);
    expect(transition.physicalBefore).toEqual([entity("TODO", { title: S })]);
  });

  it("collides a rename onto a retained column: KST_RETAINED_FIELD_COLLISION, or the column dropped by a rule", () => {
    const input = {
      prior: [task({ title: S })],
      retained: [retained("name", S)],
      retainedEntities: [],
      target: [task({ name: S })],
      renames: [{ kind: "field" as const, entity: "Task", from: "title", to: "name" }],
    };
    expect(() => deriveShapeTransition(input)).toThrowError(
      expect.objectContaining({
        code: "KST_RETAINED_FIELD_COLLISION",
        repair: expect.objectContaining({ id: "resolve-retained-field-collision" }),
      }),
    );
    const transition = deriveShapeTransition({
      ...input,
      dropRetained: [{ entity: "Task", field: "name" }],
    });
    expect(transition.droppedRetained).toEqual([retained("name", S)]);
    expect(transition.physicalCurrent).toEqual([
      task({ title: S, name: { ...S, optional: true } }),
    ]);
    expect(transition.physicalBefore).toEqual([task({ name: S })]);
  });

  it("checks a renamed enum against the values the old one allowed", () => {
    const transition = deriveShapeTransition({
      ...none,
      prior: [task({ state: { type: { kind: "enum", values: ["open", "done"] } } })],
      target: [task({ status: { type: { kind: "enum", values: ["open"] } } })],
      renames: [{ kind: "field", entity: "Task", from: "state", to: "status" }],
    });
    expect(transition.rowChecks).toEqual([
      { entity: "Task", field: "status", check: "enum", existing: true, removed: ["done"] },
    ]);
  });

  it.each([
    ["malformed", [{ kind: "field", entity: "Task", from: "title" }]],
    ["missing-from", [{ kind: "field", entity: "Task", from: "absent", to: "name" }]],
    [
      "from-still-present",
      [{ kind: "field", entity: "Task", from: "title", to: "name" }],
      { title: S, name: S },
    ],
    ["missing-to", [{ kind: "field", entity: "Task", from: "title", to: "absent" }]],
    ["missing-entity", [{ kind: "field", entity: "Absent", from: "title", to: "name" }]],
    [
      "type-mismatch",
      [{ kind: "field", entity: "Task", from: "title", to: "count" }],
      { count: { type: { kind: "number" } } },
    ],
    ["missing-from", [{ kind: "entity", from: "Absent", to: "Task" }]],
    [
      "from-still-present",
      [{ kind: "entity", from: "Task", to: "Todo" }],
      undefined,
      [task({ name: S }), entity("Todo", { name: S })],
    ],
  ] as const)(
    "refuses a %s rename with KST_SHAPE_RENAMES_INVALID",
    (reason, renames, fields?: Record<string, FieldSpec>, target?: readonly EntityStatement[]) => {
      expect(() =>
        deriveShapeTransition({
          ...none,
          prior: [task({ title: S })],
          target: target ?? [task(fields ?? { name: S })],
          renames: renames as never,
        }),
      ).toThrowError(
        expect.objectContaining({
          code: "KST_SHAPE_RENAMES_INVALID",
          fault: "user",
          repair: expect.objectContaining({
            id: "fix-shape-rename-declaration",
            params: expect.objectContaining({ reason }),
          }),
        }),
      );
    },
  );

  it("refuses an entity rename onto the table of a retained entity with KST_SHAPE_RENAMES_INVALID", () => {
    expect(() =>
      deriveShapeTransition({
        prior: [entity("Todo", { title: S })],
        retained: [],
        retainedEntities: [{ entity: "Task", declaration: entity("Task", { title: S }) }],
        target: [entity("Task", { title: S })],
        renames: [{ kind: "entity", from: "Todo", to: "Task" }],
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_SHAPE_RENAMES_INVALID",
        repair: expect.objectContaining({
          params: expect.objectContaining({ reason: "to-retained" }),
        }),
      }),
    );
  });

  it("looks up rename names as own fields only, never Object.prototype members", () => {
    const refusalOf = (renames: unknown, fields: Record<string, FieldSpec> = { name: S }) => {
      try {
        deriveShapeTransition({
          ...none,
          prior: [task({ title: S })],
          target: [task(fields)],
          renames: renames as never,
        });
      } catch (error) {
        return error;
      }
      return undefined;
    };
    for (const [from, to, reason] of [
      ["constructor", "name", "missing-from"],
      ["toString", "name", "missing-from"],
      ["title", "hasOwnProperty", "missing-to"],
      ["title", "constructor", "missing-to"],
    ] as const) {
      expect(refusalOf([{ kind: "field", entity: "Task", from, to }])).toMatchObject({
        code: "KST_SHAPE_RENAMES_INVALID",
        repair: { params: { reason } },
      });
    }
    // A prior field named like a prototype member renames as any other field.
    const transition = deriveShapeTransition({
      ...none,
      prior: [task({ constructor: S })],
      target: [task({ valueOf: S })],
      renames: [{ kind: "field", entity: "Task", from: "constructor", to: "valueOf" }],
    });
    expect(transition.physicalBefore).toEqual([task({ valueOf: S })]);
    expect(transition.retainedAfter).toEqual([]);
  });
});

describe("a multiple enum's values", () => {
  const shares = (values: readonly string[], colors?: Record<string, "teal">): EntityStatement =>
    task({ shares: { type: { kind: "enum-set", values, ...(colors ? { colors } : {}) } } });
  const derive = (before: EntityStatement, after: EntityStatement) =>
    deriveShapeTransition({ prior: [before], retained: [], retainedEntities: [], target: [after] });

  it("is no change for colors only, and a compatible one for an added value", () => {
    expect(derive(shares(["a", "b"]), shares(["a", "b"], { a: "teal" })).changed).toBe(false);
    const added = derive(shares(["a", "b"]), shares(["a", "c", "b"]));
    expect(added.changed).toBe(true);
    expect(added.rowChecks).toEqual([]);
  });

  it("is no change when redeclared with the same set default", () => {
    const declared = (): EntityStatement =>
      task({ shares: { type: { kind: "enum-set", values: ["a", "b"] }, default: ["a", "b"] } });
    expect(derive(declared(), declared()).changed).toBe(false);
  });

  it("checks the rows of a removed value, as a single enum's", () => {
    expect(derive(shares(["a", "b", "c"]), shares(["c", "a"])).rowChecks).toEqual([
      { entity: "Task", field: "shares", check: "enum", existing: true, removed: ["b"] },
    ]);
  });

  it("refuses single to multiple and back, naming the parallel field and its fill", () => {
    const single: FieldSpec = { type: { kind: "enum", values: ["Food", "Rent"] } };
    const multiple: FieldSpec = { type: { kind: "enum-set", values: ["Food", "Rent"] } };
    const refusal = (before: FieldSpec, after: FieldSpec) => {
      try {
        derive(task({ tag: before }), task({ tag: after }));
      } catch (error) {
        return error as { code: string; message: string; repair: { id: string } };
      }
      throw new Error("expected a refusal");
    };
    expect(refusal(single, multiple)).toMatchObject({
      code: "KST_FIELD_TYPE_CHANGE_UNSUPPORTED",
      message:
        'KST_FIELD_TYPE_CHANGE_UNSUPPORTED: this change makes Task field tag a multiple enum; it is declared a single enum, and a stored value keeps its form, so the sets go in a new field. In order: 1. Edit this change so tag is declared without multiple again, and add the multiple enum as a new optional field, such as tagList. 2. Once that save is live, fill tagList with one data_update per value of tag, such as where {"tag":"Food"} and data {"tagList":["Food"]}; each fills only empty values, so it runs without asking the person. 3. Move reads, writes and bindings to tagList, then remove tag. Check: step 1\'s save returns "saved", and data_find shows a tagList value on every record that has a tag.',
      repair: { id: "replace-value-mapping-with-parallel-field" },
    });
    expect(refusal(multiple, single)).toMatchObject({
      code: "KST_FIELD_TYPE_CHANGE_UNSUPPORTED",
      message:
        'KST_FIELD_TYPE_CHANGE_UNSUPPORTED: this change makes Task field tag a single enum; it is declared a multiple enum, and a stored value keeps its form, so single values go in a new field. In order: 1. Edit this change so tag is declared with multiple: true again, and add the single enum as a new optional field, such as tagSingle. 2. Once that save is live, fill tagSingle with one data_update per value of tag, in order of preference (the person\'s if they gave one, else the order of values), since a record that holds several values keeps the first that fills it: start with where {"tag":{"includes":"Food"}} and data {"tagSingle":"Food"}, then add "tagSingle":{"exists":false} to each later where, such as where {"tag":{"includes":"Rent"},"tagSingle":{"exists":false}} and data {"tagSingle":"Rent"}; each fills only empty values, so it runs without asking the person. 3. Move reads, writes and bindings to tagSingle, then remove tag. Check: step 1\'s save returns "saved", and data_find shows a tagSingle value on every record that has a tag.',
      repair: { id: "replace-value-mapping-with-parallel-field" },
    });
  });
});
