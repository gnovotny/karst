/**
 * Access rules in `karst/db/postgres`: the `currentUser` provider, KST_CURRENT_USER_PROVIDER_MISSING per reach, the shape
 * of a guarded failure, and the rollback of a refused write the code caught. The matrix of rules
 * itself runs through an ejected fixture in `packages/cli/test/eject-access.test.ts`.
 */
import type { CollectionAccess, EntityStatement } from "@karst/nf-core";
import { sql } from "drizzle-orm";
import { doublePrecision, pgTable, text, uuid } from "drizzle-orm/pg-core";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { openSharedTestPostgresDatabase } from "../../../scripts/test-postgres-database";
import type { AccessCaller } from "../src/collection-access";
import { runInstalledCollectionOperation } from "../src/collection-runtime";
import {
  connect,
  installStandaloneCollectionDatabase,
  runInRequestScope,
  type StandaloneCollectionSchema,
} from "../src/standalone-postgres";

const tag = pgTable("tag", { id: uuid().primaryKey(), name: text().unique() });
const invoice = pgTable("invoice", {
  id: uuid().primaryKey(),
  ownerId: text("owner_id"),
  status: text(),
  amount: doublePrecision(),
  tagId: uuid("tag_id"),
  code: text().unique(),
});
const doc = pgTable("doc", { id: uuid().primaryKey(), status: text().notNull(), title: text() });

const INVOICE_ACCESS: CollectionAccess = {
  ownerField: "ownerId",
  read: { any: [{ role: "accountant" }, "owner"] },
  create: "authenticated",
  write: "owner",
  fields: { status: { write: { role: "accountant" } } },
};
const DOC_ACCESS: CollectionAccess = {
  read: "authenticated",
  create: { all: ["authenticated", { field: "status", equals: "draft" }] },
  update: { field: "status", equals: "draft" },
  remove: "none",
};

const text_ = { type: { kind: "string" }, optional: true } as const;
const entities: EntityStatement[] = [
  { stmt: "entity", name: "tag", fields: { name: text_ } },
  {
    stmt: "entity",
    name: "invoice",
    fields: {
      ownerId: text_,
      status: { type: { kind: "string" }, optional: true },
      amount: { type: { kind: "number" }, optional: true },
      tagId: { type: { kind: "reference", entity: "tag" }, optional: true },
      code: text_,
    },
    access: INVOICE_ACCESS,
  },
  {
    stmt: "entity",
    name: "doc",
    fields: {
      status: { type: { kind: "enum", values: ["draft", "sent"] } },
      title: text_,
    },
    access: DOC_ACCESS,
  },
];
const uuidField = { kind: "uuid", physicalName: "id" } as const;
const schemaFor = (withAccess: boolean): StandaloneCollectionSchema => ({
  entities: withAccess ? entities : entities.map(({ access: _access, ...entity }) => entity),
  tables: { tag, invoice, doc },
  collectionSchema: {
    generation: "standalone-access",
    collections: {
      tag: {
        key: "tag",
        entity: "tag",
        physicalTable: "public.tag",
        title: "name",
        relations: {
          invoices: {
            target: "invoice",
            sourceField: "id",
            targetField: "tagId",
            cardinality: "many",
          },
        },
        fields: { id: uuidField, name: { kind: "text", physicalName: "name" } },
      },
      invoice: {
        key: "invoice",
        entity: "invoice",
        physicalTable: "public.invoice",
        relations: {
          tag: { target: "tag", sourceField: "tagId", targetField: "id", cardinality: "one" },
        },
        fields: {
          id: uuidField,
          ownerId: { kind: "text", physicalName: "owner_id" },
          status: { kind: "text", physicalName: "status" },
          amount: { kind: "number", physicalName: "amount" },
          tagId: { kind: "reference", physicalName: "tag_id" },
          code: { kind: "text", physicalName: "code" },
        },
        ...(withAccess ? { access: INVOICE_ACCESS } : {}),
      },
      doc: {
        key: "doc",
        entity: "doc",
        physicalTable: "public.doc",
        relations: {},
        fields: {
          id: uuidField,
          status: {
            kind: "enum",
            physicalName: "status",
            required: true,
            enumValues: ["draft", "sent"],
          },
          title: { kind: "text", physicalName: "title" },
        },
        ...(withAccess ? { access: DOC_ACCESS } : {}),
      },
    },
  },
});

const ddl = `
  create table tag (id uuid primary key default gen_random_uuid(), name text unique);
  create table invoice (id uuid primary key default gen_random_uuid(), owner_id text, status text,
    amount double precision, tag_id uuid references tag(id), code text unique);
  create table doc (id uuid primary key default gen_random_uuid(), status text not null, title text);
`;

const run = (method: Parameters<typeof runInstalledCollectionOperation>[0], options: unknown) =>
  runInstalledCollectionOperation<any>(method, options);
const caught = async (promise: Promise<unknown>): Promise<any> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a refusal");
};
const shape = (error: any) => ({ name: error.name, code: error.code, cause: error.cause?.code });

