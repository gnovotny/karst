import { describe, expect, test } from "vitest";
import { collectionFieldRefusalV1, validateCollectionRoster, type JsonValue } from "@karst/nf-core";
import {
  entityStatementFromNorm,
  isEntityDecl,
  normalizeProjectModules,
  printModuleDeclaration,
  printProject,
  printTopLevelDecl,
} from "../src/index";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const fields = `{
  title: { type: "text", required: true },
  status: { type: "enum", values: ["open", "done"], default: "open" },
  owner: { type: "relationship", collection: "users", required: true },
  comments: { type: "join", collection: "comments", on: "task", hasMany: false },
}`;

async function normalize(source: string) {
  return normalizeProjectModules([{ path: "app/main.ts", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
}

describe("canonical collection declarations", () => {
  test("JSON literal defaults survive canonical source and complete entity extraction", async () => {
    const project = await normalize(`import { collection } from "karst/db";
const Orders = collection("orders", {
  lines: { type: "json", required: true, default: [] },
  details: { type: "json", required: true, default: { flags: [false, "", null, -2.5], constructor: "own", ["__proto__"]: { saved: true } } },
  optional: { type: "json", default: null },
});`);
    const statement = entityStatementFromNorm(project.files[0]!.nf.children.find(isEntityDecl)!);
    expect(statement?.fields.lines?.default).toEqual([]);
    expect(statement?.fields.details?.default).toEqual(
      JSON.parse('{"flags":[false,"",null,-2.5],"constructor":"own","__proto__":{"saved":true}}'),
    );
    expect(statement?.fields.optional?.default).toBeNull();
    const printed = printProject(project)[0]!.text;
    expect((await normalize(printed)).files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(
      entityStatementFromNorm((await normalize(printed)).files[0]!.nf.children.find(isEntityDecl)!),
    ).toEqual(statement);
  });

  test.each([
    "null",
    "undefined",
    "NaN",
    "-0",
    "[undefined]",
    "[, 1]",
    "{ value: undefined }",
    "{ value: () => 1 }",
    "{ ...{} }",
    "{ get value() { return 1; } }",
    "{ __proto__: {} }",
    '"\\u0000"',
    '"\\ud800"',
  ])("refuses nonliteral, lossy or required-null JSON default: %s", async (value) => {
    await expect(
      normalize(`import { collection } from "karst/db";
const Orders = collection("orders", { lines: { type: "json", required: true, default: ${value} } });`),
    ).rejects.toMatchObject(
      value === "[, 1]" || value === "{ get value() { return 1; } }"
        ? { code: "KST_UNSUPPORTED_SOURCE_FORM", repair: { id: "fix-parse-error" } }
        : {
            code: "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
            repair: { id: "restructure-for-statement-lane" },
          },
    );
  });

  test("JSON document fields preserve their declaration and canonical identity", async () => {
    const project = await normalize(`import { collection } from "karst/db";
export const Orders = collection("orders", { lines: { type: "json", required: true } });`);
    const declaration = project.files[0]!.nf.children.find(isEntityDecl)!;
    expect(entityStatementFromNorm(declaration)?.fields.lines).toEqual({ type: { kind: "json" } });
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain('type: "json"');
    expect((await normalize(printed)).files[0]!.nf.id).toBe(project.files[0]!.nf.id);
  });

  test("applies the existing JSON nesting limit to literal defaults", async () => {
    const source = (depth: number) => `import { collection } from "karst/db";
const Orders = collection("orders", { lines: { type: "json", required: true, default: ${"[".repeat(depth)}0${"]".repeat(depth)} } });`;
    await normalize(source(64));
    await expect(normalize(source(65))).rejects.toMatchObject({
      code: "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
      repair: { id: "restructure-for-statement-lane" },
    });
  });

  test("standalone declarations preserve literal identity, descriptor canonicalization and statement extraction", async () => {
    const project = await normalize(`import { collection as define } from "karst/db";
define("todos", { title: { type: "text", required: true },
  done: { type: "boolean", required: true, default: false, unique: false } });`);
    const declaration = project.files[0]!.nf.children.find(isEntityDecl)!;
    expect(declaration.kind).toBe("ExprStmt");
    expect(entityStatementFromNorm(declaration)).toEqual({
      stmt: "entity",
      name: "todos",
      relations: {},
      fields: {
        title: { type: { kind: "string" } },
        done: { type: { kind: "boolean" }, default: false },
      },
    });
    const printed = printProject(project)[0]!.text;
    // The authored marker import is an NF node: the declaration prints under its local.
    expect(printed).toContain('define("todos",');
    expect(printed).not.toContain("unique: false");
    const reparsed = await normalize(printed);
    expect(reparsed.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    // The printed alias preserves the authored collection binding.
    expect(entityStatementFromNorm(reparsed.files[0]!.nf.children.find(isEntityDecl)!)).toEqual(
      entityStatementFromNorm(declaration),
    );
    const namespaced = await normalize(`import * as db from "karst/db";
db.collection("todos", { title: { type: "text", required: true },
  done: { type: "boolean", required: true, default: false } });`);
    // The import statements differ, so the modules differ; the declarations do not.
    expect(namespaced.files[0]!.nf.id).not.toBe(project.files[0]!.nf.id);
    expect(namespaced.files[0]!.nf.children.find(isEntityDecl)!.id).toBe(declaration.id);
  });

  test.each([
    `collection(name, {})`,
    `collection("tasks", descriptors)`,
    `if (true) collection("tasks", {});`,
    `function hidden() { collection("tasks", {}); }`,
    `const wrapped = [collection("tasks", {})];`,
    `collection("tasks", { title: { type: "text", required: "yes" } });`,
  ])("standalone declarations retain literal and top-level admission: %s", async (statement) => {
    await expect(
      normalize(`import { collection } from "karst/db";\n${statement}`),
    ).rejects.toMatchObject({
      code: "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
      repair: { id: "restructure-for-statement-lane" },
    });
  });

  test.each([
    `<button onClick={collection("tasks", {})} />`,
    `<div use={focus} onClick={collection("tasks", {})} />`,
  ])("a collection() call in a JSX attribute refuses where it is lowered: %s", async (element) => {
    await expect(
      normalizeProjectModules(
        [
          {
            path: "app/App.tsx",
            source: `import { collection } from "karst/db";\nconst focus = () => {};\nexport function App() { return ${element}; }`,
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).rejects.toMatchObject({
      code: "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
      message: expect.stringContaining("collection() requires a top-level declaration"),
      repair: { id: "restructure-for-statement-lane" },
    });
  });

  test("named alias and namespace imports share declaration identity and exact collection identity", async () => {
    const named = await normalize(
      `import { collection as define } from "karst/db";\n` +
        `export const Work = define("tasks", ${fields});`,
    );
    const namespaced = await normalize(
      `import * as db from "karst/db";\n` +
        `export const Work = db.collection("tasks", ${fields});`,
    );
    expect(namespaced.files[0]!.nf.children.find(isEntityDecl)!.id).toBe(
      named.files[0]!.nf.children.find(isEntityDecl)!.id,
    );
    const node = named.files[0]!.nf.children.find(isEntityDecl)!;
    expect(entityStatementFromNorm(node)).toEqual({
      stmt: "entity",
      name: "tasks",
      fields: {
        title: { type: { kind: "string" } },
        status: {
          type: { kind: "enum", values: ["open", "done"] },
          optional: true,
          default: "open",
        },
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
        comments: {
          kind: "join",
          target: "comments",
          on: "task",
          sourceField: "id",
          targetField: "taskId",
          hasMany: false,
        },
      },
    });
    const printed = printProject(named)[0]!.text;
    expect(printed).toContain('import { collection as define } from "karst/db";');
    expect(printed).toContain('export const Work = define("tasks",');
    expect((await normalize(printed)).files[0]!.nf.id).toBe(named.files[0]!.nf.id);
    const namespacedPrint = printProject(namespaced)[0]!.text;
    expect(namespacedPrint).toContain('import * as db from "karst/db";');
    expect(namespacedPrint).toContain('export const Work = db.collection("tasks",');
    expect((await normalize(namespacedPrint)).files[0]!.nf.id).toBe(namespaced.files[0]!.nf.id);
  });

  test("collection binding names do not collide with ambient type names", async () => {
    const project = await normalize(`import { collection } from "karst/db";
export const Children = collection("children", { name: { type: "text" } });
export const RefHandle = collection("handles", {});`);
    expect(
      project.files[0]!.nf.children.filter(isEntityDecl)
        .map(entityStatementFromNorm)
        .map((statement) => statement?.name),
    ).toEqual(["children", "handles"]);
  });

  test("explicit descriptor defaults normalize to omitted defaults", async () => {
    const omitted = await normalize(
      `import { collection } from "karst/db";\n` +
        `const Work = collection("tasks", { title: { type: "text" }, notes: { type: "join", collection: "notes", on: "task" } });`,
    );
    const explicit = await normalize(
      `import { collection } from "karst/db";\n` +
        `const Work = collection("tasks", { title: { type: "text", required: false, unique: false }, notes: { type: "join", collection: "notes", on: "task", hasMany: true } });`,
    );
    expect(explicit.files[0]!.nf.id).toBe(omitted.files[0]!.nf.id);
    expect(printProject(explicit)[0]!.text).toBe(printProject(omitted)[0]!.text);
  });

  test("an empty enum colors map normalizes to an omitted one", async () => {
    const omitted = await normalize(
      `import { collection } from "karst/db";\n` +
        `const Work = collection("tasks", { status: { type: "enum", values: ["todo", "done"] } });`,
    );
    const empty = await normalize(
      `import { collection } from "karst/db";\n` +
        `const Work = collection("tasks", { status: { type: "enum", values: ["todo", "done"], colors: {} } });`,
    );
    expect(empty.files[0]!.nf.id).toBe(omitted.files[0]!.nf.id);
    expect(printProject(empty)[0]!.text).toBe(printProject(omitted)[0]!.text);
  });

  test("preserves signed scalar defaults through printing", async () => {
    const project = await normalize(`import { collection } from "karst/db";
const Values = collection("values", { amount: { type: "number", default: -1.5 },
  due: { type: "date", default: -86400000 } });`);
    const statement = entityStatementFromNorm(project.files[0]!.nf.children.find(isEntityDecl)!);
    expect(statement?.fields.amount?.default).toBe(-1.5);
    expect(statement?.fields.due?.default).toBe(-86400000);
    expect((await normalize(printProject(project)[0]!.text)).files[0]!.nf.id).toBe(
      project.files[0]!.nf.id,
    );
  });

  test("a local same-named function is not a schema declaration", async () => {
    const project = await normalize(
      `function collection(name, fields) { return { name, fields }; }\n` +
        `const ordinary = collection("tasks", { title: { type: "text" } });\n` +
        `collection("standalone", {});`,
    );
    expect(project.files[0]!.nf.children.filter(isEntityDecl)).toHaveLength(0);
  });

  test("a lexical shadow of a namespace import remains an ordinary call", async () => {
    const project = await normalize(
      `import * as db from "karst/db";\n` +
        `const Work = db.collection("tasks", {});\n` +
        `function ordinary(db) { db.collection("bare", {}); return db.collection("other", {}); }`,
    );
    expect(project.files[0]!.nf.children.filter(isEntityDecl)).toHaveLength(1);
    expect(printProject(project)[0]!.text).toContain('return db.collection("other", {});');
  });

  test.each([
    `__t_collection_decl("tasks", {});`,
    `export function read() { return __t_collection_decl; }`,
  ])("refuses an authored reference to the effects collection callee: %s", async (statement) => {
    await expect(normalize(statement)).rejects.toMatchObject({
      code: "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
      message: expect.stringContaining("reserved collection declaration marker"),
      repair: { id: "restructure-for-statement-lane" },
    });
  });

  test("a declaration prints under its module's collection marker name and under the reserved sentinel outside a module", async () => {
    const project = await normalize(`import { collection as define } from "karst/db";
function collection() { return 1; }
export const Todos = define("todos", { title: { type: "text" } });`);
    const module = project.files[0]!.nf;
    const declaration = module.children.find(isEntityDecl)!;
    // The marker is the authored import node's local, beside a module binding named `collection`.
    expect(printProject(project)[0]!.text).toContain(
      'import { collection as define } from "karst/db";',
    );
    expect(printModuleDeclaration(module, declaration, SINGLE_SOURCE_PRINT_SPECIFIERS)).toBe(
      'export const Todos = define("todos", { title: { type: "text" } });',
    );
    // No binding names the marker outside a module; the sentinel is unbound and unauthorable.
    expect(printTopLevelDecl(declaration, SINGLE_SOURCE_PRINT_SPECIFIERS)).toBe(
      'export const Todos = __t_collection_decl("todos", { title: { type: "text" } });',
    );
  });

  test("a collection import cannot declare inside a function", async () => {
    await expect(
      normalize(
        `import { collection } from "karst/db";\n` +
          `function hidden() { return collection("tasks", {}); }`,
      ),
    ).rejects.toMatchObject({ code: "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE" });
  });

  test.each([
    `collection("tasks", { owner: { type: "relationship", collection: users } })`,
    `collection("tasks", { title: { type: "text", required: "yes" } })`,
    `collection("tasks", { title: { type: "text", hook: () => 1 } })`,
    `collection("tasks", { ...fields })`,
    `collection("tasks", { title: { type: "string" } })`,
  ])("refuses nonliteral or conflicting descriptor: %s", async (declaration) => {
    await expect(
      normalize(`import { collection } from "karst/db";\nconst Work = ${declaration};`),
    ).rejects.toMatchObject({ code: "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE" });
  });

  test("refuses a generated ID-field collision with the graph diagnostic", async () => {
    await expect(
      normalize(
        `import { collection } from "karst/db";\n` +
          `const Work = collection("tasks", { owner: { type: "relationship", collection: "users" }, ownerId: { type: "text" } });`,
      ),
    ).rejects.toMatchObject({
      code: "KST_COLLECTION_DECLARATIONS_INVALID",
      repair: {
        id: "fix-collection-decl",
        params: { reason: "generated-field-collision", collection: "tasks", field: "owner" },
      },
    });
  });
});

describe("collection title", () => {
  const people = `{
  name: { type: "text", required: true },
  age: { type: "number" },
  active: { type: "boolean" },
  born: { type: "date" },
  level: { type: "enum", values: ["a", "b"] },
  doc: { type: "json" },
  photo: { type: "blob" },
  owner: { type: "relationship", collection: "people" },
  reports: { type: "join", collection: "people", on: "owner" },
}`;
  const declare = (options: string) =>
    normalize(
      `import { collection } from "karst/db";
` + `export const People = collection("people", ${people}${options});`,
    );
  const declaration = (project: Awaited<ReturnType<typeof normalize>>) =>
    project.files[0]!.nf.children.find(isEntityDecl)!;

  test("a title is admitted, decoded and survives print and parse", async () => {
    const project = await declare(', { title: "name" }');
    const statement = entityStatementFromNorm(declaration(project));
    expect(statement?.title).toBe("name");
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain('}, { title: "name" });');
    const reparsed = await normalize(printed);
    expect(reparsed.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(entityStatementFromNorm(declaration(reparsed))).toEqual(statement);
    // A title is identity-bearing source: another title is another declaration.
    expect(declaration(await declare(', { title: "age" }')).id).not.toBe(declaration(project).id);
  });

  test.each(["name", "age", "active", "born", "level"])(
    "a scalar title field is admitted: %s",
    async (field) => {
      expect(
        entityStatementFromNorm(declaration(await declare(`, { title: "${field}" }`)))?.title,
      ).toBe(field);
    },
  );

  test("an empty options object is the declaration without options", async () => {
    const empty = await declare(", {}");
    const absent = await declare("");
    expect(declaration(empty).id).toBe(declaration(absent).id);
    expect(printProject(empty)[0]!.text).toBe(printProject(absent)[0]!.text);
    expect(printProject(empty)[0]!.text).not.toContain("{})");
    expect(entityStatementFromNorm(declaration(empty))).not.toHaveProperty("title");
  });

  test.each([
    [', "name"', "invalid-options", undefined],
    [', { label: "name" }', "invalid-options", undefined],
    [", { ...{} }", "invalid-options", undefined],
    [', { ["title"]: "name" }', "invalid-options", undefined],
    [', { title: "na" + "me" }', "non-literal-title", undefined],
    [", { title: undefined }", "non-literal-title", undefined],
    [', { title: "missing" }', "unknown-title-field", "missing"],
    [', { title: "ownerId" }', "unknown-title-field", "ownerId"],
    [', { title: "owner" }', "non-scalar-title", "owner"],
    [', { title: "reports" }', "non-scalar-title", "reports"],
    [', { title: "doc" }', "non-scalar-title", "doc"],
    [', { title: "photo" }', "non-scalar-title", "photo"],
  ])("options%s refuse KST_COLLECTION_DECLARATIONS_INVALID %s", async (options, reason, field) => {
    await expect(declare(options)).rejects.toMatchObject({
      code: "KST_COLLECTION_DECLARATIONS_INVALID",
      repair: {
        id: "fix-collection-decl",
        params: { reason, collection: "people", ...(field === undefined ? {} : { field }) },
      },
    });
  });

  // Trials default.recipe-box.1 (frame 472) and ask-first.recipe-box.1 (frame 781), run
  // 20261127T202104610Z-6cf4c5: a link collection titled by its relationship refused with no field
  // to use instead.
  test("a non-scalar title names the scalar fields the title can name", async () => {
    await expect(declare(', { title: "owner" }')).rejects.toMatchObject({
      message: expect.stringContaining(
        'collection "people": title "owner" must name a text, number, boolean, date or enum field; use one of "name", "age", "active", "born" or "level" (',
      ),
    });
    await expect(
      normalize(
        `import { collection } from "karst/db";\n` +
          `export const Links = collection("links", { owner: { type: "relationship", collection: "links" }, doc: { type: "json" } }, { title: "owner" });`,
      ),
    ).rejects.toMatchObject({
      message: expect.stringContaining(
        'collection "links": title "owner" must name a text, number, boolean, date or enum field, and the collection declares none; add one to its fields (',
      ),
    });
  });

  test("a fourth argument refuses with the declaration grammar diagnostic", async () => {
    await expect(declare(", {}, {}")).rejects.toMatchObject({
      code: "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
      repair: { id: "restructure-for-statement-lane" },
    });
  });

  test("the roster applies the same title rule to statements", () => {
    const base = {
      stmt: "entity" as const,
      name: "people",
      relations: {},
      fields: {
        name: { type: { kind: "string" as const } },
        doc: { type: { kind: "json" as const } },
      },
    };
    expect(validateCollectionRoster([{ ...base, title: "name" }]).get("people")?.title).toBe(
      "name",
    );
    for (const [title, reason] of [
      ["missing", "unknown-title-field"],
      ["doc", "non-scalar-title"],
    ] as const) {
      expect(() => validateCollectionRoster([{ ...base, title }])).toThrow(
        expect.objectContaining({
          code: "KST_COLLECTION_DECLARATIONS_INVALID",
          repair: expect.objectContaining({
            params: { reason, collection: "people", field: title },
          }),
        }),
      );
    }
  });
});

describe("collection access", () => {
  const invoice = `{
  ownerId: { type: "text" },
  reviewer: { type: "text" },
  code: { type: "text", required: true },
  amount: { type: "number" },
  paid: { type: "boolean" },
  due: { type: "date" },
  status: { type: "enum", values: ["draft", "sent"] },
  doc: { type: "json" },
  scan: { type: "blob" },
  team: { type: "relationship", collection: "team" },
  parent: { type: "relationship", collection: "invoice" },
  lines: { type: "join", collection: "line", on: "invoice" },
}`;
  const declare = (access: string) =>
    normalize(`import { collection } from "karst/db";
export const Invoice = collection("invoice", ${invoice}, { access: ${access} });`);
  const statementOf = (project: Awaited<ReturnType<typeof normalize>>) =>
    entityStatementFromNorm(project.files[0]!.nf.children.find(isEntityDecl)!)!;
  const refusal = (reason: string, path?: string) => ({
    code: "KST_COLLECTION_ACCESS_INVALID",
    fault: "user",
    repair: {
      id: "fix-collection-access",
      params: { reason, collection: "invoice", ...(path === undefined ? {} : { path }) },
    },
  });

  test("a rule is admitted, decoded with sorted keys, and survives print and parse", async () => {
    const project = await declare(`{
      ownerField: "ownerId",
      read: { any: [{ role: "author" }, { field: "reviewer", equals: "$userId" }, { path: "team.members.user", contains: "$userId" }] },
      create: "authenticated",
      write: "owner",
      fields: { status: { write: { role: ["admin", "staff"] } }, teamId: { update: { all: ["authenticated", { role: "a" }] } } },
    }`);
    const statement = statementOf(project);
    expect(statement.access).toEqual({
      create: "authenticated",
      fields: {
        status: { write: { role: ["admin", "staff"] } },
        teamId: { update: { all: ["authenticated", { role: "a" }] } },
      },
      ownerField: "ownerId",
      read: {
        any: [
          { role: "author" },
          { equals: "$userId", field: "reviewer" },
          { contains: "$userId", path: "team.members.user" },
        ],
      },
      write: "owner",
    });
    const reparsed = await normalize(printProject(project)[0]!.text);
    expect(reparsed.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(statementOf(reparsed)).toEqual(statement);
    // A rule is identity-bearing source: another rule is another declaration.
    const other = await declare(`{ read: "public" }`);
    expect(other.files[0]!.nf.id).not.toBe(project.files[0]!.nf.id);
    // `access` sits beside `title`.
    const titled = await normalize(`import { collection } from "karst/db";
collection("invoice", { code: { type: "text" } }, { title: "code", access: {} });`);
    expect(statementOf(titled)).toMatchObject({ title: "code", access: {} });
  });

  test.each([
    `{ read: "public", create: "authenticated", update: "none", remove: "none" }`,
    `{ read: { field: "amount", equals: 5 } }`,
    `{ read: { field: "paid", equals: true } }`,
    `{ read: { field: "due", equals: 86400000 } }`,
    `{ read: { field: "status", equals: "sent" } }`,
    `{ read: { field: "code", equals: "x" } }`,
    `{ read: { field: "amount", equals: null } }`,
    `{ read: { field: "doc", equals: { a: [1] } } }`,
    `{ read: { field: "id", equals: "00000000-0000-4000-8000-000000000000" } }`,
    `{ read: { field: "teamId", equals: "00000000-0000-4000-8000-000000000000" } }`,
    `{ read: { path: "reviewer", contains: "$userId" } }`,
    `{ read: { path: "team.members.user", contains: "a literal" } }`,
    `{ read: { path: "team.b.c.user", contains: "$userId" } }`,
    `{ read: { role: "author" } }`,
    `{ read: { role: "admin" } }`,
    `{ fields: { teamId: { create: { any: [{ role: "a" }, "none"] } } } }`,
  ])("admits %s", async (access) => {
    expect(statementOf(await declare(access)).access).toBeDefined();
  });

  test.each([
    ["non-literal", `{ read: "pub" + "lic" }`, undefined],
    ["non-literal", `{ read: () => true }`, undefined],
    ["non-literal", `{ read: undefined }`, undefined],
    ["non-literal", `"public"`, undefined],
    ["unknown-key", `{ reed: "public" }`, "reed"],
    ["unknown-key", `{ read: "everyone" }`, "read"],
    ["unknown-key", `{ read: 5 }`, "read"],
    ["unknown-key", `{ read: {} }`, "read"],
    ["unknown-key", `{ read: { equals: "x" } }`, "read.equals"],
    ["unknown-key", `{ read: { role: "a", field: "code" } }`, "read.role"],
    ["unknown-key", `{ read: { field: "code" } }`, "read.equals"],
    ["unknown-key", `{ read: { role: 5 } }`, "read.role"],
    ["unknown-key", `{ read: { role: [""] } }`, "read.role"],
    ["unknown-key", `{ read: { any: [] } }`, "read.any"],
    ["unknown-key", `{ read: { all: [] } }`, "read.all"],
    ["unknown-key", `{ read: { any: ["public", "everyone"] } }`, "read.any.1"],
    ["unknown-key", `{ fields: "none" }`, "fields"],
    ["unknown-key", `{ fields: { code: "none" } }`, "fields.code"],
    ["unknown-key", `{ fields: { code: { read: "none" } } }`, "fields.code.read"],
    ["unknown-key", `{ fields: { code: { remove: "none" } } }`, "fields.code.remove"],
    ["unknown-key", `{ fields: { code: { write: "public" } } }`, "fields.code.write"],
    ["unknown-field", `{ read: { field: "missing", equals: 1 } }`, "read.field"],
    ["unknown-field", `{ read: { field: "team", equals: "x" } }`, "read.field"],
    ["unknown-field", `{ ownerField: "missing" }`, "ownerField"],
    ["unknown-field", `{ fields: { missing: { write: "none" } } }`, "fields.missing"],
    ["unknown-field", `{ fields: { team: { write: "none" } } }`, "fields.team"],
    ["unknown-field", `{ fields: { lines: { write: "none" } } }`, "fields.lines"],
    ["unknown-field", `{ fields: { id: { write: "none" } } }`, "fields.id"],
    ["unknown-path", `{ read: { path: "missing.user", contains: "$userId" } }`, "read.path"],
    ["unknown-path", `{ read: { path: "code.user", contains: "$userId" } }`, "read.path"],
    ["unknown-path", `{ read: { path: "missing", contains: "$userId" } }`, "read.path"],
    ["unknown-path", `{ read: { path: "team..user", contains: "$userId" } }`, "read.path"],
    ["unknown-path", `{ read: { path: "", contains: "$userId" } }`, "read.path"],
    ["path-too-deep", `{ read: { path: "team.a.b.c.user", contains: "$userId" } }`, "read.path"],
    [
      "path-revisits-collection",
      `{ read: { path: "parent.ownerId", contains: "$userId" } }`,
      "read.path",
    ],
    ["path-not-text", `{ read: { path: "amount", contains: "$userId" } }`, "read.path"],
    ["path-not-text", `{ read: { path: "team", contains: "$userId" } }`, "read.path"],
    ["path-not-text", `{ read: { path: "teamId", contains: "$userId" } }`, "read.path"],
    ["path-not-text", `{ read: { path: "id", contains: "$userId" } }`, "read.path"],
    ["field-not-text", `{ read: { field: "amount", equals: "$userId" } }`, "read.field"],
    ["field-not-text", `{ read: { field: "status", equals: "$userId" } }`, "read.field"],
    ["field-not-text", `{ read: { field: "id", equals: "$userId" } }`, "read.field"],
    ["field-not-text", `{ read: { field: "teamId", equals: "$userId" } }`, "read.field"],
    ["literal-type-mismatch", `{ read: { field: "amount", equals: "5" } }`, "read.equals"],
    ["literal-type-mismatch", `{ read: { field: "code", equals: 5 } }`, "read.equals"],
    ["literal-type-mismatch", `{ read: { field: "code", equals: null } }`, "read.equals"],
    ["literal-type-mismatch", `{ read: { field: "paid", equals: "true" } }`, "read.equals"],
    ["literal-type-mismatch", `{ read: { field: "due", equals: "soon" } }`, "read.equals"],
    ["literal-type-mismatch", `{ read: { field: "due", equals: 1e30 } }`, "read.equals"],
    ["literal-type-mismatch", `{ read: { field: "status", equals: "paid" } }`, "read.equals"],
    ["literal-type-mismatch", `{ read: { field: "teamId", equals: "t1" } }`, "read.equals"],
    ["literal-type-mismatch", `{ read: { field: "id", equals: "t1" } }`, "read.equals"],
    ["literal-type-mismatch", `{ read: { field: "scan", equals: "x" } }`, "read.equals"],
    ["literal-type-mismatch", `{ read: { path: "code", contains: 5 } }`, "read.contains"],
    ["empty-role-list", `{ read: { role: [] } }`, "read.role"],
    ["empty-role-list", `{ fields: { code: { write: { role: [] } } } }`, "fields.code.write.role"],
    ["unknown-variable", `{ read: { field: "code", equals: "$userID" } }`, "read.equals"],
    ["unknown-variable", `{ read: { field: "amount", equals: "$now" } }`, "read.equals"],
    ["unknown-variable", `{ read: { path: "code", contains: "$user" } }`, "read.contains"],
    ["owner-field-invalid", `{ ownerField: "code" }`, "ownerField"],
    ["owner-field-invalid", `{ ownerField: "amount" }`, "ownerField"],
    ["owner-field-invalid", `{ ownerField: "team" }`, "ownerField"],
    ["owner-field-invalid", `{ ownerField: "teamId" }`, "ownerField"],
    ["owner-field-invalid", `{ ownerField: 5 }`, "ownerField"],
    ["owner-field-invalid", `{ write: "owner" }`, "write"],
    ["owner-field-invalid", `{ read: { any: ["owner"] } }`, "read.any.0"],
    ["field-rule-depends-on-row", `{ fields: { code: { write: "owner" } } }`, "fields.code.write"],
    [
      "field-rule-depends-on-row",
      `{ fields: { code: { update: { field: "code", equals: "x" } } } }`,
      "fields.code.update",
    ],
    [
      "field-rule-depends-on-row",
      `{ fields: { code: { create: { path: "code", contains: "$userId" } } } }`,
      "fields.code.create",
    ],
    [
      "field-rule-depends-on-row",
      `{ fields: { code: { write: { any: ["none", "owner"] } } } }`,
      "fields.code.write.any.1",
    ],
  ])(
    "refuses KST_COLLECTION_ACCESS_INVALID %s with its repair: %s",
    async (reason, access, path) => {
      await expect(declare(access)).rejects.toMatchObject(refusal(reason, path));
    },
  );

  test("an owner field with a default refuses, so a signed-out create can't plant a row", async () => {
    const owned = (field: string) =>
      normalize(`import { collection } from "karst/db";
export const Invoice = collection("invoice", { ownerId: ${field} }, { access: { ownerField: "ownerId", read: "owner" } });`);
    await expect(owned(`{ type: "text", default: "bob" }`)).rejects.toMatchObject(
      refusal("owner-field-invalid", "ownerField"),
    );
    await expect(owned(`{ type: "text", default: "bob" }`)).rejects.toThrow("with no default");
    await expect(owned(`{ type: "text" }`)).resolves.toBeDefined();
  });

  test("a refusal names the location and no rule content", async () => {
    const refused = await declare(`{ read: { field: "amount", equals: "hidden-value" } }`).catch(
      (error: Error) => error,
    );
    expect((refused as Error).message).toContain("literal-type-mismatch at access.read.equals");
    expect((refused as Error).message).not.toContain("hidden-value");
  });

  describe("the roster walks a path", () => {
    const decl = (name: string, fields: string, access = "") =>
      `collection(${JSON.stringify(name)}, ${fields}${access === "" ? "" : `, { access: ${access} }`});`;
    const roster = async (access: string) => {
      const project = await normalize(`import { collection } from "karst/db";
${decl(
  "invoice",
  `{ team: { type: "relationship", collection: "team" }, lines: { type: "join", collection: "line", on: "invoice" } }`,
  access,
)}
${decl(
  "line",
  `{ invoice: { type: "relationship", collection: "invoice" }, note: { type: "text" } }`,
)}
${decl(
  "team",
  `{ name: { type: "text" }, size: { type: "number" }, invoices: { type: "join", collection: "invoice", on: "team" }, members: { type: "join", collection: "membership", on: "team" } }`,
)}
${decl(
  "membership",
  `{ user: { type: "text" }, team: { type: "relationship", collection: "team" }, org: { type: "relationship", collection: "org" } }`,
)}
${decl("org", `{ owner: { type: "text" }, boss: { type: "relationship", collection: "person" } }`)}
${decl("person", `{ email: { type: "text" } }`)}`);
      return validateCollectionRoster(
        project.files[0]!.nf.children.filter(isEntityDecl).map((node) =>
          entityStatementFromNorm(node)!,
        ),
      );
    };

    test.each([
      `{ read: { path: "team.members.user", contains: "$userId" } }`,
      `{ read: { path: "team.members.org.owner", contains: "$userId" } }`,
      `{ read: { path: "lines.note", contains: "x" } }`,
    ])("admits relationships and joins: %s", async (access) => {
      expect((await roster(access)).get("invoice")?.access).toBeDefined();
    });

    test.each([
      ["unknown-path", "team.nobody.user"],
      ["unknown-path", "team.missing"],
      ["unknown-path", "team.name.user"],
      ["path-not-text", "team.size"],
      ["path-not-text", "team.members"],
      ["path-not-text", "team.members.orgId"],
      ["path-not-text", "team.id"],
      ["path-revisits-collection", "team.invoices.lines.note"],
      ["path-revisits-collection", "team.members.team.name"],
      ["path-too-deep", "team.members.org.boss.email"],
    ])("refuses KST_COLLECTION_ACCESS_INVALID %s: %s", async (reason, path) => {
      await expect(
        roster(`{ read: { path: "${path}", contains: "$userId" } }`),
      ).rejects.toMatchObject(refusal(reason, "read.path"));
    });

    test("a rule on a hand-built statement refuses as on a declared one", () => {
      const statement = {
        stmt: "entity" as const,
        name: "invoice",
        relations: {},
        fields: { code: { type: { kind: "string" as const } } },
      };
      expect(validateCollectionRoster([{ ...statement, access: { read: "public" } }]).size).toBe(1);
      expect(() =>
        validateCollectionRoster([{ ...statement, access: { read: "everyone" as "public" } }]),
      ).toThrow(expect.objectContaining(refusal("unknown-key", "read")));
    });
  });
});

describe("shared collection field rules", () => {
  const text = { type: "text" };
  const none: ReadonlySet<string> = new Set();
  test.each([
    ["due date", text, none, "invalid-name", undefined],
    ["", text, none, "invalid-name", undefined],
    ["id", text, none, "reserved-name", undefined],
    ["_hidden", text, none, "reserved-name", undefined],
    ["title", "text", none, "invalid-descriptor", undefined],
    ["title", { type: "string" }, none, "invalid-type", "type"],
    ["title", { type: "text", hook: true }, none, "invalid-descriptor", undefined],
    ["title", { type: "text", required: "yes" }, none, "invalid-member", "required"],
    [
      "ownerId",
      { type: "relationship", collection: "users" },
      none,
      "relationship-name",
      undefined,
    ],
    [
      "owner",
      { type: "relationship", collection: "users" },
      new Set(["owner", "ownerId"]),
      "generated-field-collision",
      undefined,
    ],
    ["owner", { type: "relationship", collection: "" }, none, "invalid-member", "collection"],
    ["status", { type: "enum", values: [] }, none, "invalid-enum-values", "values"],
    ["status", { type: "enum", values: ["open", "open"] }, none, "invalid-enum-values", "values"],
    [
      "status",
      { type: "enum", values: ["open"], default: "done" },
      none,
      "invalid-default",
      "default",
    ],
    [
      "status",
      { type: "enum", values: ["open"], colors: ["blue"] },
      none,
      "invalid-enum-colors",
      "colors",
    ],
    [
      "status",
      { type: "enum", values: ["open"], colors: { done: "green" } },
      none,
      "invalid-enum-colors",
      "colors",
    ],
    [
      "status",
      { type: "enum", values: ["open"], colors: { open: "lime" } },
      none,
      "invalid-enum-colors",
      "colors",
    ],
    ["status", { type: "text", colors: {} }, none, "invalid-descriptor", undefined],
    ["count", { type: "number", default: "1" }, none, "invalid-default", "default"],
    ["doc", { type: "json", required: true, default: null }, none, "invalid-default", "default"],
  ] as const)("%s %j refuses %s", (name, descriptor, siblings, reason, member) => {
    const refused = collectionFieldRefusalV1(name, descriptor, siblings);
    expect(refused).toMatchObject({ reason, ...(member === undefined ? {} : { member }) });
    if (member === undefined) expect(refused).not.toHaveProperty("member");
  });

  test("a default that does not fit names the form that fits, and says a date has no now default", () => {
    // The sweep's `default: { $now: true }` on a creation date.
    const message = (descriptor: Readonly<Record<string, unknown>>) =>
      collectionFieldRefusalV1("f", descriptor as never, none)?.message;
    expect(message({ type: "date", default: { $now: true } })).toBe(
      'field "f".default does not fit date: a date default is a fixed time in epoch milliseconds, such as 1767225600000; ' +
        "there is no current-time default. To set the date to now automatically, replace default with stampWhen and " +
        'remove required: stampWhen: "create" sets it to now when the record is created, and no update changes it; ' +
        'stampWhen: { status: "resolved" }, naming another field and a value, sets it to now when a write sets status ' +
        'to "resolved", and an update setting another value empties it',
    );
    expect(message({ type: "number", default: "1" })).toBe(
      'field "f".default does not fit number: a number default is a finite number',
    );
    expect(message({ type: "enum", values: ["open", "done"], default: "x" })).toBe(
      'field "f".default does not fit enum: an enum default is one of its values: "open", "done"',
    );
  });

  test("a repeated enum value is named, with the rename that repeats one", () => {
    // A source edit replacing "front desk" with "Reception", already listed (volunteer-rota trials).
    expect(
      collectionFieldRefusalV1(
        "role",
        { type: "enum", values: ["driver", "Reception", "packer", "Reception"] },
        none,
      )?.message,
    ).toBe(
      'field "role".values lists "Reception" more than once; list each value once. ' +
        "To merge a value into one the field already lists, remove the old value; " +
        "if records hold it, the save asks the person what to do with them",
    );
  });

  test("a relationship named like a stored key names the name to give it, unless that name is unusable", () => {
    const link = { type: "relationship", collection: "customers" };
    expect(collectionFieldRefusalV1("customerId", link, new Set(["total", "customerId"]))).toEqual({
      reason: "relationship-name",
      message:
        'relationship "customerId" cannot end in Id; name it "customer", and Karst stores it as customerId: ' +
        "write data: { customerId: id } and where: { customerId: id }; sort and returned rows use customerId too; " +
        '"customer" loads the linked record in select and filters on its fields in where',
      expected: "customer",
    });
    // No usable name: empty, reserved, itself ending in Id, or another field's.
    for (const [name, siblings] of [
      ["Id", none],
      ["idId", none],
      ["IdId", none],
      ["customerId", new Set(["customer", "customerId"])],
    ] as const) {
      expect(collectionFieldRefusalV1(name, link, siblings)).toEqual({
        reason: "relationship-name",
        message: `relationship ${JSON.stringify(name)} cannot end in Id`,
      });
    }
  });

  test("admits each kind, and checks targets only when given", () => {
    const descriptors: readonly JsonValue[] = [
      text,
      { type: "date", required: true, default: 0 },
      { type: "boolean", default: false },
      { type: "enum", values: ["open", "done"], default: "open" },
      { type: "enum", values: ["open", "done"], colors: { done: "green" } },
      { type: "json", default: { a: [1] } },
    ];
    for (const descriptor of descriptors) {
      expect(collectionFieldRefusalV1("value", descriptor, none)).toBeUndefined();
    }
    const owner = { type: "relationship", collection: "users", required: true };
    expect(collectionFieldRefusalV1("owner", owner, new Set(["owner"]))).toBeUndefined();
    expect(collectionFieldRefusalV1("owner", owner, none, new Set(["users"]))).toBeUndefined();
    expect(collectionFieldRefusalV1("owner", owner, none, new Set(["people"]))).toMatchObject({
      reason: "missing-target",
      member: "collection",
    });
    expect(
      collectionFieldRefusalV1(
        "notes",
        { type: "join", collection: "notes", on: "task" },
        none,
        new Set(["tasks"]),
      ),
    ).toMatchObject({ reason: "missing-target", member: "collection" });
  });

  test("an enum's declared colors reach the statement and survive canonical source", async () => {
    const project = await normalize(`import { collection } from "karst/db";
export const Work = collection("tasks", { status: { type: "enum", values: ["todo", "doing", "done"], colors: { done: "green", todo: "gray" } } });`);
    const statement = entityStatementFromNorm(project.files[0]!.nf.children.find(isEntityDecl)!);
    expect(statement?.fields.status).toEqual({
      type: {
        kind: "enum",
        values: ["todo", "doing", "done"],
        colors: { done: "green", todo: "gray" },
      },
      optional: true,
    });
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain('colors: { done: "green", todo: "gray" }');
    expect(
      entityStatementFromNorm((await normalize(printed)).files[0]!.nf.children.find(isEntityDecl)!),
    ).toEqual(statement);
  });

  test("a date's stampWhen reaches the statement and survives canonical source", async () => {
    const project = await normalize(`import { collection } from "karst/db";
export const Tickets = collection("tickets", { status: { type: "enum", values: ["Open", "Resolved"] }, resolvedAt: { type: "date", stampWhen: { status: "Resolved" } } });`);
    const statement = entityStatementFromNorm(project.files[0]!.nf.children.find(isEntityDecl)!);
    expect(statement?.fields.resolvedAt).toEqual({
      type: { kind: "date" },
      optional: true,
      stampWhen: { field: "status", value: "Resolved" },
    });
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain('stampWhen: { status: "Resolved" }');
    expect(
      entityStatementFromNorm((await normalize(printed)).files[0]!.nf.children.find(isEntityDecl)!),
    ).toEqual(statement);
  });

  test('stampWhen "create" reaches the statement and survives canonical source', async () => {
    const project = await normalize(`import { collection } from "karst/db";
export const Tickets = collection("tickets", { title: { type: "text" }, createdAt: { type: "date", stampWhen: "create" } });`);
    const statement = entityStatementFromNorm(project.files[0]!.nf.children.find(isEntityDecl)!);
    expect(statement?.fields.createdAt).toEqual({
      type: { kind: "date" },
      optional: true,
      stampWhen: "create",
    });
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain('stampWhen: "create"');
    expect(
      entityStatementFromNorm((await normalize(printed)).files[0]!.nf.children.find(isEntityDecl)!),
    ).toEqual(statement);
  });

  test.each([
    ["another word", "created", 'must be "create" or name one other field'],
    [
      "not one entry",
      { status: "Resolved", done: true },
      'must be "create" or name one other field',
    ],
    ["no other field", { closed: "Resolved" }, 'must be "create" or name one other field'],
    ["itself", { resolvedAt: "Resolved" }, 'must be "create" or name one other field'],
    ["an enum value it lacks", { status: "Closed" }, 'must be one of ["Open","Resolved"]'],
    ["a boolean field with text", { done: "yes" }, "must be true or false"],
    ["a text field with a boolean", { title: true }, "must be a string"],
    ["a number field", { points: 3 }, "name an enum, boolean or text field"],
  ] as const)("a stampWhen naming %s refuses invalid-stamp", async (_label, stampWhen, message) => {
    await expect(
      normalize(`import { collection } from "karst/db";
export const Tickets = collection("tickets", { title: { type: "text" }, done: { type: "boolean" }, points: { type: "number" }, status: { type: "enum", values: ["Open", "Resolved"] }, resolvedAt: { type: "date", stampWhen: ${JSON.stringify(stampWhen)} } });`),
    ).rejects.toMatchObject({
      code: "KST_COLLECTION_DECLARATIONS_INVALID",
      message: expect.stringContaining(message),
      repair: { params: { reason: "invalid-stamp", collection: "tickets", field: "resolvedAt" } },
    });
  });

  test("stampWhen takes no required or default date, and sits on a date only", () => {
    const siblings = new Set(["status"]);
    const stampWhen = { status: "Resolved" };
    const extras: readonly Record<string, JsonValue>[] = [{ required: true }, { default: 0 }];
    for (const extra of extras)
      expect(
        collectionFieldRefusalV1("resolvedAt", { type: "date", stampWhen, ...extra }, siblings),
      ).toMatchObject({ reason: "invalid-stamp", member: "stampWhen" });
    expect(
      collectionFieldRefusalV1("resolvedAt", { type: "text", stampWhen }, siblings),
    ).toMatchObject({ reason: "invalid-descriptor" });
    expect(
      collectionFieldRefusalV1("resolvedAt", { type: "date", stampWhen }, siblings),
    ).toBeUndefined();
    for (const extra of extras)
      expect(
        collectionFieldRefusalV1(
          "createdAt",
          { type: "date", stampWhen: "create", ...extra },
          siblings,
        ),
      ).toMatchObject({
        reason: "invalid-stamp",
        member: "stampWhen",
        message: expect.stringContaining('has stampWhen "create", which sets it on create'),
      });
    expect(
      collectionFieldRefusalV1("createdAt", { type: "date", stampWhen: "create" }, siblings),
    ).toBeUndefined();
  });

  test("an invalid enum colors map refuses KST_COLLECTION_DECLARATIONS_INVALID naming the field", async () => {
    await expect(
      normalize(`import { collection } from "karst/db";
export const Work = collection("tasks", { status: { type: "enum", values: ["todo", "done"], colors: { closed: "green" } } });`),
    ).rejects.toMatchObject({
      code: "KST_COLLECTION_DECLARATIONS_INVALID",
      message: expect.stringContaining('names "closed", which is not one of its values'),
      repair: {
        id: "fix-collection-decl",
        params: { reason: "invalid-enum-colors", collection: "tasks", field: "status" },
      },
    });
  });

  test("a hand-written field name that is not an identifier refuses KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE", async () => {
    await expect(
      normalize(
        `import { collection } from "karst/db";\n` +
          `export const Work = collection("tasks", { "due date": { type: "date" } });`,
      ),
    ).rejects.toMatchObject({
      code: "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
      message: expect.stringContaining('field "due date" is not an identifier'),
    });
  });

  test("the roster refuses an unknown relationship target through the same rules", () => {
    const tasks = {
      stmt: "entity" as const,
      name: "tasks",
      fields: { ownerId: { type: { kind: "reference" as const, entity: "users" } } },
      relations: {
        owner: {
          kind: "relationship" as const,
          target: "users",
          sourceField: "ownerId",
          targetField: "id" as const,
          required: true,
          unique: false,
        },
      },
    };
    const users = { stmt: "entity" as const, name: "users", fields: {}, relations: {} };
    expect(validateCollectionRoster([tasks, users]).size).toBe(2);
    expect(() => validateCollectionRoster([tasks])).toThrow(
      expect.objectContaining({
        code: "KST_COLLECTION_DECLARATIONS_INVALID",
        repair: expect.objectContaining({
          params: {
            reason: "missing-target",
            collection: "tasks",
            field: "owner",
            target: "users",
          },
        }),
      }),
    );
  });
});
