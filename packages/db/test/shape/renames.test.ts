import type { EntityStatement, FieldSpec } from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import {
  composeRestoreShapeRenames,
  listShapeRenameQuestions,
  ownShapeRenames,
  requireRenames,
  resolveShapeRenames,
  shapeRenameDroppedWarning,
  shapeRenameOfChoice,
  shapeRenamesKey,
} from "@karst/db/shape";

const S: FieldSpec = { type: { kind: "string" } };
const N: FieldSpec = { type: { kind: "number" } };
const entity = (name: string, fields: Record<string, FieldSpec>): EntityStatement => ({
  stmt: "entity",
  name,
  fields,
});
const refusal = (reason: string) =>
  expect.objectContaining({
    code: "KST_SHAPE_RENAMES_INVALID",
    repair: expect.objectContaining({
      id: "fix-shape-rename-declaration",
      params: expect.objectContaining({ reason }),
    }),
  });

describe("ownShapeRenames", () => {
  it("owns a canonical list: entity renames by from, then field renames by entity and from", () => {
    const renames = [
      { kind: "entity", from: "Todo", to: "Task" },
      { kind: "field", entity: "Comment", from: "body", to: "text" },
      { kind: "field", entity: "Task", from: "title", to: "name" },
    ];
    expect(ownShapeRenames(renames)).toEqual(renames);
    expect(shapeRenamesKey(ownShapeRenames(renames))).toBe(JSON.stringify(renames));
    expect(shapeRenamesKey(undefined)).toBe(shapeRenamesKey([]));
  });

  it.each([
    ["an empty list", []],
    ["a non-array", { kind: "entity", from: "A", to: "B" }],
    ["an unknown kind", [{ kind: "table", from: "a", to: "b" }]],
    ["an extra key", [{ kind: "entity", from: "A", to: "B", entity: "A" }]],
    ["a missing key", [{ kind: "field", from: "a", to: "b" }]],
    ["an empty name", [{ kind: "entity", from: "", to: "B" }]],
    ["a lone surrogate", [{ kind: "entity", from: "A\ud800", to: "B" }]],
    ["a rename to itself", [{ kind: "entity", from: "A", to: "A" }]],
    [
      "an order that is not canonical",
      [
        { kind: "field", entity: "A", from: "a", to: "b" },
        { kind: "entity", from: "A", to: "B" },
      ],
    ],
  ])("refuses %s as malformed", (_case, value) => {
    expect(() => ownShapeRenames(value)).toThrowError(refusal("malformed"));
  });

  it("refuses two renames out of one name and two onto one name", () => {
    expect(() =>
      ownShapeRenames([
        { kind: "entity", from: "A", to: "B" },
        { kind: "entity", from: "A", to: "C" },
      ]),
    ).toThrowError(refusal("duplicate-from"));
    expect(() =>
      ownShapeRenames([
        { kind: "field", entity: "T", from: "a", to: "c" },
        { kind: "field", entity: "T", from: "b", to: "c" },
      ]),
    ).toThrowError(refusal("duplicate-to"));
  });
});

describe("requireRenames", () => {
  const input = {
    tenantId: "t",
    moduleId: "m",
    shapes: [],
    acceptedSelector: {} as never,
    renames: [{ kind: "entity", from: "Todo", to: "Task" }],
  };

  it("refuses renames without an expected prior activation as malformed input", () => {
    expect(() => requireRenames(input as never)).toThrowError(TypeError);
    expect(requireRenames({ ...input, expectedPriorActivation: {} } as never)).toEqual(
      input.renames,
    );
  });
});