const ADA: AccessCaller = { id: "ada", roles: [] };
const BOB: AccessCaller = { id: "bob", roles: [] };
const ACC: AccessCaller = { id: "acc", roles: ["accountant"] };
const http = {
  kind: "http",
  method: "POST",
  path: "/x",
  file: "src/routes/x.ts",
  export: "POST",
} as const;

describe("karst/db/postgres access rules", () => {
  let fixture: Awaited<ReturnType<typeof openSharedTestPostgresDatabase>>;
  let db: ReturnType<typeof connect>;
  let who: AccessCaller | null = null;
  let reads = 0;
  const url = () =>
    `postgresql://${fixture.config.user}@${fixture.config.host}:${fixture.config.port}/${fixture.config.database}`;
  const rows = async (table: string) =>
    (
      (await db.execute(sql.raw(`select * from ${table}`))) as unknown as {
        rows: Record<string, unknown>[];
      }
    ).rows;

  beforeAll(async () => {
    fixture = await openSharedTestPostgresDatabase(pg.Client);
    db = connect(schemaFor(true), { connectionString: url() });
    await db.execute(sql.raw(ddl));
  });
  afterAll(async () => {
    await db?.$client.end();
    await fixture?.close();
  });
  beforeEach(async () => {
    await db.execute(sql.raw("delete from invoice; delete from doc; delete from tag"));
  });

  describe("without a provider", () => {
    const installWithout = () => installStandaloneCollectionDatabase(db, schemaFor(true));

    it("refuses an operation that reaches a collection with rules, and writes nothing", async () => {
      installWithout();
      for (const [method, options] of [
        ["find", { collection: "invoice" }],
        ["count", { collection: "doc" }],
        ["create", { collection: "invoice", data: { amount: 1 } }],
        ["create", { collection: "doc", data: { status: "draft" } }],
      ] as const) {
        const error = await caught(run(method, options));
        expect(error).toMatchObject({
          code: "KST_CURRENT_USER_PROVIDER_MISSING",
          fault: "user",
          repair: { id: "provide-current-user" },
        });
        expect(error.message).not.toMatch(/accountant|owner/u);
      }
      expect(await rows("invoice")).toEqual([]);
      expect(await rows("doc")).toEqual([]);
    });

    it("decides per collection: a collection with no rule works until the operation reads through to one", async () => {
      installWithout();
      const { id } = await run("create", { collection: "tag", data: { name: "plain" } });
      expect(await run("find", { collection: "tag" })).toHaveLength(1);
      await run("update", { collection: "tag", id, data: { name: "renamed" } });
      // A count of every linked invoice compiles no invoice rule.
      expect(
        await run("find", {
          collection: "tag",
          rollups: { n: { from: "invoice", on: "tagId", count: "all" } },
        }),
      ).toMatchObject([{ _rollups: { n: 0 } }]);
      for (const options of [
        { collection: "tag", select: { invoices: { select: { amount: true } } } },
        { collection: "tag", rollups: { n: { from: "invoice", on: "tagId", count: true } } },
        { collection: "tag", where: { invoices: { some: { amount: { equals: 1 } } } } },
        { collection: "tag", where: { invoices: { none: {} } } },
      ]) {
        expect(await caught(run("find", options))).toMatchObject({
          code: "KST_CURRENT_USER_PROVIDER_MISSING",
        });
      }
      expect(await run("remove", { collection: "tag", id })).toBeDefined();
    });

    it("needs none when no collection declares rules", async () => {
      installStandaloneCollectionDatabase(db, schemaFor(false));
      await run("create", { collection: "invoice", data: { amount: 1 } });
      expect(await run("find", { collection: "invoice" })).toHaveLength(1);
    });
  });

  describe("with a provider", () => {
    beforeAll(async () => {
      await db.$client.end();
      db = connect(schemaFor(true), {
        connectionString: url(),
        currentUser: () => {
          reads += 1;
          return who;
        },
      });
    });
    const as = (caller: AccessCaller | null) => {
      who = caller;
    };

    it("reads the provider once per operation, signed out too", async () => {
      as(ADA);
      await run("create", { collection: "invoice", data: { amount: 1 } });
      reads = 0;
      expect(await run("find", { collection: "invoice" })).toHaveLength(1);
      expect(reads).toBe(1);
      as(null);
      expect(await run("find", { collection: "invoice" })).toEqual([]);
      expect(await run("count", { collection: "invoice" })).toBe(0);
      expect(
        await caught(run("create", { collection: "invoice", data: { amount: 2 } })),
      ).toMatchObject({ code: "KST_ACCESS_RULE_DENIED" });
    });

    it("answers an update or remove of a hidden row as it answers an absent one", async () => {
      as(BOB);
      const { id } = await run("create", { collection: "invoice", data: { amount: 1 } });
      as(ADA);
      const absent = crypto.randomUUID();
      for (const [method, extra] of [
        ["update", { data: { amount: 9 } }],
        ["remove", {}],
      ] as const) {
        const hidden = await caught(run(method, { collection: "invoice", id, ...extra }));
        const missing = await caught(run(method, { collection: "invoice", id: absent, ...extra }));
        expect(hidden).toMatchObject({ code: "KST_WRITE_TARGET_STALE" });
        // Only the id the caller named may differ.
        const body = (error: any, named: string) =>
          JSON.parse(JSON.stringify({ ...error, message: error.message }).replaceAll(named, "ID"));
        expect(body(hidden, id)).toEqual(body(missing, absent));
      }
      expect(await rows("invoice")).toMatchObject([{ owner_id: "bob", amount: 1 }]);
    });

    it("refuses a field write and the owner key, and an accountant reads and writes status", async () => {
      as(ADA);
      const { id } = await run("create", { collection: "invoice", data: { amount: 1 } });
      expect(
        await caught(run("update", { collection: "invoice", id, data: { status: "paid" } })),
      ).toMatchObject({ code: "KST_FIELD_ACCESS_DENIED" });
      expect(
        await caught(run("update", { collection: "invoice", id, data: { ownerId: "bob" } })),
      ).toMatchObject({ code: "KST_OWNER_FIELD_DENIED" });
      as(ACC);
      expect(await run("find", { collection: "invoice" })).toHaveLength(1);
      expect(
        await caught(run("update", { collection: "invoice", id, data: { status: "paid" } })),
      ).toMatchObject({ code: "KST_WRITE_TARGET_STALE" });
    });

    it("fails a guarded write as it fails a plain one, for a unique collision", async () => {
      as(ADA);
      await run("create", { collection: "tag", data: { name: "a" } });
      const { id: tagId } = await run("create", { collection: "tag", data: { name: "b" } });
      const plain = await caught(
        run("update", { collection: "tag", id: tagId, data: { name: "a" } }),
      );
      await run("create", { collection: "invoice", data: { code: "a" } });
      const { id } = await run("create", { collection: "invoice", data: { code: "b" } });
      const guarded = await caught(
        run("update", { collection: "invoice", id, data: { code: "a" } }),
      );
      expect(shape(plain)).toMatchObject({ cause: "23505" });
      expect(shape(guarded)).toEqual(shape(plain));
    });

    it("updateMany, removeMany and createMany narrow and check under a rule", async () => {
      as(BOB);
      const bobs = await run("create", { collection: "invoice", data: { amount: 5 } });
      as(ADA);
      const own = await run("create", { collection: "invoice", data: { amount: 5 } });
      const where = { id: { in: [bobs.id, own.id] } };
      expect(
        await run("updateMany", { collection: "invoice", where, data: { amount: 6 } }),
      ).toEqual({ count: 1 });
      expect(await rows("invoice")).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ owner_id: "ada", amount: 6 }),
          expect.objectContaining({ owner_id: "bob", amount: 5 }),
        ]),
      );
      expect(await run("removeMany", { collection: "invoice", where })).toEqual({ count: 1 });
      expect(await rows("invoice")).toMatchObject([{ owner_id: "bob" }]);

      // createMany: one check over the returned rows, all or none; defaults come back from the insert.
      expect(
        await run("createMany", {
          collection: "doc",
          data: [{ status: "draft" }, { status: "draft" }],
        }),
      ).toEqual({ count: 2 });
      expect(
        await caught(
          run("createMany", { collection: "doc", data: [{ status: "draft" }, { status: "sent" }] }),
        ),
      ).toMatchObject({ code: "KST_ACCESS_RULE_DENIED" });
      expect(await rows("doc")).toHaveLength(2);
      // updateMany leaves the whole operation refused when a written row would fail the rule.
      expect(
        await caught(run("updateMany", { collection: "doc", where: {}, data: { status: "sent" } })),
      ).toMatchObject({ code: "KST_ACCESS_RULE_DENIED" });
      expect((await rows("doc")).map((row) => row.status)).toEqual(["draft", "draft"]);
    });

    it("rolls back a refused write the code caught, and keeps the writes around it", async () => {
      as(ADA);
      const { id } = await run("create", { collection: "doc", data: { status: "draft" } });
      await runInRequestScope(http, async () => {
        await run("create", { collection: "doc", data: { status: "draft", title: "before" } });
        // The guard holds on the stored row; the row it would leave is "sent", which the rule refuses.
        expect(
          await caught(run("update", { collection: "doc", id, data: { status: "sent" } })),
        ).toMatchObject({ code: "KST_ACCESS_RULE_DENIED" });
        await run("create", { collection: "doc", data: { status: "draft", title: "after" } });
      });
      expect(
        (await rows("doc"))
          .map((row) => `${String(row.status)}:${(row.title as string | null) ?? ""}`)
          .sort(),
      ).toEqual(["draft:", "draft:after", "draft:before"]);
    });

    it("rolls back a refused write the code caught in an immediate scope's own transaction", async () => {
      as(ADA);
      const { id } = await run("create", { collection: "doc", data: { status: "draft" } });
      await runInRequestScope(
        http,
        async () => {
          expect(
            await caught(run("update", { collection: "doc", id, data: { status: "sent" } })),
          ).toMatchObject({ code: "KST_ACCESS_RULE_DENIED" });
        },
        undefined,
        "autocommit",
      );
      expect(await rows("doc")).toMatchObject([{ status: "draft" }]);
    });
  });
});
