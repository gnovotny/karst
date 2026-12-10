// Scenario numbers name section 3 of the Payload access test scenarios, whose sources are
// Payload's test/access-control/int.spec.ts (MIT) and Karst's own decisions.
import { DatabaseSync } from "node:sqlite";

import type { AccessRule, CollectionAccess } from "@karst/nf-core";
import {
  boolean,
  doublePrecision,
  pgTable,
  text,
  timestamp,
  uuid,
  type PgColumnBuilder,
} from "drizzle-orm/pg-core";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { openSharedTestPostgresDatabase } from "../../../scripts/test-postgres-database";
import {
  accessRuleFor,
  accessWhere,
  changedPart,
  constrainWhere,
  operationAccessWhere,
  rowVerdict,
  ruleRowFields,
  type AccessCaller,
  type AccessContext,
} from "../src/collection-access";
import type { CollectionDialect } from "../src/collection-dialect";
import { collectionDialect as pgDialect } from "../src/collection-dialect-pg";
import { collectionDialect as sqliteDialect } from "../src/collection-dialect-sqlite";
import {
  captureCollectionOperation,
  collectionGuardReads,
  executeCollectionOperation,
  installCollectionDatabase,
  INVALID_COLLECTION_OPERATION,
  prepareCollectionDatabase,
  renderCollectionGuard,
  runInstalledCollectionOperation,
  type CollectionDefinition,
  type CollectionMethod,
  type CollectionOperationPort,
  type CollectionRelation,
  type CollectionSchema,
  type CollectionStatement,
} from "../src/collection-runtime";

type FieldShape = CollectionDefinition["fields"][string]["kind"] | readonly string[];
type Row = Record<string, unknown>;

const one = (target: string, sourceField: string): CollectionRelation => ({
  target,
  sourceField,
  targetField: "id",
  cardinality: "one",
});
const many = (target: string, targetField: string): CollectionRelation => ({
  target,
  sourceField: "id",
  targetField,
  cardinality: "many",
});

function define(
  key: string,
  fields: Readonly<Record<string, FieldShape>>,
  relations: Readonly<Record<string, CollectionRelation>>,
  options: { readonly title?: string; readonly access?: CollectionAccess } = {},
): CollectionDefinition {
  return {
    key,
    entity: key,
    physicalTable: `public.${key}`,
    fields: Object.fromEntries(
      Object.entries({ id: "uuid", ...fields } as Record<string, FieldShape>).map(
        ([name, shape]) => [
          name,
          typeof shape === "string"
            ? { physicalName: name, kind: shape }
            : { physicalName: name, kind: "enum" as const, enumValues: shape },
        ],
      ),
    ),
    relations,
    ...options,
  };
}

const signedInOrPublic: AccessRule = {
  any: ["authenticated", { field: "visibility", equals: "public" }],
};
const OPEN_READ: AccessRule = { field: "open", equals: true };
const DATED_AT = Date.UTC(2026, 0, 2);

const collections: readonly CollectionDefinition[] = [
  // F1: posts and references.
  define(
    "post",
    {
      title: "text",
      title2: "text",
      visibility: ["public", "archived"],
      referenceId: "reference",
    },
    { reference: one("postRef", "referenceId") },
    {
      title: "title",
      access: { read: signedInOrPublic, create: "authenticated", write: "authenticated" },
    },
  ),
  define(
    "postRef",
    { name: "text", singlePostId: "reference" },
    {
      singlePost: one("post", "singlePostId"),
      joinedPosts: many("post", "referenceId"),
      links: many("postLink", "refId"),
    },
    { access: { read: "public", write: "authenticated" } },
  ),
  define(
    "postLink",
    { refId: "reference", postId: "reference" },
    { ref: one("postRef", "refId"), post: one("post", "postId") },
    { access: { read: "public", write: "authenticated" } },
  ),
  // F2: the plan's section 1.
  define(
    "team",
    { name: "text" },
    { members: many("membership", "teamId") },
    {
      title: "name",
      access: { read: { path: "members.user", contains: "$userId" }, write: "none" },
    },
  ),
  define(
    "membership",
    { teamId: "reference", user: "text" },
    { team: one("team", "teamId") },
    { access: { read: "none", write: "none" } },
  ),
  define(
    "invoice",
    {
      ownerId: "text",
      teamId: "reference",
      status: ["draft", "sent", "paid"],
      amount: "number",
    },
    { team: one("team", "teamId") },
    {
      access: {
        ownerField: "ownerId",
        read: {
          any: [{ role: "accountant" }, { path: "team.members.user", contains: "$userId" }],
        },
        create: "authenticated",
        write: "owner",
      },
    },
  ),
  // F3: self reference.
  define(
    "node",
    { label: "text", isPublic: "boolean", parentId: "reference" },
    { parent: one("node", "parentId") },
    {
      access: {
        read: { any: ["authenticated", { field: "isPublic", equals: true }] },
        write: "authenticated",
      },
    },
  ),
  // F4: root and target rules read one column name with different literals.
  define(
    "page",
    { name: "text", status: ["draft", "published"], sectionId: "reference" },
    { section: one("sectionDoc", "sectionId") },
    {
      access: {
        read: { any: ["authenticated", { field: "status", equals: "published" }] },
        write: "authenticated",
      },
    },
  ),
  define(
    "sectionDoc",
    { name: "text", status: ["open", "closed"] },
    {},
    {
      access: {
        read: { any: ["authenticated", { field: "status", equals: "open" }] },
        write: "authenticated",
      },
    },
  ),
  // A number title, a titleless target, and a to-one holder of each.
  define(
    "scored",
    { rank: "number", open: "boolean" },
    {},
    { title: "rank", access: { read: OPEN_READ } },
  ),
  define("plain", { open: "boolean" }, {}, { access: { read: OPEN_READ } }),
  define(
    "holder",
    { name: "text", scoredId: "reference", plainId: "reference" },
    { scored: one("scored", "scoredId"), plain: one("plain", "plainId") },
    { access: { read: "public" } },
  ),
  // A user field named `visible`, on a to-one and a to-many target.
  define(
    "flagged",
    { visible: "boolean", shown: "boolean", holderId: "reference" },
    { holder: one("flagHolder", "holderId") },
    { access: { read: { field: "shown", equals: true } } },
  ),
  define(
    "flagHolder",
    { name: "text", flagId: "reference" },
    { flag: one("flagged", "flagId"), flags: many("flagged", "holderId") },
  ),
  // The picker's limit, over rows a rule may hide.
  define(
    "pick",
    { name: "text", open: "boolean" },
    {},
    { title: "name", access: { read: OPEN_READ } },
  ),
  define("pickHolder", { pickId: "reference" }, { pick: one("pick", "pickId") }),
  define(
    "dated",
    { at: "date", amount: "number", done: "boolean" },
    {},
    { access: { read: { field: "at", equals: DATED_AT } } },
  ),
  // A rule's comparison, read from a row and by the database.
  define(
    "checked",
    {
      label: "text",
      state: ["open", "closed"],
      amount: "number",
      done: "boolean",
      at: "date",
      refId: "reference",
    },
    {},
  ),
  // The operation table's rows: every rule tells apart an author, a non-author and signed out.
  define(
    "queue",
    { name: "text" },
    { members: many("qmember", "queueId") },
    {
      title: "name",
      access: {
        read: { any: [{ role: "author" }, { path: "members.user", contains: "$userId" }] },
      },
    },
  ),
  define(
    "qmember",
    { queueId: "reference", user: "text" },
    { queue: one("queue", "queueId") },
    { access: {} },
  ),
  define(
    "ticket",
    {
      subject: "text",
      state: ["open", "closed", "held"],
      points: "number",
      queueId: "reference",
      boardId: "reference",
    },
    { queue: one("queue", "queueId"), board: one("board", "boardId") },
    {
      title: "subject",
      access: {
        read: { any: [{ role: "author" }, { path: "queue.members.user", contains: "$userId" }] },
      },
    },
  ),
  define(
    "board",
    { name: "text", queueId: "reference" },
    { queue: one("queue", "queueId"), tickets: many("ticket", "boardId") },
    { access: { read: "public" } },
  ),
  // A class's bookings, each read by its owner alone.
  define("klass", { name: "text", capacity: "number" }, {}, { access: { read: "public" } }),
  define(
    "booking",
    { ownerId: "text", klassId: "reference", status: ["held", "cancelled"] },
    { klass: one("klass", "klassId") },
    { access: { ownerField: "ownerId", read: "owner", write: "owner" } },
  ),
];

function schemaOf(list: readonly CollectionDefinition[]): CollectionSchema {
  return {
    generation: "access-1",
    collections: Object.fromEntries(list.map((item) => [item.key, item])),
  };
}

const schema = schemaOf(collections);

/** The same schema with one collection's read rule replaced. */
const withRead = (key: string, read: AccessRule): CollectionSchema =>
  schemaOf(
    collections.map((item) =>
      item.key === key ? { ...item, access: { ...item.access, read } } : item,
    ),
  );

/** The same physical schema with no rule anywhere: the shape every "adds nothing" case compares to. */
const unruled = schemaOf(
  collections.map(({ access: _access, ...item }) => item as CollectionDefinition),
);

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const P_ARC = uid(1);
const P_PUB = uid(2);
const P_PUB2 = uid(3);
const P_NULL = uid(4);
const REF_A = uid(11);
const REF_B = uid(12);
const REF_M = uid(13);
const REF_J = uid(14);
const REF_N = uid(15);
const T1 = uid(21);
const T2 = uid(22);
const QA = uid(31);
const QB = uid(32);
const BA = uid(33);
const BB = uid(34);
const TA1 = uid(35);
const TA2 = uid(36);
const TB1 = uid(37);
const K1 = uid(51);
const K2 = uid(52);

const caller = (id: string, ...roles: string[]): AccessCaller => ({ id, roles });
const anon: AccessContext = { caller: null };
const signedIn = (id: string, ...roles: string[]): AccessContext => ({
  caller: caller(id, ...roles),
});
const ada = signedIn("ada");
const bob = signedIn("bob");
const acc = signedIn("acc", "accountant");
const ann = signedIn("ann", "author");