describe("listShapeRenameQuestions", () => {
  it("asks whether a removed field is a rename of an added one of its kind", () => {
    const questions = listShapeRenameQuestions({
      prior: [entity("Task", { title: S, count: N })],
      retained: [],
      retainedEntities: [],
      target: [
        entity("Task", {
          name: S,
          label: { ...S, optional: true },
          total: N,
          flag: { type: { kind: "boolean" } },
        }),
      ],
    });
    expect(questions).toEqual([
      {
        id: "rename/field/Task/count",
        kind: "field",
        entity: "Task",
        from: "count",
        options: [{ action: "rename", to: "total" }, { action: "unrelated" }],
      },
      {
        id: "rename/field/Task/title",
        kind: "field",
        entity: "Task",
        from: "title",
        options: [
          { action: "rename", to: "label" },
          { action: "rename", to: "name" },
          { action: "unrelated" },
        ],
      },
    ]);
    expect(shapeRenameOfChoice(questions[1]!, "name")).toEqual({
      kind: "field",
      entity: "Task",
      from: "title",
      to: "name",
    });
  });

  it("never asks about retained storage, nor offers a target field a retained column already names", () => {
    expect(
      listShapeRenameQuestions({
        prior: [entity("Task", { name: S, label: S })],
        retained: [
          { entity: "Task", field: "title", declaration: S },
          { entity: "Task", field: "note", declaration: S },
        ],
        retainedEntities: [{ entity: "Old", declaration: entity("Old", { body: S }) }],
        target: [entity("Task", { name: S, note: S, heading: S }), entity("New", { body: S })],
      }),
    ).toEqual([
      {
        id: "rename/field/Task/label",
        kind: "field",
        entity: "Task",
        from: "label",
        options: [{ action: "rename", to: "heading" }, { action: "unrelated" }],
      },
    ]);
  });

  it("asks about an entity with equal fields, and offers no unrelated beside a letter-case rename", () => {
    expect(
      listShapeRenameQuestions({
        prior: [
          entity("Todo", { title: S, parent: { type: { kind: "reference", entity: "Todo" } } }),
          entity("Note", { body: S }),
        ],
        retained: [],
        retainedEntities: [],
        target: [
          entity("Task", { title: S, parent: { type: { kind: "reference", entity: "Task" } } }),
          entity("NOTE", { text: S }),
        ],
      }),
    ).toEqual([
      {
        id: "rename/entity/Note",
        kind: "entity",
        from: "Note",
        options: [{ action: "rename", to: "NOTE" }],
      },
      {
        id: "rename/entity/Todo",
        kind: "entity",
        from: "Todo",
        options: [{ action: "rename", to: "Task" }, { action: "unrelated" }],
      },
    ]);
  });

  it("asks about an entity only when its enum fields, single or multiple, keep their values", () => {
    const tags = (kind: "enum" | "enum-set", values: readonly string[]): FieldSpec => ({
      type: { kind, values },
    });
    const asked = (before: FieldSpec, after: FieldSpec) =>
      listShapeRenameQuestions({
        prior: [entity("Todo", { tags: before })],
        retained: [],
        retainedEntities: [],
        target: [entity("Task", { tags: after })],
      }).length;
    expect(asked(tags("enum-set", ["a", "b"]), tags("enum-set", ["a", "b"]))).toBe(1);
    expect(asked(tags("enum-set", ["a", "b"]), tags("enum-set", ["a"]))).toBe(0);
    expect(asked(tags("enum", ["a", "b"]), tags("enum", ["a"]))).toBe(0);
    expect(asked(tags("enum", ["a", "b"]), tags("enum-set", ["a", "b"]))).toBe(0);
  });

  it("lists field questions under a declared entity rename's target name and skips answered ones", () => {
    const base = {
      prior: [entity("Todo", { title: S, body: S })],
      retained: [],
      retainedEntities: [],
      target: [entity("Task", { name: S, text: S })],
    };
    const entityRename = { kind: "entity", from: "Todo", to: "Task" } as const;
    expect(
      listShapeRenameQuestions({ ...base, renames: [entityRename] }).map((question) => question.id),
    ).toEqual(["rename/field/Task/body", "rename/field/Task/title"]);
    expect(
      listShapeRenameQuestions({
        ...base,
        renames: [entityRename, { kind: "field", entity: "Task", from: "title", to: "name" }],
      }),
    ).toEqual([
      {
        id: "rename/field/Task/body",
        kind: "field",
        entity: "Task",
        from: "body",
        options: [{ action: "rename", to: "text" }, { action: "unrelated" }],
      },
    ]);
  });

  it("asks about fields named like Object.prototype members as about any other", () => {
    expect(
      listShapeRenameQuestions({
        prior: [entity("Task", { constructor: S })],
        retained: [],
        retainedEntities: [],
        target: [entity("Task", { toString: S })],
      }),
    ).toEqual([
      {
        id: "rename/field/Task/constructor",
        kind: "field",
        entity: "Task",
        from: "constructor",
        options: [{ action: "rename", to: "toString" }, { action: "unrelated" }],
      },
    ]);
  });

  it("encodes question id parts", () => {
    expect(
      listShapeRenameQuestions({
        prior: [entity("Task", { "a/b": S })],
        retained: [],
        retainedEntities: [],
        target: [entity("Task", { c: S })],
      })[0]!.id,
    ).toBe("rename/field/Task/a%2Fb");
  });
});

