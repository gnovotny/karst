import { normalizeSource } from "@karst/nf-transform/normalize-source";
import type { EntityStatement, NormNode } from "@karst/nf-core";
import { describe, expect, it } from "vitest";
import {
  collectionsNamedV1,
  decodeCollectionCall,
  resolveCollectionOperationImports,
} from "../src/collection-decoder";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const collections: readonly EntityStatement[] = [
  { stmt: "entity", name: "users", fields: { name: { type: { kind: "string" } } }, title: "name" },
  {
    stmt: "entity",
    name: "tasks",
    fields: {
      title: { type: { kind: "string" } },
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
        hasMany: true,
      },
    },
  },
  {
    stmt: "entity",
    name: "comments",
    fields: {
      body: { type: { kind: "string" } },
      taskId: { type: { kind: "reference", entity: "tasks" } },
    },
    relations: {
      author: {
        kind: "relationship",
        target: "users",
        sourceField: "authorId",
        targetField: "id",
        required: false,
        unique: false,
      },
    },
  },
];
const imports = resolveCollectionOperationImports([
  { local: "load", imported: "find", specifier: "karst/db" },
  { local: "db", imported: "*", specifier: "karst/db" },
  { local: "change", imported: "update", specifier: "karst/db" },
]);
async function decode(source: string, declared: readonly EntityStatement[] = collections) {
  const root = await normalizeSource(`async function run(args) { "use server"; ${source}; }`, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const fn = root.children.find((node) => node.kind === "FuncDecl")!;
  const block = fn.children.find((node) => node.kind === "Block")!;
  const node: NormNode = block.children.at(-1)!.children[0]!;
  return decodeCollectionCall(node, { imports, collectionsNamed: collectionsNamedV1(declared) });
}
const read = (subject: string) => ({ kind: "reads", subject, tier: "exact" });

describe("collection operation authority", () => {
  it("requires import provenance and recognizes named aliases and namespaces", async () => {
    expect(await decode('find({collection:"tasks"})')).toBeNull();
    expect(await decode('load({collection:"tasks"})')).toEqual({
      operation: "select",
      effects: [read("tasks")],
    });
    expect(await decode('db.count({collection:"tasks"})')).toEqual({
      operation: "select",
      effects: [read("tasks")],
    });
    expect(
      resolveCollectionOperationImports([{ local: "load", imported: "find", specifier: "other" }]),
    ).toEqual([]);
  });

  it("binds transaction as an import, and never decodes it as an operation", async () => {
    expect(
      resolveCollectionOperationImports([
        { local: "group", imported: "transaction", specifier: "karst/db" },
      ]),
    ).toEqual([{ local: "group", operation: "transaction" }]);
    expect(await decode("transaction(async () => undefined)")).toBeNull();
    expect(await decode("db.transaction(async () => undefined)")).toBeNull();
  });

  it("includes selected and filter-only relationships under every boolean/quantifier branch", async () => {
    const result = await decode(`load({collection:"tasks", where:{or:[
      {comments:{some:{body:{equals:"review"}},none:{author:{name:{equals:"blocked"}}}}},
      {owner:{name:{equals:"Ada"}}}
    ]},select:{comments:{select:{body:true,author:{select:{name:true}}}}}})`);
    expect(result?.effects).toEqual([read("comments"), read("tasks"), read("users")]);
  });

  it("derives insert authority for bulk create", async () => {
    expect(await decode('db.createMany({collection:"tasks",data:args.rows})')).toEqual({
      operation: "insert",
      effects: [read("tasks"), { kind: "writes", subject: "tasks", tier: "exact" }],
    });
  });

  it("includes mutation result and bulk-filter reads alongside exact writes", async () => {
    expect(
      await decode(
        'change({collection:"tasks",id:args.id,data:{title:args.title},select:{owner:{}}})',
      ),
    ).toEqual({
      operation: "update",
      effects: [
        read("tasks"),
        read("users"),
        { kind: "writes", subject: "tasks", tier: "exact", fields: ["title"] },
      ],
    });
    expect(
      (
        await decode(
          'db.removeMany({collection:"tasks",where:{comments:{every:{body:{exists:true}}}}})',
        )
      )?.effects,
    ).toEqual([
      read("comments"),
      read("tasks"),
      { kind: "writes", subject: "tasks", tier: "exact" },
    ]);
  });

  it("reads what update's where reads, exact for a literal and the relation closure otherwise", async () => {
    expect(
      await decode(
        'change({collection:"tasks",id:args.id,where:{owner:{name:{equals:"Ada"}}},data:{title:args.title}})',
      ),
    ).toEqual({
      operation: "update",
      effects: [
        read("tasks"),
        read("users"),
        { kind: "writes", subject: "tasks", tier: "exact", fields: ["title"] },
      ],
    });
    expect(
      (await decode('change({collection:"tasks",id:args.id,where:args.where,data:{title:"x"}})'))
        ?.effects,
    ).toEqual(expect.arrayContaining([read("tasks"), read("users")]));
  });

  it("names an incremented field as written, as any other value", async () => {
    expect(
      await decode('change({collection:"tasks",id:args.id,data:{title:{$inc:1}}})'),
    ).toMatchObject({
      operation: "update",
      effects: expect.arrayContaining([
        { kind: "writes", subject: "tasks", tier: "exact", fields: ["title"] },
      ]),
    });
  });

  it("gives relation true the same exact reach as default nested selection", async () => {
    for (const operation of ["load", "change"]) {
      const options = operation === "change" ? "id:args.id,data:{title:args.title}," : "";
      const shorthand = await decode(
        `${operation}({collection:"tasks",${options}select:{owner:true,comments:true}})`,
      );
      const expanded = await decode(
        `${operation}({collection:"tasks",${options}select:{owner:{},comments:{}}})`,
      );
      expect(shorthand).toEqual(expanded);
      expect(shorthand?.effects).toContainEqual(read("users"));
      expect(shorthand?.effects).toContainEqual(read("comments"));
      expect(shorthand?.effects).not.toContainEqual({
        kind: "reads",
        subject: "db.*",
        tier: "envelope",
      });
    }
  });

  it("bounds dynamic reach by the relation closure without turning literal scalar values into relationships", async () => {
    // tasks reaches users and comments; comments reaches users. users has no relations.
    const closure = [read("comments"), read("tasks"), read("users")];
    expect((await decode('load({collection:"tasks",where:args.where})'))?.effects).toEqual(closure);
    expect((await decode('load({collection:"tasks",select:{...args.select}})'))?.effects).toEqual(
      closure,
    );
    expect((await decode('load({collection:"tasks",where:{and:args.filters}})'))?.effects).toEqual(
      closure,
    );
    expect(
      (await decode('load({collection:"tasks",where:{and:[{[args.field]:{equals:1}}]}})'))?.effects,
    ).toEqual(closure);
    expect(
      (await decode('load({collection:"tasks",select:{owner:args.select}})'))?.effects,
    ).toEqual([read("tasks"), read("users")]);
    expect(
      (await decode('load({collection:"tasks",where:{comments:args.quantifiers}})'))?.effects,
    ).toEqual(closure);
    expect((await decode('load({collection:"users",where:args.where})'))?.effects).toEqual([
      read("users"),
    ]);
    expect(
      (await decode('load({collection:"tasks",where:{title:{equals:args.value}}})'))?.effects,
    ).toEqual([read("tasks")]);
  });

  it("keeps db.* for an unknown collection, relation target or literal key", async () => {
    const wide = { kind: "reads", subject: "db.*", tier: "envelope" };
    expect(
      (await decode("change({collection:args.collection,id:args.id,data:args.data})"))?.effects,
    ).toEqual([wide, { kind: "writes", subject: "db.*", tier: "envelope" }]);
    expect((await decode('load({collection:"missing"})'))?.effects).toEqual([wide]);
    expect(
      (await decode('load({collection:"tasks",where:{missing:{equals:1}}})'))?.effects,
    ).toEqual([read("tasks"), wide]);
    expect(
      (await decode('load({collection:"tasks",where:{comments:{any:{body:{equals:"x"}}}}})'))
        ?.effects,
    ).toEqual([read("comments"), read("tasks"), wide]);
    // A relation naming a collection that is not declared cannot be bounded.
    const dangling: readonly EntityStatement[] = [
      {
        stmt: "entity",
        name: "a",
        fields: {},
        relations: {
          gone: {
            kind: "relationship",
            target: "gone",
            sourceField: "goneId",
            targetField: "id",
            required: false,
            unique: false,
          },
        },
      },
    ];
    expect((await decode('load({collection:"a",where:args.where})', dangling))?.effects).toEqual([
      read("a"),
      wide,
    ]);
  });

  it("includes a declared reverse join in the closure of a dynamic read", async () => {
    // users declares a join back to tasks, so a dynamic users read now depends on tasks and comments.
    const reverse = collections.map((item) =>
      item.name !== "users"
        ? item
        : ({
            ...item,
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
          } as EntityStatement),
    );
    expect((await decode('load({collection:"users",where:args.where})', reverse))?.effects).toEqual(
      [read("comments"), read("tasks"), read("users")],
    );
  });

  it("reads through type-only wrappers and string-literal computed keys", async () => {
    expect(
      (await decode('load({collection:"tasks" as "tasks",where:{["title"]:{equals:1}} as {}})'))
        ?.effects,
    ).toEqual([read("tasks")]);
    expect(
      (await decode('load({collection:"tasks",where:{["owner"]:{name:{equals:"Ada"}}}!})'))
        ?.effects,
    ).toEqual([read("tasks"), read("users")]);
    expect(
      (await decode('load({collection:"tasks",where:{and:[{["title"]:{equals:1}}] as {}[]}})'))
        ?.effects,
    ).toEqual([read("tasks")]);
    expect(
      (await decode('load({collection:"tasks",select:{owner:true as true}})'))?.effects,
    ).toEqual([read("tasks"), read("users")]);
    expect((await decode('load({collection:"tasks",labels:true as boolean})'))?.effects).toEqual([
      read("tasks"),
      read("users"),
    ]);
  });

  it("adds titled relationship targets of a labelled read and bounds a non-literal flag by the closure", async () => {
    const reads = async (options: string) =>
      (await decode(`load({collection:"tasks",${options}})`))?.effects;
    expect(await reads("labels:true")).toEqual([read("tasks"), read("users")]);
    expect(await reads("labels:false")).toEqual([read("tasks")]);
    expect(await reads("labels:true,select:{title:true}")).toEqual([read("tasks")]);
    expect(await reads("labels:true,select:{ownerId:true}")).toEqual([
      read("tasks"),
      read("users"),
    ]);
    expect(await reads("labels:args.labels")).toEqual([
      read("comments"),
      read("tasks"),
      read("users"),
    ]);
    // comments' author targets users, which has a title; tasks has none.
    expect((await decode('load({collection:"comments",labels:true})'))?.effects).toEqual([
      read("comments"),
      read("users"),
    ]);
  });

  it("reads aggregate and distinct from their collection and where, through literal and dynamic filters", async () => {
    for (const call of [
      'db.aggregate({collection:"tasks",groupBy:["ownerId"],measures:{tasks:{count:true}}',
      'db.distinct({collection:"tasks",field:"ownerId"',
    ]) {
      const decoded = await decode(`${call}})`);
      expect(decoded?.operation).toBe("select");
      expect(decoded?.effects).toEqual([read("tasks")]);
      expect(
        (await decode(`${call},where:{comments:{some:{body:{exists:true}}}}})`))?.effects,
      ).toEqual([read("comments"), read("tasks")]);
      expect((await decode(`${call},where:{owner:{name:{equals:"Ada"}}}})`))?.effects).toEqual([
        read("tasks"),
        read("users"),
      ]);
      expect((await decode(`${call},where:args.where})`))?.effects).toEqual([
        read("comments"),
        read("tasks"),
        read("users"),
      ]);
    }
    expect(
      (await decode("db.aggregate({collection:args.name,measures:{tasks:{count:true}}})"))?.effects,
    ).toEqual([{ kind: "reads", subject: "db.*", tier: "envelope" }]);
    expect((await decode('db.distinct({collection:args.name,field:"id"})'))?.effects).toEqual([
      { kind: "reads", subject: "db.*", tier: "envelope" },
    ]);
  });

  it("adds each literal rollup's from, its closure for a non-literal where, and the envelope otherwise", async () => {
    const reads = async (options: string) =>
      (await decode(`load({collection:"users",select:{name:true},${options}})`))?.effects;
    const envelope = { kind: "reads", subject: "db.*", tier: "envelope" };
    expect(
      await reads('rollups:{n:{from:"tasks",on:"ownerId",count:true,where:{title:{equals:"a"}}}}'),
    ).toEqual([read("tasks"), read("users")]);
    expect(await reads("rollups:{}")).toEqual([read("users")]);
    // A non-literal where may name any field of `from`; the runtime refuses a relation path, so
    // the closure is an over-approximation.
    expect(
      await reads('rollups:{n:{from:"tasks",on:"ownerId",count:true,where:args.where}}'),
    ).toEqual([read("comments"), read("tasks"), read("users")]);
    expect(await reads("rollups:args.rollups")).toEqual([read("users"), envelope]);
    expect(await reads("rollups:{n:args.rollup}")).toEqual([read("users"), envelope]);
    expect(await reads('rollups:{n:{from:args.name,on:"ownerId",count:true}}')).toEqual([
      read("users"),
      envelope,
    ]);
    expect(await reads('rollups:{n:{from:"missing",on:"ownerId",count:true}}')).toEqual([
      read("users"),
      envelope,
    ]);
  });

  describe("access rules", () => {
    const owned: readonly EntityStatement[] = collections.map((item) =>
      item.name === "tasks"
        ? {
            ...item,
            access: {
              ownerField: "title",
              read: { path: "comments.author.name", contains: "$userId" },
              write: "owner",
            },
          }
        : item,
    );
    const writes = (fields: readonly string[]) => ({
      kind: "writes",
      subject: "tasks",
      tier: "exact",
      fields,
    });

    it("adds a read rule's path tables on a route naming only the root", async () => {
      expect((await decode('load({collection:"tasks"})', owned))?.effects).toEqual([
        read("comments"),
        read("tasks"),
        read("users"),
      ]);
    });

    it("a labelled read loads a titleless target with a rule, and not one without", async () => {
      const titleless = collections.map(({ title: _title, ...item }) =>
        item.name === "users" ? { ...item, access: { read: { role: "staff" } } } : item,
      ) as readonly EntityStatement[];
      expect((await decode('load({collection:"tasks",labels:true})', titleless))?.effects).toEqual([
        read("tasks"),
        read("users"),
      ]);
      const plain = collections.map(({ title: _title, ...item }) => item);
      expect((await decode('load({collection:"tasks",labels:true})', plain))?.effects).toEqual([
        read("tasks"),
      ]);
    });

    it("a relationship's options read its target and that target's rule tables", async () => {
      const ruled = collections.map(({ title: _title, ...item }) =>
        item.name === "users"
          ? {
              ...item,
              relations: {
                tasks: {
                  kind: "join" as const,
                  target: "tasks",
                  on: "owner",
                  sourceField: "id",
                  targetField: "ownerId",
                  hasMany: true,
                },
              },
              access: { read: { path: "tasks.title", contains: "x" } },
            }
          : item,
      ) as readonly EntityStatement[];
      expect(
        (await decode('db.relationshipOptions({collection:"tasks",field:"ownerId"})', ruled))
          ?.effects,
      ).toEqual([read("tasks"), read("users")]);
      expect(
        (await decode('db.relationshipOptions({collection:args.c,field:"ownerId"})', ruled))
          ?.effects,
      ).toEqual([{ kind: "reads", subject: "db.*", tier: "envelope" }]);
    });

    it("a stamped owner field joins a create's fields, once, and no other write's", async () => {
      const db = (call: string) => decode(`db.${call}`, owned);
      expect((await db('create({collection:"tasks",data:{ownerId:"x"}})'))?.effects.at(-1)).toEqual(
        writes(["ownerId", "title"]),
      );
      expect((await db('create({collection:"tasks",data:{title:"x"}})'))?.effects.at(-1)).toEqual(
        writes(["title"]),
      );
      expect((await db('create({collection:"tasks",data:{}})'))?.effects.at(-1)).toEqual(
        writes(["title"]),
      );
      expect(
        (await db('update({collection:"tasks",id:args.id,data:{ownerId:"x"}})'))?.effects.at(-1),
      ).toEqual(writes(["ownerId"]));
      // A non-literal `data` names no fields, which covers the stamp.
      expect((await db('create({collection:"tasks",data:args.data})'))?.effects.at(-1)).toEqual({
        kind: "writes",
        subject: "tasks",
        tier: "exact",
      });
    });
  });
});