const invoice = schema.collections.invoice!;
const compile = (rule: AccessRule, who: AccessCaller | null) =>
  accessWhere(schema, invoice, rule, who);

describe("accessWhere truth table (T08-01)", () => {
  const someone = caller("ada");
  const path = "team.members.user";
  const pathWhere = (value: string) => ({
    team: { members: { some: { user: { equals: value } } } },
  });
  const owned = { ownerId: { equals: "ada" } };
  const X: AccessRule = { field: "status", equals: "sent" };
  const whereX = { status: { equals: "sent" } };
  const cases: readonly (readonly [string, AccessRule, AccessCaller | null, unknown])[] = [
    ["a: public, signed out", "public", null, true],
    ["b: authenticated, signed out", "authenticated", null, false],
    ["b: authenticated, signed in", "authenticated", someone, true],
    ["c: none, signed out", "none", null, false],
    ["c: none, signed in", "none", someone, false],
    ["d: owner, signed in", "owner", someone, owned],
    ["e: owner, signed out is false, not `is null`", "owner", null, false],
    ["$userId field, signed in", { field: "ownerId", equals: "$userId" }, someone, owned],
    ["$userId field, signed out", { field: "ownerId", equals: "$userId" }, null, false],
    ["f: literal field, signed out", X, null, whereX],
    ["f: literal field, signed in", X, someone, whereX],
    ["null literal", { field: "status", equals: null }, null, { status: { equals: null } }],
    ["g: role, no role held", { role: "accountant" }, someone, false],
    ["g: role, held", { role: "accountant" }, caller("a", "accountant"), true],
    ["g: role, signed out", { role: "accountant" }, null, false],
    ["h: role list, one held", { role: ["staff", "support"] }, caller("a", "support"), true],
    ["h: role list, none held", { role: ["staff", "support"] }, someone, false],
    ["i: author, an admin's flat list", { role: "author" }, caller("a", "admin", "author"), true],
    ["i: author, an author", { role: "author" }, caller("a", "author"), true],
    ["i: author, an app role", { role: "author" }, caller("a", "staff"), false],
    ["j: admin, an author", { role: "admin" }, caller("a", "author"), false],
    ["k: path, signed in", { path, contains: "$userId" }, someone, pathWhere("ada")],
    ["k: path, signed out", { path, contains: "$userId" }, null, false],
    ["l: path literal, signed out", { path, contains: "u1" }, null, pathWhere("u1")],
    ["l: path literal, signed in", { path, contains: "u1" }, someone, pathWhere("u1")],
    ["m: any drops false", { any: ["none", X] }, null, whereX],
    ["m: any with true", { any: ["public", X] }, null, true],
    ["m: any of nothing true", { any: ["none", { role: "a" }] }, someone, false],
    ["n: all drops true", { all: ["public", X] }, null, whereX],
    ["n: all with false", { all: ["none", X] }, null, false],
    ["n: all of nothing false", { all: ["public", "authenticated"] }, someone, true],
    ["any keeps two", { any: [X, "owner"] }, someone, { or: [whereX, owned] }],
    ["all keeps two", { all: [X, "owner"] }, someone, { and: [whereX, owned] }],
    [
      "o: nested, signed out",
      { any: [{ all: ["authenticated", { role: "staff" }] }, "owner"] },
      null,
      false,
    ],
    [
      "o: nested, no role is owner only",
      { any: [{ all: ["authenticated", { role: "staff" }] }, "owner"] },
      someone,
      owned,
    ],
    [
      "o: nested, the role passes",
      { any: [{ all: ["authenticated", { role: "staff" }] }, "owner"] },
      caller("sam", "staff"),
      true,
    ],
  ];

  it.each(cases)("%s", (_name, rule, who, expected) => {
    expect(compile(rule, who)).toEqual(expected);
  });

  it("a date literal holds epoch ms in the rule and a Date in the where", () => {
    const dated = schema.collections.dated!;
    const where = accessWhere(schema, dated, dated.access!.read!, null) as {
      at: { equals: Date };
    };
    expect(where.at.equals).toBeInstanceOf(Date);
    expect(where.at.equals.getTime()).toBe(DATED_AT);
  });

  it.each([
    ["authenticated", "authenticated"],
    ["owner", "owner"],
    ["role", { role: "author" }],
    ["$userId", { field: "ownerId", equals: "$userId" }],
    ["path", { path: "team.members.user", contains: "$userId" }],
  ] as const)("a missing caller reads as signed out: %s", (_name, rule) => {
    expect(compile(rule, undefined as never)).toBe(false);
    const open = { ...invoice, access: { read: rule, ownerField: "ownerId" } };
    expect(operationAccessWhere(schema, open, "read", {} as never)).toBe(false);
  });

  it("false renders through an empty id list, and true adds nothing", () => {
    const where = { name: { equals: "x" } };
    expect(constrainWhere(invoice, undefined, false)).toEqual({ id: { in: [] } });
    expect(constrainWhere(invoice, where, false)).toEqual({
      and: [where, { id: { in: [] } }],
    });
    expect(constrainWhere(invoice, where, true)).toBe(where);
    expect(constrainWhere(invoice, undefined, true)).toBeUndefined();
  });
});

describe("a rule on a written row", () => {
  const T1 = "abcdef00-0000-4000-8000-000000000001";
  const billed = define(
    "invoice",
    { ownerId: "text", status: "text", amount: "number", teamId: "reference" },
    { team: one("team", "teamId") },
  );
  const inTeam = { team: { members: { some: { user: { equals: "ada" } } } } };
  const owned = { ownerId: { equals: "ada" } };
  const draft = { status: { equals: "draft" } };
  const row = { ownerId: "ada", status: "sent", teamId: T1 };

  it.each([
    ["a field that holds", owned, true],
    ["a field that fails", draft, false],
    ["a relation can't be told", inTeam, undefined],
    ["and: one false settles it", { and: [inTeam, draft] }, false],
    ["and: true and unknown", { and: [inTeam, owned] }, undefined],
    ["and: all true", { and: [owned, { teamId: { equals: T1.toUpperCase() } }] }, true],
    ["or: one true settles it", { or: [inTeam, owned] }, true],
    ["or: false and unknown", { or: [inTeam, draft] }, undefined],
    ["or: all false", { or: [draft, { ownerId: { equals: "bob" } }] }, false],
    ["a nested tree", { and: [{ or: [draft, owned] }, { or: [draft, inTeam] }] }, undefined],
    ["an operator a rule never compiles to", { amount: { greater_than: 1 } }, undefined],
  ])("%s", (_name, where, expected) => {
    expect(rowVerdict(billed, where, row)).toBe(expected);
  });

  it("a json value is the database's to compare, even when it looks equal", () => {
    const json = {
      ...billed,
      fields: { ...billed.fields, doc: { physicalName: "doc", kind: "json" as const } },
    };
    expect(rowVerdict(json, { doc: { equals: { a: 1 } } }, { doc: { a: 1 } })).toBeUndefined();
    expect(rowVerdict(json, { doc: { equals: null } }, { doc: null })).toBeUndefined();
  });

  it("a date is compared by its instant, and one that is no Date is left to the database", () => {
    const dated = schema.collections.dated!;
    const where = { at: { equals: new Date(DATED_AT) } };
    expect(rowVerdict(dated, where, { at: new Date(DATED_AT) })).toBe(true);
    expect(rowVerdict(dated, where, { at: new Date(DATED_AT + 1) })).toBe(false);
    expect(rowVerdict(dated, where, { at: new Date(DATED_AT).toISOString() })).toBeUndefined();
  });

  it("names the root's own fields, and no relation's", () => {
    expect(
      ruleRowFields(billed, { or: [inTeam, { and: [owned, draft] }, { id: { equals: T1 } }] }),
    ).toEqual(["ownerId", "status", "id"]);
    expect(ruleRowFields(billed, inTeam)).toEqual([]);
  });

  it.each([
    ["no key it reads", owned, ["amount"], undefined],
    ["a field it reads", owned, ["ownerId"], owned],
    ["a relation's stored key", inTeam, ["teamId"], inTeam],
    ["a relation whose key isn't named", inTeam, ["ownerId"], undefined],
    ["and: only the changed side is left", { and: [owned, inTeam] }, ["ownerId"], owned],
    ["and: neither side", { and: [owned, inTeam] }, ["amount"], undefined],
    ["and: both", { and: [owned, inTeam] }, ["ownerId", "teamId"], { and: [owned, inTeam] }],
    [
      "or: an unchanged branch stays beside a changed one",
      { or: [owned, inTeam] },
      ["ownerId"],
      { or: [owned, inTeam] },
    ],
    ["or: none changed", { or: [owned, inTeam] }, ["amount"], undefined],
    [
      "and of or: only the changed or",
      { and: [{ or: [owned, draft] }, inTeam] },
      ["status"],
      { or: [owned, draft] },
    ],
  ] as const)("what a write can still fail: %s", (_name, where, changed, expected) => {
    expect(changedPart(billed, where as never, new Set(changed))).toEqual(expected);
  });

  it("a to-many relation joins from the row's id, which no data key names", () => {
    const team = define("team", { name: "text" }, { members: many("member", "teamId") });
    const members = { members: { some: { user: { equals: "ada" } } } };
    expect(changedPart(team, members, new Set(["name"]))).toBeUndefined();
  });
});

describe("accessRuleFor", () => {
  it("a named key beats write, write covers the rest, and read has no fallback", () => {
    const access: CollectionAccess = { create: "authenticated", write: "owner" };
    expect(accessRuleFor(access, "create")).toBe("authenticated");
    expect(accessRuleFor(access, "update")).toBe("owner");
    expect(accessRuleFor(access, "remove")).toBe("owner");
    expect(accessRuleFor(access, "read")).toBe("none");
  });

  it("a missing key is none once access is present", () => {
    expect(accessRuleFor({}, "read")).toBe("none");
    expect(accessRuleFor({ read: "public" }, "update")).toBe("none");
  });
});

