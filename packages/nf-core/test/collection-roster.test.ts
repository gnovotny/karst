import { describe, expect, test } from "vitest";
import { TAG_HUES } from "@karst/catalog/tag-palette";
import {
  collectionAccessRefusalV1,
  collectionAccessRolesV1,
  collectionAccessUnlistedRolesV1,
  CollectionAccessError,
  collectionFieldRefusalV1,
  collectionStatementFromDescriptorsV1,
  ENUM_COLOR_HUES,
  enumValueColorsV1,
  validateCollectionRoster,
  type EntityStatement,
} from "../src/index";

const users: EntityStatement = {
  stmt: "entity",
  name: "users",
  fields: {},
  relations: {
    tasks: {
      kind: "join",
      target: "tasks",
      on: "owner",
      sourceField: "id",
      targetField: "ownerId",
      hasMany: true,
    },
  },
};
const tasks: EntityStatement = {
  stmt: "entity",
  name: "tasks",
  fields: {
    ownerId: { type: { kind: "reference", entity: "users" } },
  },
  relations: {
    owner: {
      kind: "relationship",
      target: "users",
      sourceField: "ownerId",
      targetField: "id",
      required: true,
      unique: false,
    },
  },
};

describe("complete collection roster", () => {
  test("resolves private and mutual declarations by literal name", () => {
    const roster = validateCollectionRoster([tasks, users]);
    expect([...roster.keys()]).toEqual(["tasks", "users"]);
  });

  test.each([
    [[tasks, tasks], "duplicate-collection"],
    [[tasks], "missing-target"],
    [
      [{ ...users, relations: { tasks: { ...users.relations!.tasks!, on: "reviewer" } } }, tasks],
      "invalid-join-source",
    ],
    [
      [{ ...users, relations: { tasks: { ...users.relations!.tasks!, hasMany: false } } }, tasks],
      "nonunique-reverse-one",
    ],
  ] as const)("refuses %s as %s", (statements, reason) => {
    expect(() => validateCollectionRoster(statements)).toThrowError(
      expect.objectContaining({
        code: "KST_COLLECTION_DECLARATIONS_INVALID",
        repair: expect.objectContaining({
          id: "fix-collection-decl",
          params: expect.objectContaining({ reason }),
        }),
      }),
    );
  });

  test("refuses a virtual join whose name overlaps a stored field", () => {
    const conflicting: EntityStatement = {
      ...users,
      fields: { tasks: { type: { kind: "string" } } },
    };
    expect(() => validateCollectionRoster([conflicting, tasks])).toThrowError(
      expect.objectContaining({
        code: "KST_COLLECTION_DECLARATIONS_INVALID",
        repair: {
          id: "fix-collection-decl",
          params: {
            reason: "generated-field-collision",
            collection: "users",
            field: "tasks",
            target: "tasks",
          },
        },
      }),
    );
  });
});

/** The hues of `enumValueColorsV1`, which lists `{ value, color }` in value order. */
const huesOf = (values: readonly string[], declared?: Readonly<Record<string, string>>) => {
  const colors = enumValueColorsV1(values, declared);
  expect(colors.map((entry) => entry.value)).toEqual(values);
  return colors.map((entry) => entry.color);
};

describe("an access rule's roles", () => {
  const ruled = (access: unknown) =>
    ({
      stmt: "entity",
      name: "invoice",
      fields: { status: { type: { kind: "string" } } },
      access,
    }) as unknown as EntityStatement;
  const access = {
    read: {
      any: [{ role: "accountant" }, { all: [{ role: ["staff", "admin"] }, "authenticated"] }],
    },
    create: { role: "author" },
    fields: { status: { update: { any: [{ role: "auditor" }] } } },
  };

  test("are found wherever a rule or a field rule names one, and located", () => {
    expect(collectionAccessRefusalV1(ruled(access))).toBeUndefined();
    expect(collectionAccessRolesV1(ruled(access))).toEqual([
      { role: "accountant", path: "read.any.0.role" },
      { role: "staff", path: "read.any.1.all.0.role.0" },
      { role: "admin", path: "read.any.1.all.0.role.1" },
      { role: "author", path: "create.role" },
      { role: "auditor", path: "fields.status.update.any.0.role" },
    ]);
    expect(collectionAccessRolesV1({ ...users })).toEqual([]);
  });

  test("outside auth.roles are unlisted, and a platform role needs no listing", () => {
    const unlisted = (statement: EntityStatement, roles: readonly string[]) =>
      collectionAccessUnlistedRolesV1(statement, roles).map(({ path }) => path);
    expect(unlisted(ruled(access), [])).toEqual([
      "read.any.0.role",
      "read.any.1.all.0.role.0",
      "fields.status.update.any.0.role",
    ]);
    expect(unlisted(ruled(access), ["accountant", "staff"])).toEqual([
      "fields.status.update.any.0.role",
    ]);
    expect(unlisted(ruled(access), ["accountant", "staff", "auditor"])).toEqual([]);
    expect(unlisted(ruled({ read: { role: ["author", "admin"] } }), [])).toEqual([]);
    expect(unlisted(users, [])).toEqual([]);
  });
});

