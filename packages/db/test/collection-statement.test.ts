import {
  collectionStatementFromDescriptorsV1,
  type EntityStatement,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import {
  collectionStatementFromNode,
  isEntityDecl,
  normalizeProjectModules,
} from "@karst/nf-transform";
import { describe, expect, test } from "vitest";

import { collection } from "../src/collection-authoring";

type Fields = Readonly<Record<string, unknown>>;
type Options = { readonly title?: unknown; readonly access?: unknown };

/** `collection()` as a program without the project's generated registry calls it. */
const declare = collection as unknown as (
  name: string,
  fields: Fields,
  options?: Options,
) => {
  readonly name: string;
  readonly fields: Fields;
  readonly title?: string;
  readonly access?: unknown;
};

function decodeRuntime(name: string, fields: Fields, options?: Options) {
  const declaration = declare(name, fields, options);
  return collectionStatementFromDescriptorsV1(
    declaration.name,
    declaration.fields,
    declaration.title,
    declaration.access,
  );
}

function runtimeStatement(name: string, fields: Fields, options?: Options) {
  const decoded = decodeRuntime(name, fields, options);
  if (!decoded.ok) throw new Error(decoded.refusal.message);
  return decoded.statement;
}

async function normalize(declaration: string) {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/main.ts",
        source: `import { collection } from "karst/db";\nexport const Declared = ${declaration};`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  return project.files[0]!.nf.children.find(isEntityDecl)!;
}

async function nfStatement(declaration: string): Promise<EntityStatement> {
  return collectionStatementFromNode(await normalize(declaration))!;
}

/** Key order is part of the statement: both paths must produce one byte form. */
function expectSameStatement(runtime: EntityStatement, nf: EntityStatement): void {
  expect(runtime).toEqual(nf);
  expect(JSON.stringify(runtime)).toBe(JSON.stringify(nf));
}

/** The source of a declaration whose fields are plain JSON. */
const sourceOf = (name: string, fields: Fields, title?: string) =>
  `collection(${JSON.stringify(name)}, ${JSON.stringify(fields)}${
    title === undefined ? "" : `, { title: ${JSON.stringify(title)} }`
  })`;

describe("runtime collection() values decode to the NF path's statement", () => {
  const kinds: readonly (readonly [string, Fields, string?])[] = [
    ["text", { label: { type: "text" } }],
    ["required text with a default", { label: { type: "text", required: true, default: "x" } }],
    ["number", { amount: { type: "number", default: -1.5 } }],
    ["number with decimals", { price: { type: "number", required: true, decimals: 2 } }],
    ["boolean", { done: { type: "boolean", required: true, default: false } }],
    ["date", { due: { type: "date", default: -86400000 } }],
    ["unique", { slug: { type: "text", unique: true } }],
    ["enum", { status: { type: "enum", values: ["todo", "done"], default: "todo" } }],
    [
      "enum with colors",
      {
        status: {
          type: "enum",
          values: ["todo", "doing", "done"],
          colors: { todo: "blue", done: "green" },
        },
      },
    ],
    ["blob", { photo: { type: "blob", unique: true } }],
    ["json", { doc: { type: "json" } }],
    ["json default", { doc: { type: "json", default: { a: [1, { b: null }], c: "d" } } }],
    ["json null default", { doc: { type: "json", default: null } }],
    ["relationship", { owner: { type: "relationship", collection: "users" } }],
    [
      "required unique relationship",
      { owner: { type: "relationship", collection: "users", required: true, unique: true } },
    ],
    ["join", { notes: { type: "join", collection: "notes", on: "task" } }],
    ["to-one join", { note: { type: "join", collection: "notes", on: "task", hasMany: false } }],
    ["title", { label: { type: "text" }, rank: { type: "number" } }, "rank"],
    [
      "authored field order",
      {
        zebra: { type: "text" },
        owner: { type: "relationship", collection: "users" },
        apple: { type: "number" },
        notes: { type: "join", collection: "notes", on: "task" },
        mango: { type: "boolean" },
        peer: { type: "relationship", collection: "users" },
      },
    ],
  ];

  test.each(kinds.map(([label, fields, title]) => ({ label, fields, title })))(
    "$label",
    async ({ fields, title }) => {
      expectSameStatement(
        runtimeStatement("tasks", fields, title === undefined ? undefined : { title }),
        await nfStatement(sourceOf("tasks", fields, title)),
      );
    },
  );

  test("a runtime key order that differs from the literal's yields the same statement", async () => {
    const nf = await nfStatement(`collection("tasks", {
      status: { type: "enum", values: ["todo", "done"], colors: { done: "green", todo: "blue" } },
      doc: { type: "json", default: { a: 1, b: { c: 2, d: [{ e: 3, f: 4 }] } } },
    })`);
    expectSameStatement(
      runtimeStatement("tasks", {
        status: { colors: { todo: "blue", done: "green" }, values: ["todo", "done"], type: "enum" },
        doc: { default: { b: { d: [{ f: 4, e: 3 }], c: 2 }, a: 1 }, type: "json" },
      }),
      nf,
    );
  });

  test("a JSON default's keys take one fixed order, whatever the authored order", () => {
    const statement = runtimeStatement("tasks", {
      doc: { type: "json", default: { a: 2, B: 1, "9": 4, "10": 3 } },
    });
    expect(JSON.stringify(statement.fields.doc!.default)).toBe('{"9":4,"10":3,"B":1,"a":2}');
  });

  test("explicit defaults decode like their omission on both paths", async () => {
    const omitted = await nfStatement(`collection("tasks", {
      label: { type: "text" },
      status: { type: "enum", values: ["todo", "done"] },
      owner: { type: "relationship", collection: "users" },
      notes: { type: "join", collection: "notes", on: "task" },
    })`);
    const explicit = {
      label: { type: "text", required: false, unique: false },
      status: { type: "enum", values: ["todo", "done"], required: false, colors: {} },
      owner: { type: "relationship", collection: "users", required: false, unique: false },
      notes: { type: "join", collection: "notes", on: "task", hasMany: true },
    };
    expectSameStatement(runtimeStatement("tasks", explicit), omitted);
    expectSameStatement(await nfStatement(sourceOf("tasks", explicit)), omitted);
    const status = runtimeStatement("tasks", explicit).fields.status!.type;
    expect(status).not.toHaveProperty("colors");
  });

  test("an empty colors map is erased from a declaration that skips canonicalization", () => {
    // Admission and template fill read a declaration before canonicalizing it.
    const decoded = collectionStatementFromDescriptorsV1(
      "tasks",
      { status: { type: "enum", values: ["todo"], colors: {} } },
      undefined,
    );
    expect(decoded).toEqual({
      ok: true,
      statement: {
        stmt: "entity",
        name: "tasks",
        relations: {},
        fields: { status: { type: { kind: "enum", values: ["todo"] }, optional: true } },
      },
    });
  });

  test("a member holding undefined is absent", async () => {
    expectSameStatement(
      runtimeStatement(
        "tasks",
        {
          label: { type: "text", required: undefined, unique: undefined, default: undefined },
          status: { type: "enum", values: ["todo"], colors: undefined },
          notes: { type: "join", collection: "notes", on: "task", hasMany: undefined },
        },
        { title: undefined },
      ),
      await nfStatement(`collection("tasks", {
        label: { type: "text" },
        status: { type: "enum", values: ["todo"] },
        notes: { type: "join", collection: "notes", on: "task" },
      })`),
    );
  });

  test("a __proto__ data key in a JSON default stays an own key", async () => {
    const own = JSON.parse('{"__proto__":{"saved":true},"constructor":"own"}') as unknown;
    expectSameStatement(
      runtimeStatement("tasks", { doc: { type: "json", default: own } }),
      await nfStatement(
        `collection("tasks", { doc: { type: "json", default: { ["__proto__"]: { saved: true }, constructor: "own" } } })`,
      ),
    );
  });

  test("the statement shares nothing with the declaration", () => {
    const values = ["todo", "done"];
    const colors: Record<string, string> = { todo: "blue" };
    const fallback = { items: [1] };
    const statement = runtimeStatement("tasks", {
      status: { type: "enum", values, colors },
      doc: { type: "json", default: fallback },
    });
    values.push("late");
    colors.done = "red";
    fallback.items.push(2);
    expect(statement.fields.status!.type).toEqual({
      kind: "enum",
      values: ["todo", "done"],
      colors: { todo: "blue" },
    });
    expect(statement.fields.doc!.default).toEqual({ items: [1] });
  });
});

describe("refusals match the NF path's", () => {
  const refusals: readonly (readonly [string, Fields, string?])[] = [
    ["unknown kind", { label: { type: "string" } }],
    ["unsupported option", { label: { type: "text", hook: true } }],
    ["non-boolean flag", { label: { type: "text", required: "yes" } }],
    ["reserved name", { id: { type: "text" } }],
    ["invalid name", { "due date": { type: "text" } }],
    ["relationship ending in Id", { ownerId: { type: "relationship", collection: "users" } }],
    ["empty target", { owner: { type: "relationship", collection: "" } }],
    ["invalid enum values", { status: { type: "enum", values: [] } }],
    ["invalid default", { amount: { type: "number", default: "1" } }],
    ["fractional decimals", { price: { type: "number", decimals: 1.5 } }],
    ["decimals past the most", { price: { type: "number", decimals: 11 } }],
    ["decimals on text", { label: { type: "text", decimals: 2 } }],
    ["required null JSON default", { doc: { type: "json", required: true, default: null } }],
    ["JSON default with NUL", { doc: { type: "json", default: "\u0000" } }],
    [
      "generated field collision",
      { owner: { type: "relationship", collection: "users" }, ownerId: { type: "text" } },
    ],
    [
      "unlisted enum color",
      { status: { type: "enum", values: ["todo"], colors: { done: "red" } } },
    ],
    ["unknown enum hue", { status: { type: "enum", values: ["todo"], colors: { todo: "cyan" } } }],
    ["unknown title", { label: { type: "text" } }, "missing"],
    ["stored key as title", { owner: { type: "relationship", collection: "users" } }, "ownerId"],
    ["relationship title", { owner: { type: "relationship", collection: "users" } }, "owner"],
    ["json title", { doc: { type: "json" } }, "doc"],
    ["blob title", { photo: { type: "blob" } }, "photo"],
  ];

  test.each(refusals.map(([label, fields, title]) => ({ label, fields, title })))(
    "$label",
    async ({ fields, title }) => {
      const decoded = decodeRuntime("tasks", fields, title === undefined ? undefined : { title });
      expect(decoded.ok).toBe(false);
      if (decoded.ok) return;
      const { code, message, repair } = decoded.refusal;
      await expect(normalize(sourceOf("tasks", fields, title))).rejects.toMatchObject({
        code,
        detail: message,
        repair,
      });
    },
  );

  test("an empty name refuses on both paths", async () => {
    const decoded = collectionStatementFromDescriptorsV1("", {}, undefined);
    expect(decoded.ok).toBe(false);
    if (decoded.ok) return;
    const { code, message, repair } = decoded.refusal;
    expect(code).toBe("KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE");
    await expect(normalize(`collection("", {})`)).rejects.toMatchObject({
      code,
      detail: message,
      repair,
    });
  });

  test("a colliding relationship's repair names its generated column", () => {
    expect(
      decodeRuntime("tasks", {
        owner: { type: "relationship", collection: "users" },
        ownerId: { type: "text" },
      }),
    ).toMatchObject({
      ok: false,
      refusal: {
        code: "KST_COLLECTION_DECLARATIONS_INVALID",
        repair: {
          id: "fix-collection-decl",
          params: {
            reason: "generated-field-collision",
            collection: "tasks",
            field: "owner",
            target: "ownerId",
          },
        },
      },
    });
  });
});

describe("access decodes alike on both paths", () => {
  const fields = { ownerId: { type: "text" }, amount: { type: "number" } };

  test("a rule yields one statement, whatever the authored key order", async () => {
    const access = {
      write: "owner",
      ownerField: "ownerId",
      read: { any: [{ role: "a" }, { equals: "$userId", field: "ownerId" }] },
    };
    const runtime = runtimeStatement("invoice", fields, { title: "ownerId", access });
    expectSameStatement(
      runtime,
      await nfStatement(
        `collection("invoice", ${JSON.stringify(fields)}, { title: "ownerId", access: ${JSON.stringify(access)} })`,
      ),
    );
    expect(Object.keys(runtime.access!)).toEqual(["ownerField", "read", "write"]);
    expect(Object.isFrozen(runtime.access)).toBe(true);
    expect(runtime.access).not.toBe(access);
  });

  test("a value the rule form refuses refuses alike", async () => {
    const decoded = decodeRuntime("invoice", fields, {
      access: { read: { field: "amount", equals: "$userId" } },
    });
    const params = { reason: "field-not-text", collection: "invoice", path: "read.field" };
    expect(decoded).toMatchObject({
      ok: false,
      refusal: {
        code: "KST_COLLECTION_ACCESS_INVALID",
        repair: { id: "fix-collection-access", params },
      },
    });
    await expect(
      nfStatement(
        `collection("invoice", ${JSON.stringify(fields)}, { access: { read: { field: "amount", equals: "$userId" } } })`,
      ),
    ).rejects.toMatchObject({
      code: "KST_COLLECTION_ACCESS_INVALID",
      repair: { id: "fix-collection-access", params },
    });
  });

  test.each([
    ["a function", () => true],
    ["undefined inside", { read: undefined }],
    ["a string with NUL", { read: { role: "a\u0000" } }],
    ["a date", { read: { field: "amount", equals: new Date(0) } }],
  ])("a runtime access holding %s is non-literal", (_name, access) => {
    expect(decodeRuntime("invoice", fields, { access })).toMatchObject({
      ok: false,
      refusal: {
        code: "KST_COLLECTION_ACCESS_INVALID",
        repair: { params: { reason: "non-literal", collection: "invoice" } },
      },
    });
  });
});

describe("a runtime value that is not JSON refuses", () => {
  class Descriptor {
    readonly type = "text";
  }
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  const accessor = {
    type: "enum",
    get values() {
      return ["todo"];
    },
  };
  const inherited = Object.create({ type: "text" }) as object;
  const symbolKey = { type: "text", [Symbol("hidden")]: 1 };
  const hidden = Object.defineProperty({ type: "text" }, "required", {
    value: true,
    enumerable: false,
  });
  const extraArrayMember = Object.assign(["todo"], { extra: 1 });
  // oxlint-disable-next-line no-sparse-arrays -- the hole is the case under test
  const hole = ["todo", , "done"];
  const nested = (depth: number): unknown => (depth === 0 ? 0 : [nested(depth - 1)]);

  test.each<readonly [string, Fields]>([
    ["a class instance as a descriptor", { label: new Descriptor() }],
    ["a Date as a descriptor", { label: new Date(0) }],
    ["a descriptor inheriting its type", { label: inherited }],
    ["a descriptor with an accessor", { status: accessor }],
    ["a descriptor with a symbol key", { label: symbolKey }],
    ["a descriptor with a non-enumerable member", { label: hidden }],
    ["an undefined descriptor", { label: undefined }],
    ["a null descriptor", { label: null }],
    ["an array descriptor", { label: [] }],
    ["a function as a member", { label: { type: "text", default: () => "x" } }],
    ["a bigint as a member", { amount: { type: "number", default: 1n } }],
    ["a symbol as a member", { label: { type: "text", default: Symbol("x") } }],
    ["a Date as a date default", { due: { type: "date", default: new Date(0) } }],
    ["NaN as a default", { amount: { type: "number", default: Number.NaN } }],
    ["Infinity as a default", { amount: { type: "number", default: Infinity } }],
    ["NaN as a flag", { label: { type: "text", required: Number.NaN } }],
    ["a Map as colors", { status: { type: "enum", values: ["todo"], colors: new Map() } }],
    [
      "a class instance as colors",
      { status: { type: "enum", values: ["todo"], colors: new Descriptor() } },
    ],
    [
      "an undefined color",
      { status: { type: "enum", values: ["todo"], colors: { todo: undefined } } },
    ],
    ["a hole in enum values", { status: { type: "enum", values: hole } }],
    [
      "an extra array member in enum values",
      { status: { type: "enum", values: extraArrayMember } },
    ],
    ["a set as enum values", { status: { type: "enum", values: new Set(["todo"]) } }],
    ["a Date in a JSON default", { doc: { type: "json", default: { at: new Date(0) } } }],
    ["undefined in a JSON default", { doc: { type: "json", default: { value: undefined } } }],
    ["undefined in a JSON array default", { doc: { type: "json", default: [undefined] } }],
    ["NaN in a JSON default", { doc: { type: "json", default: [Number.NaN] } }],
    ["a function in a JSON default", { doc: { type: "json", default: { fn: () => 1 } } }],
    ["a cycle in a JSON default", { doc: { type: "json", default: cycle } }],
    ["-0 in a JSON default", { doc: { type: "json", default: -0 } }],
    ["a JSON default past the nesting limit", { doc: { type: "json", default: nested(65) } }],
  ])("%s", (_label, fields) => {
    expect(decodeRuntime("tasks", fields)).toMatchObject({
      ok: false,
      refusal: {
        code: expect.stringMatching(
          /^(?:KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE|KST_COLLECTION_DECLARATIONS_INVALID)$/u,
        ) as unknown,
        message: expect.any(String) as unknown,
        repair: { id: expect.any(String) as unknown },
      },
    });
  });

  test("a fields map that is not a plain object refuses", () => {
    for (const fields of [
      new Map(),
      [],
      undefined,
      Object.create({ label: { type: "text" } }),
    ] as unknown as Fields[]) {
      expect(collectionStatementFromDescriptorsV1("tasks", fields, undefined)).toMatchObject({
        ok: false,
        refusal: { code: "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE" },
      });
    }
  });

  test("a name or title that is not a string refuses", () => {
    expect(
      collectionStatementFromDescriptorsV1(1 as unknown as string, {}, undefined),
    ).toMatchObject({
      ok: false,
      refusal: { code: "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE" },
    });
    // Property lookup would coerce ["label"] to "label" and admit it.
    expect(decodeRuntime("tasks", { label: { type: "text" } }, { title: ["label"] })).toMatchObject(
      {
        ok: false,
        refusal: {
          code: "KST_COLLECTION_DECLARATIONS_INVALID",
          repair: { params: { reason: "non-literal-title", collection: "tasks" } },
        },
      },
    );
  });

  test("a number the literal grammar accepts keeps its value", async () => {
    // -0 is a finite number, so a number field's default admits it on both paths.
    const runtime = runtimeStatement("tasks", { amount: { type: "number", default: -0 } });
    expect(runtime.fields.amount!.default).toBe(-0);
    expect(
      (await nfStatement(`collection("tasks", { amount: { type: "number", default: -0 } })`)).fields
        .amount!.default,
    ).toBe(-0);
  });
});