interface Engine {
  readonly dialect: CollectionDialect;
  readonly tables: Readonly<Record<string, unknown>>;
  query(text: string, params: readonly unknown[]): Promise<readonly unknown[]>;
  insert(table: string, row: Row): Promise<void>;
  clear(table: string): Promise<void>;
  close(): Promise<void>;
}

const PG_TYPES: Readonly<Record<string, string>> = {
  uuid: "uuid",
  reference: "uuid",
  text: "text",
  enum: "text",
  number: "double precision",
  boolean: "boolean",
  date: "timestamptz",
};
const SQLITE_TYPES: Readonly<Record<string, string>> = {
  uuid: "text",
  reference: "text",
  text: "text",
  enum: "text",
  number: "real",
  boolean: "integer",
  date: "integer",
};

function ddlOf(types: Readonly<Record<string, string>>): string[] {
  return collections.map(
    (item) =>
      `create table "${item.key}" (${Object.entries(item.fields)
        .map(([name, field]) => `"${name}" ${types[field.kind]}`)
        .join(", ")})`,
  );
}

function pgTables(): Readonly<Record<string, unknown>> {
  const column = (kind: string, name: string): PgColumnBuilder => {
    if (kind === "uuid" || kind === "reference") return uuid(name);
    if (kind === "number") return doublePrecision(name);
    if (kind === "boolean") return boolean(name);
    if (kind === "date") return timestamp(name, { withTimezone: true });
    return text(name);
  };
  return Object.fromEntries(
    collections.map((item) => [
      item.key,
      pgTable(
        item.key,
        Object.fromEntries(
          Object.entries(item.fields).map(([name, field]) => [name, column(field.kind, name)]),
        ),
      ),
    ]),
  );
}

const engines: Readonly<Record<"PostgreSQL" | "SQLite", () => Promise<Engine>>> = {
  async PostgreSQL() {
    const fixture = await openSharedTestPostgresDatabase(pg.Client);
    const client = new pg.Client(fixture.config);
    await client.connect();
    await client.query(ddlOf(PG_TYPES).join(";\n"));
    return {
      dialect: pgDialect,
      tables: pgTables(),
      query: async (text, values) =>
        (await client.query({ text, values: [...values], rowMode: "array" })).rows,
      async insert(table, row) {
        const keys = Object.keys(row);
        await client.query(
          `insert into "${table}" (${keys.map((key) => `"${key}"`).join(", ")}) values (${keys
            .map((_, index) => `$${index + 1}`)
            .join(", ")})`,
          Object.values(row),
        );
      },
      async clear(table) {
        await client.query(`delete from "${table}"`);
      },
      async close() {
        await client.end();
        await fixture.close();
      },
    };
  },
  async SQLite() {
    const db = new DatabaseSync(":memory:");
    db.exec(ddlOf(SQLITE_TYPES).join(";\n"));
    const stored = (value: unknown) =>
      value instanceof Date ? value.getTime() : typeof value === "boolean" ? Number(value) : value;
    return {
      dialect: sqliteDialect,
      tables: sqliteDialect.tablesOf(schema),
      async query(text, values) {
        const statement = db.prepare(text);
        statement.setReturnArrays(true);
        return statement.all(...(values as never[]));
      },
      async insert(table, row) {
        const keys = Object.keys(row);
        db.prepare(
          `insert into "${table}" (${keys.map((key) => `"${key}"`).join(", ")}) values (${keys
            .map(() => "?")
            .join(", ")})`,
        ).run(...(Object.values(row).map(stored) as never[]));
      },
      async clear(table) {
        db.exec(`delete from "${table}"`);
      },
      async close() {
        db.close();
      },
    };
  },
};