describe("an access rule naming and or or", () => {
  const ruled = (fields: Readonly<Record<string, unknown>>, access: unknown) =>
    ({
      stmt: "entity",
      name: "invoice",
      fields,
      relations: {
        or: { kind: "relationship", target: "team", sourceField: "orId", targetField: "id" },
      },
      access,
    }) as unknown as EntityStatement;
  const text = { type: { kind: "string" }, optional: true };

  test.each([
    ["a rule's field", { read: { field: "or", equals: "a" } }, "read.field"],
    [
      "a nested rule's field",
      { read: { any: [{ field: "and", equals: "a" }] } },
      "read.any.0.field",
    ],
    ["a path hop", { read: { path: "or.user", contains: "$userId" } }, "read.path"],
    ["a path's last segment", { read: { path: "and", contains: "$userId" } }, "read.path"],
    ["ownerField", { ownerField: "or", read: "owner" }, "ownerField"],
  ])("%s refuses unknown-field", (_name, access, path) => {
    expect(collectionAccessRefusalV1(ruled({ or: text, and: text }, access))).toEqual({
      reason: "unknown-field",
      path,
    });
  });

  test("the repair says why, and a field rule's key is unaffected", () => {
    const refusal = { reason: "unknown-field", path: "read.field" } as const;
    expect(new CollectionAccessError("invoice", refusal).message).toContain("called and or or");
    expect(
      collectionAccessRefusalV1(
        ruled({ or: text }, { fields: { or: { write: "none" } }, read: "public" }),
      ),
    ).toBeUndefined();
  });
});

describe("enum value colors", () => {
  test("the enum colors are the catalog tag palette, in order", () => {
    expect(ENUM_COLOR_HUES).toEqual(TAG_HUES);
  });

  test("values without declared colors take palette hues by position", () => {
    expect(enumValueColorsV1(["todo", "doing", "done"])).toEqual([
      { value: "todo", color: "blue" },
      { value: "doing", color: "green" },
      { value: "done", color: "amber" },
    ]);
  });

  test("a declared color wins, and positions skip the hues the field declares", () => {
    expect(
      huesOf(["todo", "doing", "done", "dropped"], { done: "green", dropped: "blue" }),
    ).toEqual(["amber", "purple", "green", "blue"]);
  });

  test("hues repeat from the first past the last", () => {
    const values = Array.from({ length: TAG_HUES.length + 2 }, (_, index) => `v${index}`);
    expect(huesOf(values)).toEqual([...TAG_HUES, TAG_HUES[0], TAG_HUES[1]]);
    // With some hues declared, the remaining hues repeat.
    expect(huesOf(values, { v0: "blue" })).toEqual([
      "blue",
      ...TAG_HUES.slice(1),
      TAG_HUES[1],
      TAG_HUES[2],
    ]);
  });

  test("with every hue declared, undeclared values repeat the whole palette", () => {
    const declared = Object.fromEntries(TAG_HUES.map((hue, index) => [`d${index}`, hue]));
    expect(huesOf([...Object.keys(declared), "extra"], declared).at(-1)).toBe(TAG_HUES[0]);
  });
});