describe("resolveShapeRenames", () => {
  const realm = {
    prior: [entity("Todo", { title: S, body: S })],
    retained: [],
    retainedEntities: [],
    target: [entity("Task", { name: S, text: S })],
  };

  it("asks the entity question first, and an answer settles it", () => {
    const equal = { ...realm, target: [entity("Task", { title: S, body: S })] };
    expect(resolveShapeRenames(equal).questions.map((question) => question.id)).toEqual([
      "rename/entity/Todo",
    ]);
    expect(
      resolveShapeRenames({
        ...equal,
        answers: { "rename/entity/Todo": { action: "rename", to: "Task" } },
      }),
    ).toEqual({
      renames: [{ kind: "entity", from: "Todo", to: "Task" }],
      questions: [],
      answered: { "rename/entity/Todo": { action: "rename", to: "Task" } },
      dropped: [],
    });
  });

  it("re-lists field questions after an entity answer and takes their answers in the same pass", () => {
    // A letter-case rename keeps its table whatever its fields, so its field questions follow it.
    const cased = {
      ...realm,
      prior: [entity("Todo", { title: S })],
      target: [entity("TODO", { name: S })],
    };
    expect(resolveShapeRenames(cased).questions.map((question) => question.id)).toEqual([
      "rename/entity/Todo",
    ]);
    const entityAnswer = { "rename/entity/Todo": { action: "rename" as const, to: "TODO" } };
    expect(
      resolveShapeRenames({ ...cased, answers: entityAnswer }).questions.map(
        (question) => question.id,
      ),
    ).toEqual(["rename/field/TODO/title"]);
    expect(
      resolveShapeRenames({
        ...cased,
        answers: { ...entityAnswer, "rename/field/TODO/title": { action: "rename", to: "name" } },
      }),
    ).toMatchObject({
      questions: [],
      renames: [
        { kind: "entity", from: "Todo", to: "TODO" },
        { kind: "field", entity: "TODO", from: "title", to: "name" },
      ],
    });
  });

  it("leaves an unrelated answer without a rename and does not ask it again", () => {
    const fields = {
      ...realm,
      prior: [entity("Task", { title: S })],
      target: [entity("Task", { name: S })],
    };
    expect(resolveShapeRenames(fields).questions.map((question) => question.id)).toEqual([
      "rename/field/Task/title",
    ]);
    expect(
      resolveShapeRenames({
        ...fields,
        answers: { "rename/field/Task/title": { action: "unrelated" } },
      }),
    ).toEqual({
      renames: [],
      questions: [],
      answered: { "rename/field/Task/title": { action: "unrelated" } },
      dropped: [],
    });
  });

  it("refuses two answers onto one name KST_RENAME_ANSWERS_INVALID duplicate-to, naming both questions", () => {
    const fields = {
      ...realm,
      prior: [entity("Task", { title: S, heading: S })],
      target: [entity("Task", { name: S })],
    };
    expect(() =>
      resolveShapeRenames({
        ...fields,
        answers: {
          "rename/field/Task/heading": { action: "rename", to: "name" },
          "rename/field/Task/title": { action: "rename", to: "name" },
        },
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_RENAME_ANSWERS_INVALID",
        repair: {
          id: "answer-shape-rename-questions",
          params: {
            reason: "duplicate-to",
            questions: ["rename/field/Task/heading", "rename/field/Task/title"],
            to: "name",
          },
        },
      }),
    );
    // A declaration taking `name` leaves `heading` with no candidate, so its question is not listed
    // and an answer to it is ignored.
    expect(
      resolveShapeRenames({
        ...fields,
        declared: [{ kind: "field", entity: "Task", from: "title", to: "name" }],
        answers: { "rename/field/Task/heading": { action: "rename", to: "name" } },
      }),
    ).toEqual({
      renames: [{ kind: "field", entity: "Task", from: "title", to: "name" }],
      questions: [],
      answered: {},
      dropped: [],
    });
  });

  it("counts only answers to listed questions toward duplicate-to, and ignores the others", () => {
    const fields = {
      ...realm,
      prior: [entity("Task", { title: S })],
      target: [entity("Task", { name: S })],
    };
    // `heading` is not asked about now: its stale answer neither takes `name` nor refuses.
    expect(
      resolveShapeRenames({
        ...fields,
        answers: {
          "rename/field/Task/heading": { action: "rename", to: "name" },
          "rename/field/Task/title": { action: "rename", to: "name" },
        },
      }),
    ).toEqual({
      renames: [{ kind: "field", entity: "Task", from: "title", to: "name" }],
      questions: [],
      answered: { "rename/field/Task/title": { action: "rename", to: "name" } },
      dropped: [],
    });
  });

  it("refuses an answer that is not an option KST_RENAME_ANSWERS_INVALID invalid-option", () => {
    const fields = {
      ...realm,
      prior: [entity("Task", { title: S })],
      target: [entity("Task", { name: S, count: N })],
    };
    expect(() =>
      resolveShapeRenames({
        ...fields,
        answers: { "rename/field/Task/title": { action: "rename", to: "count" } },
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_RENAME_ANSWERS_INVALID",
        repair: expect.objectContaining({
          params: { reason: "invalid-option", question: "rename/field/Task/title", to: "count" },
        }),
      }),
    );
  });

  it("refuses a declared rename that does not fit KST_SHAPE_RENAMES_INVALID with its reason", () => {
    const fields = {
      ...realm,
      prior: [entity("Task", { title: S })],
      target: [entity("Task", { name: S, count: N })],
    };
    expect(() =>
      resolveShapeRenames({
        ...fields,
        declared: [{ kind: "field", entity: "Task", from: "title", to: "count" }],
      }),
    ).toThrowError(refusal("type-mismatch"));
    expect(() =>
      resolveShapeRenames({
        ...fields,
        declared: [{ kind: "field", entity: "Task", from: "nope", to: "name" }],
      }),
    ).toThrowError(refusal("missing-from"));
  });

  it("lets a declaration rename retained storage, which is never asked about", () => {
    const retained = {
      ...realm,
      prior: [entity("Task", { body: S })],
      retained: [{ entity: "Task", field: "title", declaration: S }],
      target: [entity("Task", { body: S, name: S })],
    };
    expect(resolveShapeRenames(retained).questions).toEqual([]);
    expect(
      resolveShapeRenames({
        ...retained,
        declared: [{ kind: "field", entity: "Task", from: "title", to: "name" }],
      }).renames,
    ).toEqual([{ kind: "field", entity: "Task", from: "title", to: "name" }]);
  });

  it("takes the composed renames that fit and drops the rest", () => {
    const fields = {
      ...realm,
      prior: [entity("Task", { name: S, other: S })],
      target: [entity("Task", { title: S, other: S })],
    };
    expect(
      resolveShapeRenames({
        ...fields,
        composed: [
          { kind: "field", entity: "Gone", from: "x", to: "y" },
          { kind: "field", entity: "Task", from: "missing", to: "title" },
          { kind: "field", entity: "Task", from: "name", to: "title" },
        ].sort((a, b) =>
          a.entity < b.entity ? -1 : a.entity > b.entity ? 1 : a.from < b.from ? -1 : 1,
        ) as never,
      }),
    ).toEqual({
      renames: [{ kind: "field", entity: "Task", from: "name", to: "title" }],
      questions: [],
      answered: {},
      dropped: [],
    });
  });

  it("reports a dropped composed rename of a name the database holds, with a KST_RENAME_ANSWERS_INVALID warning naming where its values stay", () => {
    // r1 {a}, r2 renames a to b, r3 adds a new a: undoing to r1 composes b to a, but a is declared already.
    const reused = {
      ...realm,
      prior: [entity("Task", { a: S, b: S })],
      target: [entity("Task", { a: S })],
    };
    const resolved = resolveShapeRenames({
      ...reused,
      composed: [{ kind: "field", entity: "Task", from: "b", to: "a" }],
    });
    expect(resolved).toEqual({
      renames: [],
      questions: [],
      answered: {},
      dropped: [
        {
          rename: { kind: "field", entity: "Task", from: "b", to: "a" },
          because: "to-already-existed",
        },
      ],
    });
    expect(shapeRenameDroppedWarning(resolved.dropped[0]!)).toMatchObject({
      code: "KST_RENAME_ANSWERS_INVALID",
      fault: "user",
      message:
        "KST_RENAME_ANSWERS_INVALID: the restore does not rename Task.b to a (to-already-existed); its values stay under Task.b",
      repair: {
        id: "answer-shape-rename-questions",
        params: {
          reason: "composed-rename-dropped",
          rename: { kind: "field", entity: "Task", from: "b", to: "a" },
          because: "to-already-existed",
          keptAs: { entity: "Task", field: "b" },
        },
      },
    });
    // A retained `b` (r3 removed it) is held too; its rename to a new `a` fits and is taken.
    const retained = {
      ...realm,
      prior: [entity("Task", {})],
      retained: [{ entity: "Task", field: "b", declaration: S }],
      target: [entity("Task", { a: S })],
    };
    expect(
      resolveShapeRenames({
        ...retained,
        composed: [{ kind: "field", entity: "Task", from: "b", to: "a" }],
      }),
    ).toMatchObject({
      renames: [{ kind: "field", entity: "Task", from: "b", to: "a" }],
      dropped: [],
    });
  });
});