describe.each(["PostgreSQL", "SQLite"] as const)("access rules on %s", (engineName) => {
  let engine: Engine;
  const statements: CollectionStatement[] = [];
  const port: CollectionOperationPort = {
    async transaction(run) {
      return run(port);
    },
    async query(statement) {
      statements.push(statement);
      return engine.query(statement.sql, statement.params);
    },
    insert: () => {
      throw new Error("read-only");
    },
    insertMany: () => {
      throw new Error("read-only");
    },
    update: () => {
      throw new Error("read-only");
    },
    remove: () => {
      throw new Error("read-only");
    },
  };

  beforeAll(async () => {
    engine = await engines[engineName]();
  }, 60_000);
  afterAll(async () => {
    await engine?.close();
  });

  async function seed(rows: Readonly<Record<string, readonly Row[]>>): Promise<void> {
    for (const item of collections) await engine.clear(item.key);
    for (const [table, list] of Object.entries(rows))
      for (const row of list) await engine.insert(table, row);
  }

  /** The production entry, with the binding's reader set directly as the brief's T07 will. */
  function run(
    context: AccessContext,
    method: CollectionMethod | "relationshipOptions",
    input: unknown,
    on: CollectionSchema = schema,
  ): Promise<unknown> {
    statements.length = 0;
    installCollectionDatabase({
      schema: on,
      entities: [],
      tables: engine.tables,
      port,
      dialect: engine.dialect,
      accessContext: () => context,
    });
    return runInstalledCollectionOperation(method, input);
  }

  const find = async (
    context: AccessContext,
    collection: string,
    input: Row = {},
    on: CollectionSchema = schema,
  ) => (await run(context, "find", { collection, ...input }, on)) as Row[];
  const names = async (
    context: AccessContext,
    collection: string,
    where: Row,
    field = "name",
    on: CollectionSchema = schema,
  ) => (await find(context, collection, { where }, on)).map((row) => row[field]);

  async function refused(work: Promise<unknown>, code: string): Promise<void> {
    await expect(work).rejects.toMatchObject({ code });
  }

  const F1_POSTS = [
    { id: P_ARC, title: "archived", title2: "archived test", visibility: "archived" },
    { id: P_PUB, title: "public", title2: "public test", visibility: "public" },
    { id: P_NULL, title: "unset" },
  ];

  describe("the operation table, for signed out, a non-author and an author", () => {
    const who = { anon, ada, ann };
    function cases(
      name: string,
      query: (context: AccessContext) => Promise<unknown>,
      expected: Readonly<Record<keyof typeof who, unknown>>,
    ): void {
      it.each(["anon", "ada", "ann"] as const)(`${name}: %s`, async (caller) => {
        expect(await query(who[caller])).toEqual(expected[caller]);
      });
    }

    beforeAll(async () => {
      await seed({
        queue: [
          { id: QA, name: "aq" },
          { id: QB, name: "zq" },
        ],
        qmember: [
          { id: uid(41), queueId: QA, user: "ada" },
          { id: uid(42), queueId: QB, user: "bob" },
        ],
        board: [
          { id: BA, name: "ba", queueId: QA },
          { id: BB, name: "bb", queueId: QB },
        ],
        ticket: [
          { id: TA1, subject: "a1", state: "open", points: 1, queueId: QA, boardId: BA },
          { id: TA2, subject: "a2", state: "closed", points: 2, queueId: QA, boardId: BA },
          { id: TB1, subject: "b1", state: "held", points: 4, queueId: QB, boardId: BA },
        ],
      });
    });

    const subjects = (rows: unknown) => (rows as Row[]).map((row) => row.subject);
    cases("find", async (context) => subjects(await find(context, "ticket")), {
      anon: [],
      ada: ["a1", "a2"],
      ann: ["a1", "a2", "b1"],
    });
    cases(
      "findOne",
      async (context) => {
        const row = (await run(context, "findOne", {
          collection: "ticket",
          where: { state: { equals: "held" } },
        })) as Row | null;
        return row?.subject ?? null;
      },
      { anon: null, ada: null, ann: "b1" },
    );
    cases(
      "findById",
      async (context) => {
        const row = (await run(context, "findById", {
          collection: "ticket",
          id: TA1,
        })) as Row | null;
        return row?.subject ?? null;
      },
      { anon: null, ada: "a1", ann: "a1" },
    );
    cases("count", (context) => run(context, "count", { collection: "ticket" }), {
      anon: 0,
      ada: 2,
      ann: 3,
    });
    cases(
      "aggregate",
      (context) =>
        run(context, "aggregate", {
          collection: "ticket",
          measures: { total: { sum: "points" }, rows: { count: true } },
        }),
      {
        anon: [{ total: null, rows: 0 }],
        ada: [{ total: 3, rows: 2 }],
        ann: [{ total: 7, rows: 3 }],
      },
    );
    cases(
      "distinct",
      (context) => run(context, "distinct", { collection: "ticket", field: "state" }),
      {
        anon: [],
        ada: ["closed", "open"],
        ann: ["closed", "held", "open"],
      },
    );
    cases(
      "select level",
      async (context) =>
        find(context, "board", {
          select: {
            name: true,
            queueId: true,
            queue: { select: { name: true } },
            tickets: { select: { subject: true } },
          },
        }),
      {
        anon: [
          { name: "ba", queueId: QA, queue: null, tickets: [] },
          { name: "bb", queueId: QB, queue: null, tickets: [] },
        ],
        ada: [
          {
            name: "ba",
            queueId: QA,
            queue: { name: "aq" },
            tickets: [{ subject: "a1" }, { subject: "a2" }],
          },
          { name: "bb", queueId: QB, queue: null, tickets: [] },
        ],
        ann: [
          {
            name: "ba",
            queueId: QA,
            queue: { name: "aq" },
            tickets: [{ subject: "a1" }, { subject: "a2" }, { subject: "b1" }],
          },
          { name: "bb", queueId: QB, queue: { name: "zq" }, tickets: [] },
        ],
      },
    );
    cases(
      "labels",
      async (context) => (await find(context, "board", { labels: true })).map((row) => row._labels),
      {
        anon: [{}, {}],
        ada: [{ queueId: { label: "aq", collection: "queue", field: "name" } }, {}],
        ann: [
          { queueId: { label: "aq", collection: "queue", field: "name" } },
          { queueId: { label: "zq", collection: "queue", field: "name" } },
        ],
      },
    );
    // A ticket the caller cannot read is in no total; the rollup's own where narrows what is left.
    cases(
      "rollups",
      async (context) =>
        (
          await find(context, "board", {
            select: { id: true },
            rollups: {
              live: {
                from: "ticket",
                on: "boardId",
                sum: "points",
                where: { state: { in: ["open", "held"] } },
              },
              n: { from: "ticket", on: "boardId", count: true },
              low: { from: "ticket", on: "boardId", min: "points" },
              mean: { from: "ticket", on: "boardId", average: "points" },
              // A pick reads a stored field: only from the records the caller may read.
              top: { from: "ticket", on: "boardId", latest: "subject", by: "points" },
            },
          })
        ).map((row) => row._rollups),
      {
        anon: [
          { live: 0, n: 0, low: null, mean: null, top: null },
          { live: 0, n: 0, low: null, mean: null, top: null },
        ],
        ada: [
          { live: 1, n: 2, low: 1, mean: 1.5, top: "a2" },
          { live: 0, n: 0, low: null, mean: null, top: null },
        ],
        ann: [
          { live: 5, n: 3, low: 1, mean: 7 / 3, top: "b1" },
          { live: 0, n: 0, low: null, mean: null, top: null },
        ],
      },
    );
    cases(
      "where across a to-one",
      (context) => names(context, "board", { queue: { name: { in: ["aq", "zq"] } } }),
      { anon: [], ada: ["ba"], ann: ["ba", "bb"] },
    );
    cases(
      "where across some",
      (context) => names(context, "board", { tickets: { some: { subject: { equals: "b1" } } } }),
      { anon: [], ada: [], ann: ["ba"] },
    );
    cases(
      "where across none",
      (context) => names(context, "board", { tickets: { none: { subject: { equals: "b1" } } } }),
      { anon: ["ba", "bb"], ada: ["ba", "bb"], ann: ["bb"] },
    );
    cases(
      "every",
      (context) => names(context, "board", { tickets: { every: { points: { less_than: 3 } } } }),
      { anon: ["ba", "bb"], ada: ["ba", "bb"], ann: ["bb"] },
    );
    cases(
      "label sort",
      async (context) =>
        (await find(context, "board", { labels: true, sort: [{ queueId: "asc" }] })).map(
          (row) => row.name,
        ),
      // Signed out both queues sort by id. Ada's visible "aq" sorts after the hidden queue's id.
      { anon: ["ba", "bb"], ada: ["bb", "ba"], ann: ["ba", "bb"] },
    );
    cases(
      "relationshipOptions",
      (context) => run(context, "relationshipOptions", { collection: "board", field: "queueId" }),
      {
        anon: [],
        ada: [{ value: QA, label: "aq" }],
        ann: [
          { value: QA, label: "aq" },
          { value: QB, label: "zq" },
        ],
      },
    );

    it("a binding's reader is read once per operation", async () => {
      let reads = 0;
      installCollectionDatabase({
        schema,
        entities: [],
        tables: engine.tables,
        port,
        dialect: engine.dialect,
        accessContext: () => {
          reads += 1;
          return ada;
        },
      });
      await runInstalledCollectionOperation("find", { collection: "ticket" });
      expect(reads).toBe(1);
      await runInstalledCollectionOperation("relationshipOptions", {
        collection: "board",
        field: "queueId",
      });
      expect(reads).toBe(2);
    });

    it.each([
      ["undefined", undefined],
      ["null", null],
      ["another string", "on"],
      ["an empty object", {}],
      ["an undefined caller", { caller: undefined }],
      ["a caller with no id", { caller: { roles: [] } }],
      ["a caller with no roles", { caller: { id: "ada" } }],
      ["a numeric id", { caller: { id: 1, roles: [] } }],
      ["an empty id", { caller: { id: "", roles: [] } }],
      ["roles that are not a list", { caller: { id: "ada", roles: "author" } }],
    ])(
      "a reader returning %s refuses KST_WORKER_INVOCATION_ACCESS_MISSING",
      async (_name, value) => {
        statements.length = 0;
        installCollectionDatabase({
          schema,
          entities: [],
          tables: engine.tables,
          port,
          dialect: engine.dialect,
          accessContext: () => value as never,
        });
        await refused(
          runInstalledCollectionOperation("find", { collection: "ticket" }),
          "KST_WORKER_INVOCATION_ACCESS_MISSING",
        );
        await refused(
          runInstalledCollectionOperation("relationshipOptions", {
            collection: "board",
            field: "queueId",
          }),
          "KST_WORKER_INVOCATION_ACCESS_MISSING",
        );
        expect(statements).toEqual([]);
      },
    );

    it("no reader on the binding is off", async () => {
      installCollectionDatabase({
        schema,
        entities: [],
        tables: engine.tables,
        port,
        dialect: engine.dialect,
      });
      expect(await runInstalledCollectionOperation("count", { collection: "ticket" })).toBe(3);
    });
  });

  // A class's spots left count every booking, while each caller reads only their own bookings.
  describe('a count: "all" rollup counts the linked records the caller cannot read', () => {
    beforeAll(async () => {
      await seed({
        klass: [
          { id: K1, name: "yoga", capacity: 3 },
          { id: K2, name: "spin", capacity: 2 },
        ],
        booking: [
          { id: uid(61), ownerId: "ada", klassId: K1, status: "held" },
          { id: uid(62), ownerId: "bob", klassId: K1, status: "held" },
          { id: uid(63), ownerId: "bob", klassId: K1, status: "cancelled" },
        ],
      });
    });
    const rollups = {
      booked: { from: "booking", on: "klassId", count: "all" },
      held: { from: "booking", on: "klassId", count: "all", where: { status: "held" } },
      mine: { from: "booking", on: "klassId", count: true },
    };

    it.each([
      ["signed out", anon, 0],
      ["ada", ada, 1],
      ["bob", bob, 2],
      ["rules off", "off" as const, 3],
    ])(
      "%s: every booking counts; a count: true counts only the readable ones",
      async (_name, who, mine) => {
        expect(
          (await find(who, "klass", { select: { name: true }, rollups })).map(
            (row) => row._rollups,
          ),
        ).toEqual([
          { booked: 3, held: 2, mine },
          { booked: 0, held: 0, mine: 0 },
        ]);
        const one = (await run(who, "findById", { collection: "klass", id: K1, rollups })) as Row;
        expect(one._rollups).toEqual({ booked: 3, held: 2, mine });
      },
    );

    it("the rows themselves still take the rule", async () => {
      expect((await find(ada, "booking")).map((row) => row.ownerId)).toEqual(["ada"]);
    });

    it("its correlated subquery reads no rule, so the reach holds only its table", async () => {
      await run(ada, "find", {
        collection: "board",
        select: { id: true },
        rollups: { n: { from: "ticket", on: "boardId", count: "all" } },
      });
      expect(statements[0]!.reach.reads).toEqual(["board", "ticket"]);
    });

    it("a rollup's count takes true or all, and an aggregate's only true", async () => {
      await refused(
        find(ada, "klass", { rollups: { n: { from: "booking", on: "klassId", count: "every" } } }),
        INVALID_COLLECTION_OPERATION,
      );
      await refused(
        run(ada, "aggregate", { collection: "booking", measures: { n: { count: "all" } } }),
        INVALID_COLLECTION_OPERATION,
      );
    });
  });

  describe("the same-document oracle across a relation (T08-02 to T08-11)", () => {
    const LINK = (post: string, id: number) => ({ id: uid(id), refId: REF_M, postId: post });
    beforeAll(async () => {
      await seed({
        post: F1_POSTS.map((post) => (post.id === P_NULL ? post : { ...post, referenceId: REF_J })),
        postRef: [
          { id: REF_A, name: "refA", singlePostId: P_ARC },
          { id: REF_B, name: "refB", singlePostId: P_PUB },
          { id: REF_M, name: "refM" },
          { id: REF_J, name: "refJ" },
          { id: REF_N, name: "refN", singlePostId: P_NULL },
        ],
        postLink: [LINK(P_ARC, 51), LINK(P_PUB, 52)],
      });
    });

    it("T08-02: has-one, hidden target", async () => {
      const where = (title: string) => ({ singlePost: { title: { equals: title } } });
      expect(await names(anon, "postRef", where("archived"))).toEqual([]);
      expect(await names(ada, "postRef", where("archived"))).toEqual(["refA"]);
      expect(await names(anon, "postRef", where("public"))).toEqual(["refB"]);
    });

    it("T08-03: has-many, the filter field is the hidden row's", async () => {
      const where = { links: { some: { post: { title: { equals: "archived" } } } } };
      expect(await names(anon, "postRef", where)).toEqual([]);
      expect(await names(ada, "postRef", where)).toEqual(["refM"]);
    });

    const another = { links: { some: { post: { title2: { equals: "archived test" } } } } };
    it("T08-04: the rule and the filter must hold on one row", async () => {
      // P-pub satisfies the rule and P-arc the filter, so two `exists` clauses would return refM.
      expect(await names(anon, "postRef", another)).toEqual([]);
      expect(await names(ada, "postRef", another)).toEqual(["refM"]);
    });

    it.each([
      ["or", { or: [another, { name: { equals: "none" } }] }],
      ["and", { and: [another, { name: { exists: true } }] }],
      ["nested", { and: [{ or: [{ and: [another] }] }] }],
    ])("T08-05: the oracle survives %s", async (_name, where) => {
      expect(await names(anon, "postRef", where)).toEqual([]);
      expect(await names(ada, "postRef", where)).toEqual(["refM"]);
    });

    it("T08-06: a join", async () => {
      const where = (title: string) => ({ joinedPosts: { some: { title: { equals: title } } } });
      expect(await names(anon, "postRef", where("archived"))).toEqual([]);
      expect(await names(ada, "postRef", where("archived"))).toEqual(["refJ"]);
      expect(await names(anon, "postRef", where("public"))).toEqual(["refJ"]);
    });

    it("T08-07: two hops, the rule at the far hop only", async () => {
      expect(
        await names(anon, "postRef", {
          links: { some: { post: { title: { equals: "public" } } } },
        }),
      ).toEqual(["refM"]);
    });

    it("T08-11: a rule that evaluates to SQL NULL hides", async () => {
      expect((await find(anon, "post")).map((row) => row.title)).toEqual(["public"]);
      expect(await names(anon, "postRef", { singlePost: { title: { equals: "unset" } } })).toEqual(
        [],
      );
      expect(await names(ada, "postRef", { singlePost: { title: { equals: "unset" } } })).toEqual([
        "refN",
      ]);
    });

    it("a to-one followed by another hop takes the rule at the far hop", async () => {
      const links = async (context: AccessContext, where: Row) =>
        (await find(context, "postLink", { where })).length;
      // refA.singlePost is the hidden P-arc, and the `ref` hop itself is public.
      const farToOne = { ref: { singlePost: { title: { equals: "archived" } } } };
      await seed({
        post: F1_POSTS.map((post) => ({ ...post, referenceId: REF_A })),
        postRef: [{ id: REF_A, name: "refA", singlePostId: P_ARC }],
        postLink: [{ id: uid(53), refId: REF_A, postId: P_PUB }],
      });
      expect(await links(anon, farToOne)).toBe(0);
      expect(await links(ada, farToOne)).toBe(1);
      const farSome = { ref: { joinedPosts: { some: { title: { equals: "archived" } } } } };
      expect(await links(anon, farSome)).toBe(0);
      expect(await links(ada, farSome)).toBe(1);
    });

    it("a select two levels down takes each target's rule", async () => {
      const select = {
        ref: {
          select: {
            singlePost: { select: { title: true } },
            joinedPosts: { select: { title: true } },
          },
        },
      };
      expect(await find(anon, "postLink", { select })).toEqual([
        { ref: { singlePost: null, joinedPosts: [{ title: "public" }] } },
      ]);
      expect(await find(ada, "postLink", { select })).toEqual([
        {
          ref: {
            singlePost: { title: "archived" },
            joinedPosts: [{ title: "archived" }, { title: "public" }, { title: "unset" }],
          },
        },
      ]);
    });

    it("a select level's where takes the target's rule across a relation", async () => {
      const select = {
        id: true,
        links: { where: { post: { title: { equals: "public" } } }, select: { id: true } },
      };
      await seed({
        post: F1_POSTS,
        postRef: [{ id: REF_A, name: "refA" }],
        postLink: [
          { id: uid(54), refId: REF_A, postId: P_PUB },
          { id: uid(55), refId: REF_A, postId: P_ARC },
        ],
      });
      const hidden = {
        id: true,
        links: { where: { post: { title: { equals: "archived" } } }, select: { id: true } },
      };
      expect(await find(anon, "postRef", { select })).toEqual([
        { id: REF_A, links: [{ id: uid(54) }] },
      ]);
      expect(await find(anon, "postRef", { select: hidden })).toEqual([{ id: REF_A, links: [] }]);
      expect(await find(ada, "postRef", { select: hidden })).toEqual([
        { id: REF_A, links: [{ id: uid(55) }] },
      ]);
    });

    it("T08-08 and T08-09: self reference, each alias carries its own rule", async () => {
      const [parentA, parentB, childA, childB, childC] = [61, 62, 63, 64, 65].map(uid);
      await seed({
        node: [
          { id: parentA, label: "target", isPublic: false },
          { id: parentB, label: "target", isPublic: true },
          { id: childA, label: "childA", isPublic: true, parentId: parentA },
          { id: childB, label: "childB", isPublic: true, parentId: parentB },
          { id: childC, label: "childC", isPublic: false, parentId: parentB },
        ],
      });
      const where = { parent: { label: { equals: "target" } } };
      expect(await names(anon, "node", where, "label")).toEqual(["childB"]);
      expect(await names(ada, "node", where, "label")).toEqual(["childA", "childB", "childC"]);
    });

    it("T08-10: a root rule is not applied to the target's path", async () => {
      await seed({
        sectionDoc: [
          { id: uid(71), name: "x", status: "open" },
          { id: uid(72), name: "x", status: "closed" },
          { id: uid(73), name: "x", status: "open" },
        ],
        page: [
          { id: uid(74), name: "pageA", status: "published", sectionId: uid(71) },
          { id: uid(75), name: "pageB", status: "published", sectionId: uid(72) },
          { id: uid(76), name: "pageC", status: "draft", sectionId: uid(73) },
        ],
      });
      const where = { section: { name: { equals: "x" } } };
      expect(await names(anon, "page", where)).toEqual(["pageA"]);
      expect(await names(ada, "page", where)).toEqual(["pageA", "pageB", "pageC"]);
    });
  });

  describe("some, none and every (T08-12 to T08-16)", () => {
    const [R1, R2, R3, R4, V1, H1, H2, V2] = [81, 82, 83, 84, 85, 86, 87, 88].map(uid);
    beforeAll(async () => {
      await seed({
        postRef: [
          { id: R1, name: "R1" },
          { id: R2, name: "R2" },
          { id: R3, name: "R3" },
          { id: R4, name: "R4" },
        ],
        post: [
          { id: V1, title: "a", visibility: "public", referenceId: R1 },
          { id: H1, title: "b", visibility: "archived", referenceId: R1 },
          { id: H2, title: "b", visibility: "archived", referenceId: R2 },
          { id: V2, title: "b", visibility: "public", referenceId: R4 },
        ],
      });
    });

    it("T08-12: some matches no hidden row", async () => {
      const where = { joinedPosts: { some: { title: { equals: "b" } } } };
      expect(await names(anon, "postRef", where)).toEqual(["R4"]);
      expect(await names(ada, "postRef", where)).toEqual(["R1", "R2", "R4"]);
    });

    it("T08-13: none ignores a hidden row", async () => {
      const where = { joinedPosts: { none: { title: { equals: "b" } } } };
      expect(await names(anon, "postRef", where)).toEqual(["R1", "R2", "R3"]);
      expect(await names(ada, "postRef", where)).toEqual(["R3"]);
    });

    const every = { joinedPosts: { every: { title: { equals: "a" } } } };
    it("T08-14: a hidden row that violates the condition leaves every true", async () => {
      // R1 holds V1 "a" and hidden H1 "b". R2 holds only hidden H2 "b".
      const rows = await names(anon, "postRef", every);
      expect(rows).toContain("R1");
      expect(rows).toContain("R2");
    });

    it("T08-14: a visible row that violates the condition makes every false", async () => {
      // R4 holds visible V2 "b"; signed in, H1 is visible too, so R1 fails as well.
      expect(await names(anon, "postRef", every)).toEqual(["R1", "R2", "R3"]);
      expect(await names(ada, "postRef", every)).toEqual(["R3"]);
    });

    it("every's rule sits outside the negation, in the statement", async () => {
      await names(anon, "postRef", every);
      const text = statements[0]!.sql;
      const quantifier = text.slice(text.indexOf("not (exists"));
      expect(quantifier.indexOf("visibility")).toBeLessThan(quantifier.indexOf("not (("));
    });

    it("T08-15: a target whose rule is constant false", async () => {
      await seed({
        postRef: [
          { id: REF_M, name: "refM" },
          { id: REF_J, name: "refJ" },
        ],
        post: [{ id: P_PUB, title: "public", visibility: "public" }],
        postLink: [{ id: uid(89), refId: REF_M, postId: P_PUB }],
      });
      const closed = withRead("postLink", "none");
      const quantified = (mode: string) => ({
        links: { [mode]: { postId: { equals: P_PUB } } },
      });
      for (const context of [anon, ada]) {
        expect(await names(context, "postRef", quantified("every"), "name", closed)).toEqual([
          "refM",
          "refJ",
        ]);
        expect(await names(context, "postRef", quantified("some"), "name", closed)).toEqual([]);
        expect(await names(context, "postRef", quantified("none"), "name", closed)).toEqual([
          "refM",
          "refJ",
        ]);
      }
    });

    it("T08-11: every stays two-valued over a null title and a null rule column", async () => {
      const [RV, RH, RN, V, H, N] = [92, 93, 94, 95, 96, 97].map(uid);
      await seed({
        postRef: [
          { id: RV, name: "RV" },
          { id: RH, name: "RH" },
          { id: RN, name: "RN" },
        ],
        post: [
          { id: V, visibility: "public", referenceId: RV },
          { id: H, visibility: "archived", referenceId: RH },
          { id: N, title: "x", referenceId: RN },
        ],
      });
      const where = { joinedPosts: { every: { title: { equals: "a" } } } };
      // V is visible and its null title is no "a", so RV fails. H is hidden, and so is N, whose
      // rule column is null: a rule that read as unknown under `not` would change these.
      expect(await names(anon, "postRef", where)).toEqual(["RH", "RN"]);
      expect(await names(ada, "postRef", where)).toEqual([]);
      expect(
        (await find(anon, "post", { where: { title: { not_equals: "a" } } })).map((row) => row.id),
      ).toEqual([V]);
    });

    it("T08-16: a hidden to-one below every fails its condition", async () => {
      await seed({
        postRef: [{ id: REF_M, name: "refM" }],
        post: F1_POSTS,
        postLink: [
          { id: uid(90), refId: REF_M, postId: P_PUB },
          { id: uid(91), refId: REF_M, postId: P_ARC },
        ],
      });
      const where = { links: { every: { post: { title: { equals: "public" } } } } };
      expect(await names(anon, "postRef", where)).toEqual([]);
      expect(await names(ada, "postRef", where)).toEqual([]);
    });
  });

  describe("sort as an oracle (T08-17 to T08-22)", () => {
    const [RA, RB, RC] = [101, 102, 103].map(uid);
    async function seedSort(archivedTitle: string): Promise<void> {
      await seed({
        post: [
          { id: P_ARC, title: archivedTitle, visibility: "archived" },
          { id: P_PUB, title: "m", visibility: "public" },
          { id: P_PUB2, title: "z", visibility: "public" },
        ],
        postRef: [
          { id: RA, name: "R-a", singlePostId: P_ARC },
          { id: RB, name: "R-b", singlePostId: P_PUB },
          { id: RC, name: "R-c", singlePostId: P_PUB2 },
        ],
      });
    }
    const sorted = async (context: AccessContext, extra: Row = {}) =>
      (
        await find(context, "postRef", { labels: true, sort: [{ singlePostId: "asc" }], ...extra })
      ).map((row) => row.name);

    it("T08-17: a dotted relation path is not a sort key", async () => {
      for (const context of [anon, ada])
        await refused(
          find(context, "postRef", { sort: [{ "singlePost.title": "asc" }] }),
          INVALID_COLLECTION_OPERATION,
        );
    });

    it("T08-18: a hidden text title sorts by stored id, with no label", async () => {
      await seedSort("zzz");
      // Its id text sorts before any title here, where the title "zzz" would sort last.
      expect(await sorted(anon)).toEqual(["R-a", "R-b", "R-c"]);
      expect(await sorted(ada)).toEqual(["R-b", "R-c", "R-a"]);
      const rows = await find(anon, "postRef", { labels: true, sort: [{ singlePostId: "asc" }] });
      expect(rows[0]!._labels).toEqual({});
      expect(rows[1]!._labels).toEqual({
        singlePostId: { label: "m", collection: "post", field: "title" },
      });
    });

    it("T08-19 and T08-21: the order and a limit say nothing about a hidden title", async () => {
      await seedSort("a");
      const anonA = await sorted(anon);
      const limitedA = await sorted(anon, { limit: 1 });
      const adaA = await sorted(ada);
      await seedSort("zzz");
      expect(await sorted(anon)).toEqual(anonA);
      expect(await sorted(anon, { limit: 1 })).toEqual(limitedA);
      expect(await sorted(ada)).not.toEqual(adaA);
    });

    it("T08-20: a hidden non-text title sorts as null", async () => {
      const [S1, S2, S3, H1, H2, H3] = [111, 112, 113, 114, 115, 116].map(uid);
      await seed({
        scored: [
          { id: S1, rank: 5, open: true },
          { id: S2, rank: 1, open: false },
          { id: S3, open: true },
        ],
        holder: [
          { id: H1, name: "h1", scoredId: S1 },
          { id: H2, name: "h2", scoredId: S2 },
          { id: H3, name: "h3", scoredId: S3 },
        ],
      });
      const order = async (context: AccessContext) =>
        (await find(context, "holder", { labels: true, sort: [{ scoredId: "asc" }] })).map(
          (row) => row.name,
        );
      // Rank 1 would sort first. Hidden, it ties with S3's null title and falls to the stored key.
      expect(await order("off")).toEqual(["h2", "h1", "h3"]);
      expect(await order(anon)).toEqual(["h1", "h2", "h3"]);
    });

    it("T08-22: a titleless target under a rule", async () => {
      const [P1, P2, H1, H2] = [121, 122, 123, 124].map(uid);
      await seed({
        plain: [
          { id: P1, open: true },
          { id: P2, open: false },
        ],
        holder: [
          { id: H1, name: "h1", plainId: P2 },
          { id: H2, name: "h2", plainId: P1 },
        ],
      });
      const rows = await find(anon, "holder", { labels: true, sort: [{ plainId: "asc" }] });
      expect(statements[0]!.sql).not.toContain("undefined");
      expect(rows.map((row) => [row.name, row._labels])).toEqual([
        ["h2", { plainId: { label: P1, collection: "plain" } }],
        ["h1", {}],
      ]);
      expect(statements[0]!.reach.reads).toContain("plain");
    });
  });

  describe("a nested select level (T08-23 to T08-28)", () => {
    beforeAll(async () => {
      await seed({
        post: [
          { ...F1_POSTS[0]!, referenceId: REF_J },
          { ...F1_POSTS[1]!, referenceId: REF_J },
        ],
        postRef: [{ id: REF_J, name: "refJ", singlePostId: P_ARC }],
      });
    });
    const joined = async (context: AccessContext, level: Row, on?: CollectionSchema) =>
      (await find(context, "postRef", { select: { id: true, joinedPosts: level } }, on))[0]!
        .joinedPosts;

    it("T08-23: a caller's where meets the rule", async () => {
      const level = { where: { title: { equals: "archived" } }, select: { title: true } };
      expect(await joined(anon, level)).toEqual([]);
      expect(await joined(ada, level)).toEqual([{ title: "archived" }]);
    });

    it("T08-24: the rule stays outside the caller's or", async () => {
      const level = {
        where: { or: [{ title: { equals: "public" } }, { visibility: { equals: "archived" } }] },
        select: { title: true },
      };
      expect(await joined(anon, level)).toEqual([{ title: "public" }]);
    });

    it("T08-25: a filter on the rule's own column keeps both", async () => {
      const where = { visibility: { equals: "archived" } };
      expect(await names(anon, "post", where, "title")).toEqual([]);
      expect(await names(ada, "post", where, "title")).toEqual(["archived"]);
    });

    it("T08-26: limit applies after the rule", async () => {
      const level = { limit: 1, select: { id: true } };
      expect(await joined(anon, level)).toEqual([{ id: P_PUB }]);
      expect(await joined(ada, level)).toEqual([{ id: P_ARC }]);
    });

    it("T08-27: a target whose rule is constant false", async () => {
      const closed = withRead("post", "none");
      const [row] = await find(
        ada,
        "postRef",
        {
          select: {
            id: true,
            singlePostId: true,
            joinedPosts: { select: { id: true } },
            singlePost: true,
          },
          rollups: { posts: { from: "post", on: "referenceId", count: true } },
          labels: true,
        },
        closed,
      );
      expect(row).toMatchObject({
        singlePostId: P_ARC,
        joinedPosts: [],
        singlePost: null,
        _rollups: { posts: 0 },
        _labels: {},
      });
    });

    it("T08-28: counts", async () => {
      const count = async (context: AccessContext) =>
        (
          await find(context, "postRef", {
            select: { id: true },
            rollups: { posts: { from: "post", on: "referenceId", count: true } },
          })
        )[0]!._rollups;
      expect(await count(anon)).toEqual({ posts: 1 });
      expect(await count(ada)).toEqual({ posts: 2 });
    });
  });

  describe("distinct, aggregate and count (T08-29 to T08-34)", () => {
    const invoices = [
      { id: uid(131), ownerId: "ada", teamId: T1, status: "draft", amount: 10 },
      { id: uid(132), ownerId: "ada", teamId: T1, status: "sent", amount: 5 },
      { id: uid(133), ownerId: "bob", teamId: T2, status: "paid", amount: 100 },
    ];
    beforeAll(async () => {
      await seed({
        post: F1_POSTS.map((post) => ({ ...post, referenceId: REF_J })),
        postRef: [
          { id: REF_J, name: "refJ", singlePostId: P_ARC },
          { id: REF_B, name: "refB", singlePostId: P_PUB },
        ],
        team: [
          { id: T1, name: "one" },
          { id: T2, name: "two" },
        ],
        membership: [
          { id: uid(134), teamId: T1, user: "ada" },
          { id: uid(135), teamId: T2, user: "bob" },
        ],
        invoice: invoices,
      });
    });

    it("T08-29: the root rule on distinct", async () => {
      const titles = (context: AccessContext) =>
        run(context, "distinct", { collection: "post", field: "title" });
      expect(await titles(anon)).toEqual(["public"]);
      expect(await titles(ada)).toEqual(["archived", "public", "unset"]);
    });

    it("T08-30: a relation filter inside distinct", async () => {
      const values = (context: AccessContext) =>
        run(context, "distinct", {
          collection: "postRef",
          field: "name",
          where: { joinedPosts: { some: { title: { equals: "archived" } } } },
        });
      expect(await values(anon)).toEqual([]);
      expect(await values(ada)).toEqual(["refJ"]);
    });

    it("T08-31: distinct on a relationship key returns a hidden target's id", async () => {
      const values = await run(anon, "distinct", { collection: "postRef", field: "singlePostId" });
      expect(values).toContain(P_ARC);
    });

    it("T08-32: a path through a relation is not a field", async () => {
      await refused(
        run(anon, "distinct", { collection: "postRef", field: "singlePost.title" }),
        INVALID_COLLECTION_OPERATION,
      );
    });

    it("T08-33: aggregate and count see visible rows only", async () => {
      const measures = { total: { sum: "amount" }, rows: { count: true } };
      expect(await run(ada, "aggregate", { collection: "invoice", measures })).toEqual([
        { total: 15, rows: 2 },
      ]);
      expect(await run(ada, "count", { collection: "invoice" })).toBe(2);
      expect(
        await run(ada, "aggregate", {
          collection: "invoice",
          groupBy: ["status"],
          measures: { rows: { count: true } },
        }),
      ).toEqual([
        { status: "draft", rows: 1 },
        { status: "sent", rows: 1 },
      ]);
      expect(await run(anon, "count", { collection: "invoice" })).toBe(0);
      expect(await run(anon, "aggregate", { collection: "invoice", measures })).toEqual([
        { total: null, rows: 0 },
      ]);
    });

    it("T08-34: count equals find", async () => {
      const queries: readonly (readonly [string, Row | undefined])[] = [
        ["invoice", undefined],
        ["invoice", { status: { equals: "draft" } }],
        ["post", undefined],
        ["postRef", { joinedPosts: { some: { title: { equals: "archived" } } } }],
        ["postRef", { joinedPosts: { every: { title: { equals: "public" } } } }],
        ["team", undefined],
        ["membership", undefined],
      ];
      for (const context of [anon, ada, bob, acc, ann])
        for (const [collection, where] of queries) {
          const input = { collection, ...(where === undefined ? {} : { where }) };
          const rows = (await run(context, "find", { ...input, limit: null })) as Row[];
          expect(await run(context, "count", input)).toBe(rows.length);
        }
    });

    it("T08-41: a rule's tables join the statement's reach", async () => {
      await run(ada, "find", { collection: "invoice" });
      expect(statements[0]!.reach.reads).toEqual(["invoice", "membership", "team"]);
      for (const [method, input] of [
        ["count", {}],
        ["distinct", { field: "status" }],
        ["aggregate", { measures: { rows: { count: true } } }],
      ] as const) {
        await run(ada, method, { collection: "invoice", ...input });
        expect(statements[0]!.reach.reads).toEqual(["invoice", "membership", "team"]);
      }
      // A rule that is constant for this caller reads nothing beyond the root.
      await run(acc, "find", { collection: "invoice" });
      expect(statements[0]!.reach.reads).toEqual(["invoice"]);
    });

    // `board` is public, and each target's rule path reads tables only that rule reaches.
    const ticketRule = ["board", "qmember", "queue", "ticket"];
    it.each([
      [
        "every's rule",
        { where: { tickets: { every: { points: { greater_than: 0 } } } } },
        ticketRule,
      ],
      [
        "some's rule",
        { where: { tickets: { some: { points: { greater_than: 0 } } } } },
        ticketRule,
      ],
      [
        "a rollup's rule",
        { select: { id: true }, rollups: { n: { from: "ticket", on: "boardId", count: true } } },
        ticketRule,
      ],
      ["a label's rule", { labels: true }, ["board", "qmember", "queue"]],
      [
        "a to-one where's rule",
        { where: { queue: { name: { equals: "x" } } } },
        ["board", "qmember", "queue"],
      ],
      [
        "a select level's rule",
        { select: { id: true, tickets: { select: { id: true } } } },
        ticketRule,
      ],
    ])("T08-41: %s joins the reach", async (_name, input, reads) => {
      await run(ada, "find", { collection: "board", ...input });
      expect(statements[0]!.reach.reads).toEqual(reads);
    });

    it("T08-42: rules never recurse", async () => {
      // `membership.read` is none and `team` has a rule; ada's invoices read through both raw.
      expect(await run(ada, "count", { collection: "invoice" })).toBe(2);
      expect(await find(ada, "membership")).toEqual([]);
      await run(ada, "find", { collection: "invoice" });
      // One hop per path segment: a recursive rule would add another `exists` on `membership`.
      expect(statements[0]!.sql.match(/exists \(/g)).toHaveLength(2);
    });

    it("T08-45: signed out, every operation answers empty", async () => {
      expect(await find(anon, "invoice")).toEqual([]);
      expect(await run(anon, "findOne", { collection: "invoice" })).toBeNull();
      expect(await run(anon, "findById", { collection: "invoice", id: uid(131) })).toBeNull();
      expect(await run(anon, "count", { collection: "invoice" })).toBe(0);
      expect(await run(anon, "distinct", { collection: "invoice", field: "status" })).toEqual([]);
      expect(
        await run(anon, "relationshipOptions", { collection: "invoice", field: "teamId" }),
      ).toEqual([]);
    });
  });

  describe("a hidden target keeps its id (T08-35 to T08-40)", () => {
    const I1 = uid(141);
    beforeAll(async () => {
      await seed({
        post: F1_POSTS.map((post) => ({ ...post, referenceId: REF_J })),
        postRef: [{ id: REF_J, name: "refJ" }],
        team: [{ id: T1, name: "core" }],
        membership: [{ id: uid(142), teamId: T1, user: "ada" }],
        invoice: [{ id: I1, ownerId: "ada", teamId: T1, status: "draft", amount: 1 }],
      });
    });

    it("T08-35: to-one", async () => {
      const select = { teamId: true, team: { select: { name: true } } };
      expect(await find(acc, "invoice", { select })).toEqual([{ teamId: T1, team: null }]);
      expect(await find(ada, "invoice", { select })).toEqual([
        { teamId: T1, team: { name: "core" } },
      ]);
    });

    it("T08-36: labels", async () => {
      expect((await find(acc, "invoice", { labels: true }))[0]!._labels).toEqual({});
      expect((await find(ada, "invoice", { labels: true }))[0]!._labels).toEqual({
        teamId: { label: "core", collection: "team", field: "name" },
      });
    });

    it("T08-37: to-many rows are gone, not placeholders", async () => {
      const [row] = await find(anon, "postRef", {
        select: { joinedPosts: { select: { id: true } } },
      });
      expect(row!.joinedPosts).toEqual([{ id: P_PUB }]);
    });

    it("T08-38: a hidden root", async () => {
      expect(await run(bob, "findById", { collection: "invoice", id: I1 })).toBeNull();
      expect(await run(bob, "findOne", { collection: "invoice" })).toBeNull();
      expect(await find(bob, "invoice", { where: { id: { equals: I1 } } })).toEqual([]);
    });

    it("T08-39: the stored key filters; the relation form goes through the rule", async () => {
      const count = (where: Row) => run(acc, "count", { collection: "invoice", where });
      expect(await count({ teamId: { equals: T1 } })).toBe(1);
      expect(await count({ team: { id: { equals: T1 } } })).toBe(0);
    });

    it("T08-40: relationshipOptions carries the rule and counts visible rows", async () => {
      const rows = (count: number, open: (index: number) => boolean) =>
        Array.from({ length: count }, (_, index) => ({
          id: uid(1000 + index),
          name: `n${String(index).padStart(3, "0")}`,
          open: open(index),
        }));
      const options = () =>
        run(anon, "relationshipOptions", { collection: "pickHolder", field: "pickId" });
      await seed({ pick: rows(600, (index) => index < 400) });
      expect(await options()).toHaveLength(400);
      await seed({ pick: rows(600, () => true) });
      await refused(options(), "KST_RELATIONSHIP_OPTIONS_TOO_MANY");
      expect(
        await run(ada, "relationshipOptions", { collection: "invoice", field: "teamId" }),
      ).toEqual([]);
    });
  });

  describe("each rule form on real rows (T08-01)", () => {
    const sam = signedIn("sam", "staff");
    const support = signedIn("sue", "support");
    const admin = signedIn("root", "admin", "author");
    const X: AccessRule = { field: "status", equals: "draft" };
    const path = "team.members.user";
    const nested: AccessRule = { any: [{ all: ["authenticated", { role: "staff" }] }, "owner"] };
    const everyone = ["draft", "paid", "sent"];
    const cases: readonly (readonly [string, AccessRule, AccessContext, readonly string[]])[] = [
      ["public, signed out", "public", anon, everyone],
      ["authenticated, signed out", "authenticated", anon, []],
      ["authenticated, signed in", "authenticated", ada, everyone],
      ["none", "none", ada, []],
      ["owner, signed in", "owner", ada, ["draft"]],
      ["owner, signed out leaves a null owner hidden", "owner", anon, []],
      ["$userId field", { field: "ownerId", equals: "$userId" }, bob, ["sent"]],
      ["$userId field, signed out", { field: "ownerId", equals: "$userId" }, anon, []],
      ["literal field", X, anon, ["draft"]],
      ["null literal", { field: "ownerId", equals: null }, anon, ["paid"]],
      ["role, not held", { role: "accountant" }, ada, []],
      ["role, held", { role: "accountant" }, acc, everyone],
      ["role list, one held", { role: ["staff", "support"] }, support, everyone],
      ["role list, none held", { role: ["staff", "support"] }, ada, []],
      ["author rule, an admin", { role: "author" }, admin, everyone],
      ["admin rule, an author", { role: "admin" }, ann, []],
      ["path $userId", { path, contains: "$userId" }, ada, ["draft"]],
      ["path $userId, signed out", { path, contains: "$userId" }, anon, []],
      ["path literal, signed out", { path, contains: "bob" }, anon, ["sent"]],
      ["any drops false", { any: ["none", X] }, anon, ["draft"]],
      ["any with true", { any: ["public", X] }, anon, everyone],
      ["all drops true", { all: ["public", X] }, anon, ["draft"]],
      ["all with false", { all: ["none", X] }, ada, []],
      ["nested, signed out", nested, anon, []],
      ["nested, the role", nested, sam, everyone],
      ["nested, the owner", nested, ada, ["draft"]],
    ];
    beforeAll(async () => {
      await seed({
        team: [
          { id: T1, name: "one" },
          { id: T2, name: "two" },
        ],
        membership: [
          { id: uid(181), teamId: T1, user: "ada" },
          { id: uid(182), teamId: T2, user: "bob" },
        ],
        invoice: [
          { id: uid(183), ownerId: "ada", teamId: T1, status: "draft", amount: 1 },
          { id: uid(184), ownerId: "bob", teamId: T2, status: "sent", amount: 2 },
          { id: uid(185), status: "paid", amount: 3 },
        ],
      });
    });
    const statuses = async (context: AccessContext, on: CollectionSchema) =>
      (await run(context, "distinct", { collection: "invoice", field: "status" }, on)) as string[];

    it.each(cases)("%s", async (_name, rule, context, expected) => {
      const ruled = withRead("invoice", rule);
      expect(
        (await find(context, "invoice", { sort: [{ status: "asc" }] }, ruled)).map(
          (row) => row.status,
        ),
      ).toEqual(expected);
      expect(await statuses(context, ruled)).toEqual(expected);
    });

    it("a missing read is none once access is present", async () => {
      const missing = schemaOf(
        collections.map((item) =>
          item.key === "invoice" ? { ...item, access: { ...item.access, read: undefined } } : item,
        ),
      );
      expect(await statuses(acc, missing)).toEqual([]);
    });
  });

  describe("constant and literal rules on real rows", () => {
    it("a date literal compares through the engine's column", async () => {
      await seed({
        dated: [
          { id: uid(151), at: new Date(DATED_AT), amount: 1 },
          { id: uid(152), at: new Date(DATED_AT + 1), amount: 2 },
        ],
      });
      expect((await find(anon, "dated")).map((row) => row.amount)).toEqual([1]);
    });
  });

  describe("a rule read from a returned row agrees with the database", () => {
    const ROW = uid(171);
    const AT = new Date(DATED_AT);
    const LATER = new Date(DATED_AT + 1);
    const REF = "abcdef00-0000-4000-8000-00000000000a";
    const pairs: readonly (readonly [string, unknown, readonly unknown[]])[] = [
      ["label", "abc", ["abc", "ABC", "abc ", " abc", "", null]],
      ["label", "", ["", null]],
      ["label", null, ["", null, "null"]],
      ["state", "open", ["open", "closed", null]],
      ["state", null, ["open", null]],
      ["amount", 1.5, [1.5, 1, null]],
      ["amount", 1, [1, 1.0000001]],
      ["amount", 0, [0, -0, null]],
      ["amount", null, [0, null]],
      ["done", true, [true, false, null]],
      ["done", false, [false, true, null]],
      ["done", null, [false, null]],
      ["at", AT, [AT, LATER, null]],
      ["at", null, [AT, null]],
      ["refId", REF, [REF, REF.toUpperCase(), uid(172), null]],
      ["refId", null, [REF, null]],
      ["id", ROW, [ROW, ROW.toUpperCase(), uid(172)]],
    ];

    it.each(pairs)("%s holding %j", async (field, stored, values) => {
      await seed({
        checked: [{ id: ROW, ...(stored === null || field === "id" ? {} : { [field]: stored }) }],
      });
      const checked = schema.collections.checked!;
      const row = (await run("off", "findById", { collection: "checked", id: ROW })) as Row;
      for (const value of values) {
        const where = { [field]: { equals: value } };
        const matches = await run("off", "count", {
          collection: "checked",
          where: { and: [where, { id: { equals: ROW } }] },
        });
        expect(rowVerdict(checked, where, row), `${field} = ${String(value)}`).toBe(matches === 1);
      }
    });
  });

  describe("the internal every member (T08-44)", () => {
    const [F_ON, F_OFF, HOLD] = [161, 162, 163].map(uid);
    beforeAll(async () => {
      await seed({
        flagged: [
          { id: F_ON, visible: true, shown: true, holderId: HOLD },
          { id: F_OFF, visible: false, shown: false, holderId: HOLD },
        ],
        flagHolder: [{ id: HOLD, name: "holder", flagId: F_ON }],
      });
    });

    it("authored visible beside every, or alone, refuses KST_COLLECTION_OPERATION_INVALID", async () => {
      for (const flags of [
        { every: { visible: { equals: true } }, visible: { shown: { equals: true } } },
        { visible: { shown: { equals: true } } },
      ]) {
        for (const context of ["off", anon, ada] as const)
          await refused(
            find(context, "flagHolder", { where: { flags } }),
            INVALID_COLLECTION_OPERATION,
          );
        await expect(
          find(ada, "flagHolder", {
            select: { id: true, flags: { where: { holder: { flags } } } },
          }),
        ).rejects.toMatchObject({
          code: INVALID_COLLECTION_OPERATION,
          repair: { params: { path: "options.select.flags.where.holder.flags.visible" } },
        });
      }
    });

    it("the private member of a compiled operation can't be authored", async () => {
      await refused(find(ada, "board", { targetRules: new Map() }), INVALID_COLLECTION_OPERATION);
    });

    it("a to-one filter on a field named visible works", async () => {
      expect(await names(anon, "flagHolder", { flag: { visible: { equals: true } } })).toEqual([
        "holder",
      ]);
    });

    it("a quantifier over a field named visible works, beside the member", async () => {
      // F_OFF is hidden and violates the condition, so `every` still holds. The rule off, it doesn't.
      const where = { flags: { every: { visible: { equals: true } } } };
      expect(await names(anon, "flagHolder", where)).toEqual(["holder"]);
      expect(await names("off", "flagHolder", where)).toEqual([]);
    });

    it("a compiled guard is admitted, reads the rule's tables and renders", () => {
      const guard = {
        joinedPosts: {
          every: { title: { equals: "a" } },
          visible: { reference: { singlePost: { title: { equals: "x" } } } },
        },
      };
      expect(collectionGuardReads(schema, "postRef", guard)).toEqual(["post", "postRef"]);
      const database = prepareCollectionDatabase(schema, engine.tables, engine.dialect);
      expect(renderCollectionGuard(database, "postRef", guard).reads).toEqual(["post", "postRef"]);
    });

    it("a guard's visible member with no every, or on a to-one, is not admitted as one", () => {
      expect(() =>
        collectionGuardReads(schema, "postRef", {
          joinedPosts: { visible: { title: { equals: "a" } } },
        }),
      ).toThrow(expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }));
      expect(() =>
        collectionGuardReads(schema, "postRef", {
          singlePost: { visible: { title: { equals: "a" } } },
        }),
      ).toThrow(expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }));
    });

    it("update's where carries the member to the port as a guard the host admits", async () => {
      const seen: unknown[] = [];
      const operation = captureCollectionOperation(
        schema,
        "update",
        {
          collection: "postRef",
          id: REF_J,
          where: { joinedPosts: { every: { title: { equals: "a" } } } },
          data: { name: "x" },
        },
        undefined,
        anon,
      );
      const guardPort: CollectionOperationPort = {
        ...port,
        async update(_collection, id, _data, _operation, _returning, guard) {
          seen.push(guard);
          return { id, name: "x", singlePostId: null };
        },
      };
      await executeCollectionOperation(
        prepareCollectionDatabase(schema, engine.tables, engine.dialect),
        operation,
        guardPort,
      );
      // `postRef`'s own rule sits beside it: a constant false for this signed-out caller.
      expect(seen[0]).toMatchObject({
        and: [
          { joinedPosts: { every: { title: { equals: "a" } }, visible: expect.anything() } },
          { id: { in: [] } },
        ],
      });
      expect(collectionGuardReads(schema, "postRef", seen[0])).toEqual(["post", "postRef"]);
      // The operation's diagnostic copy stays the authored input.
      expect(operation.options.where).toEqual({
        joinedPosts: { every: { title: { equals: "a" } } },
      });
      expect(operation.reach.reads).toEqual(["post", "postRef"]);
    });
  });

  describe("rules off adds nothing (T08-43)", () => {
    beforeAll(async () => {
      await seed({
        post: F1_POSTS.map((post) => ({ ...post, referenceId: REF_J })),
        postRef: [{ id: REF_J, name: "refJ", singlePostId: P_ARC }],
        postLink: [{ id: uid(171), refId: REF_J, postId: P_PUB }],
        queue: [{ id: QA, name: "aq" }],
        qmember: [{ id: uid(172), queueId: QA, user: "ada" }],
        board: [{ id: BA, name: "ba", queueId: QA }],
        ticket: [{ id: TA1, subject: "a1", state: "open", points: 1, queueId: QA, boardId: BA }],
        plain: [{ id: uid(173), open: true }],
        holder: [{ id: uid(174), name: "h", plainId: uid(173) }],
        scored: [{ id: uid(175), rank: 1, open: true }],
      });
    });

    const operations: readonly (readonly [CollectionMethod | "relationshipOptions", Row])[] = [
      ["find", { collection: "post" }],
      ["findOne", { collection: "post", where: { title: { equals: "public" } } }],
      ["findById", { collection: "post", id: P_PUB }],
      ["count", { collection: "post" }],
      ["aggregate", { collection: "ticket", measures: { n: { count: true } } }],
      ["distinct", { collection: "ticket", field: "state" }],
      [
        "find",
        {
          collection: "board",
          select: {
            name: true,
            queue: { select: { name: true } },
            tickets: { select: { subject: true }, where: { points: { greater_than: 0 } } },
          },
        },
      ],
      ["find", { collection: "board", labels: true, sort: [{ queueId: "asc" }] }],
      ["find", { collection: "holder", labels: true, sort: [{ plainId: "asc" }] }],
      ["find", { collection: "holder", labels: true, sort: [{ scoredId: "desc" }] }],
      [
        "find",
        {
          collection: "board",
          select: { id: true },
          rollups: { n: { from: "ticket", on: "boardId", sum: "points" } },
        },
      ],
      [
        "find",
        {
          collection: "postRef",
          where: {
            singlePost: { title: { equals: "a" } },
            links: { some: { post: { title: { equals: "a" } } } },
            joinedPosts: { every: { title: { equals: "a" } }, none: { title: { equals: "b" } } },
          },
        },
      ],
      ["relationshipOptions", { collection: "board", field: "queueId" }],
    ];

    async function statementsOf(
      context: AccessContext,
      on: CollectionSchema,
    ): Promise<readonly unknown[]> {
      const seen: unknown[] = [];
      for (const [method, input] of operations) {
        const result = await run(context, method, input, on);
        seen.push({
          result,
          statements: statements.map(({ sql, params, reach }) => ({ sql, params, reach })),
        });
      }
      return seen;
    }

    it("context off is byte-identical to a schema with no rule", async () => {
      expect(await statementsOf("off", schema)).toEqual(await statementsOf("off", unruled));
    });

    it("a schema with no rule is byte-identical with a caller present", async () => {
      expect(await statementsOf(ada, unruled)).toEqual(await statementsOf("off", unruled));
    });

    it.each([
      ["a schema with no rule", unruled],
      ["rules off", schema],
    ])(
      "a dangling reference: no label for a titled target, the id for a titleless one, on %s",
      async (_name, on) => {
        const gone = uid(176);
        await seed({
          postRef: [{ id: REF_A, name: "refA", singlePostId: gone }],
          holder: [{ id: uid(177), name: "h", plainId: gone }],
        });
        expect((await find("off", "postRef", { labels: true }, on))[0]!._labels).toEqual({});
        expect((await find("off", "holder", { labels: true }, on))[0]!._labels).toEqual({
          plainId: { label: gone, collection: "plain" },
        });
      },
    );

    it("a to-one self-reference chain refuses from 16 hops with a rule", async () => {
      const chain = (hops: number): Row =>
        hops === 0 ? { label: { equals: "x" } } : { parent: chain(hops - 1) };
      const count = (context: AccessContext, hops: number) =>
        run(context, "count", { collection: "node", where: chain(hops) });
      await seed({});
      expect(await count(anon, 15)).toBe(0);
      await refused(count(anon, 16), INVALID_COLLECTION_OPERATION);
      expect(await count("off", 28)).toBe(0);
    });
  });
});