describe("number decimals", () => {
  const siblings = new Set(["price"]);
  test("a whole number from 0 to 10 is admitted on a number field", () => {
    for (const decimals of [0, 2, 10])
      expect(
        collectionFieldRefusalV1("price", { type: "number", decimals }, siblings),
      ).toBeUndefined();
  });
  test("another value refuses at decimals with the form to send", () => {
    for (const decimals of [1.5, -1, 11, "2"])
      expect(collectionFieldRefusalV1("price", { type: "number", decimals }, siblings)).toEqual({
        reason: "invalid-member",
        member: "decimals",
        message:
          'field "price".decimals must be a whole number from 0 to 10, the digits shown after the decimal point, such as decimals: 2 to show 5.2 as 5.20',
      });
  });
  test("another kind does not take decimals", () => {
    expect(
      collectionFieldRefusalV1("label", { type: "text", decimals: 2 }, siblings)?.message,
    ).toBe(
      'field "label" has unsupported option "decimals"; remove "decimals": a text field takes only name, type, required, unique and default',
    );
  });
});

describe("a multiple enum", () => {
  const values = ["Ana", "Ben", "Chloe"];
  const siblings = new Set(["sharedBy", "settled", "note"]);
  const refusal = (descriptor: Record<string, unknown>) =>
    collectionFieldRefusalV1("sharedBy", descriptor as never, siblings);

  test("decodes to the enum-set kind, its default in values order", () => {
    const decoded = collectionStatementFromDescriptorsV1(
      "expenses",
      {
        sharedBy: {
          type: "enum",
          values,
          multiple: true,
          required: true,
          default: ["Chloe", "Ana"],
          colors: { Ben: "teal" },
        },
      },
      undefined,
    );
    expect(decoded.ok && decoded.statement.fields.sharedBy).toEqual({
      type: { kind: "enum-set", values, colors: { Ben: "teal" } },
      default: ["Ana", "Chloe"],
    });
  });

  test("multiple is true or absent, and only on an enum", () => {
    expect(refusal({ type: "enum", values, multiple: false })).toMatchObject({
      reason: "invalid-member",
      member: "multiple",
    });
    expect(refusal({ type: "text", multiple: true })).toEqual({
      reason: "invalid-member",
      member: "multiple",
      message: 'field "sharedBy".multiple applies only to an enum field; remove "multiple"',
    });
  });

  test("a multiple enum is not unique", () => {
    expect(refusal({ type: "enum", values, multiple: true, unique: true })).toMatchObject({
      reason: "invalid-member",
      member: "unique",
    });
  });

  test("a default is a non-empty array of listed values, each once", () => {
    expect(refusal({ type: "enum", values, multiple: true, default: ["Ben"] })).toBeUndefined();
    for (const fallback of ["Ana", [], ["Ana", "Ana"], ["Dev"], [1]])
      expect(refusal({ type: "enum", values, multiple: true, default: fallback })).toEqual({
        reason: "invalid-default",
        member: "default",
        message:
          'field "sharedBy".default does not fit a multiple enum: a multiple enum default is a non-empty array of its values, each once; its values: "Ana", "Ben", "Chloe"',
      });
  });

  test("a multiple enum is no stamp's watched field", () => {
    const descriptors = {
      sharedBy: { type: "enum", values, multiple: true },
      settled: { type: "date", stampWhen: { sharedBy: "Ana" } },
    } as const;
    expect(
      collectionFieldRefusalV1("settled", descriptors.settled, siblings, undefined, descriptors),
    ).toMatchObject({ reason: "invalid-stamp", member: "stampWhen" });
  });

  test("a multiple enum is no title and fits no access literal", () => {
    const fields = { sharedBy: { type: "enum", values, multiple: true }, note: { type: "text" } };
    const titled = collectionStatementFromDescriptorsV1("expenses", fields, "sharedBy");
    expect(titled.ok ? undefined : titled.refusal.message).toContain(
      'title "sharedBy" must name a text, number, boolean, date or enum field; use "note"',
    );
    const ruled = collectionStatementFromDescriptorsV1("expenses", fields, undefined, {
      read: { field: "sharedBy", equals: "Ana" },
    });
    expect(ruled.ok ? undefined : ruled.refusal.message).toContain("literal-type-mismatch");
  });
});