describe("composeRestoreShapeRenames", () => {
  const field = (entityName: string, from: string, to: string) => ({
    kind: "field" as const,
    entity: entityName,
    from,
    to,
  });

  it("inverts an undone rename, and a redo inverts the undo", () => {
    const undo = composeRestoreShapeRenames([[field("Todo", "title", "name")]]);
    expect(undo).toEqual([field("Todo", "name", "title")]);
    expect(composeRestoreShapeRenames([undo])).toEqual([field("Todo", "title", "name")]);
  });

  it("composes a chain back to its first name", () => {
    expect(
      composeRestoreShapeRenames([[field("Todo", "b", "c")], undefined, [field("Todo", "a", "b")]]),
    ).toEqual([field("Todo", "c", "a")]);
  });

  it("carries entity names through field renames and composes a swap", () => {
    expect(
      composeRestoreShapeRenames([
        [field("Task", "x", "y"), field("Task", "y", "x")],
        [{ kind: "entity", from: "Todo", to: "Task" }, field("Task", "title", "name")],
      ]),
    ).toEqual([
      { kind: "entity", from: "Task", to: "Todo" },
      field("Todo", "name", "title"),
      field("Todo", "x", "y"),
      field("Todo", "y", "x"),
    ]);
  });

  it("composes nothing for a name a later record took over", () => {
    // r2 renames a to b; r3 renames another field c to a. Back to r1: b goes back to a, and a's
    // current holder (realized c's) goes back to c; neither collides.
    expect(composeRestoreShapeRenames([[field("T", "c", "a")], [field("T", "a", "b")]])).toEqual([
      field("T", "a", "c"),
      field("T", "b", "a"),
    ]);
  });
});
