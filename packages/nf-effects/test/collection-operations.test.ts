import { normalizeProjectModules } from "@karst/nf-transform";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import type { EntityStatement } from "@karst/nf-core";
import { expect, test } from "vitest";

import { analyzeModule, analyzeProjectCallables, renderEffect } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const collections: readonly EntityStatement[] = [
  { stmt: "entity", name: "users", fields: { name: { type: { kind: "string" } } } },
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
    },
  },
];

test("named aliases and namespace collection calls retain exact related reads and writes", async () => {
  const module = await normalizeSource(
    `
import { find as load, update as change } from "karst/db";
import * as collectionsApi from "karst/db";
async function read(args) { "use server"; return load({ collection: "tasks", where: { owner: { name: { equals: args.name } } } }); }
async function write(args) { "use server"; return change({ collection: "tasks", id: args.id, data: { title: args.title }, select: { owner: {} } }); }
async function countRows() { "use server"; return collectionsApi.count({ collection: "tasks" }); }
async function shadow(load) { "use server"; return load({ collection: "tasks" }); }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const facts = analyzeModule(module, {
    collectionOperationImports: [
      { local: "load", operation: "find" },
      { local: "change", operation: "update" },
      { local: "collectionsApi", operation: "*" },
    ],
    collections,
  });
  const effects = (name: string) => facts.functions[name]!.effects.map(renderEffect).sort();
  expect(effects("read")).toEqual(["reads tasks (exact)", "reads users (exact)"]);
  expect(effects("write")).toEqual([
    "reads tasks (exact)",
    "reads users (exact)",
    "writes tasks.title (exact)",
  ]);
  expect(effects("countRows")).toEqual(["reads tasks (exact)"]);
  expect(effects("shadow")).toEqual([]);
});

test("dynamic collection options add the relation closure without dropping the base collection", async () => {
  const module = await normalizeSource(
    `
import { find } from "karst/db";
async function read(args) { "use server"; return find({ collection: "tasks", where: args.where }); }
async function unknown(args) { "use server"; return find({ collection: args.collection, where: args.where }); }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const facts = analyzeModule(module, {
    collectionOperationImports: [{ local: "find", operation: "find" }],
    collections,
  });
  const effects = (name: string) => facts.functions[name]!.effects.map(renderEffect).sort();
  expect(effects("read")).toEqual(["reads tasks (exact)", "reads users (exact)"]);
  expect(effects("unknown")).toEqual(["reads db.* (envelope)"]);
});

test("collection function values retain exact literal options after alias resolution", async () => {
  const module = await normalizeSource(
    `
import { find as load, update as change } from "karst/db";
import * as api from "karst/db";
async function readAlias() { "use server"; const use = load; return use({ collection: "tasks" }); }
async function writeAlias() { "use server"; const use = change; return use({ collection: "tasks", id: "1", data: { title: "x" } }); }
async function namespaceAlias() { "use server"; const use = api; return use.find({ collection: "tasks" }); }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const facts = analyzeModule(module, {
    collectionOperationImports: [
      { local: "load", operation: "find" },
      { local: "change", operation: "update" },
      { local: "api", operation: "*" },
    ],
    capabilityImports: [{ local: "api", path: ["db"], namespaceExport: "drizzle" }],
    collections,
  });
  const effects = (name: string) => facts.functions[name]!.effects.map(renderEffect).sort();
  expect(effects("readAlias")).toEqual(["reads tasks (exact)"]);
  expect(effects("writeAlias")).toEqual(["reads tasks (exact)", "writes tasks.title (exact)"]);
  expect(effects("namespaceAlias")).toEqual(["reads tasks (exact)"]);
});

test("an imported project helper carries its named collection effect to the route", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/lookup.ts",
        source: `
import { find as load } from "karst/db";
export async function lookup() { "use server"; return load({ collection: "tasks" }); }
`,
      },
      {
        path: "app/route.ts",
        source: `
import { lookup as getTasks } from "./lookup";
export async function route() { "use server"; return getTasks(); }
`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsServerTierSpecifier: () => true },
  );
  const files = project.files.map((file) => ({
    path: file.path,
    module: file.nf,
    imports: file.imports,
    authority:
      file.path === "app/lookup.ts"
        ? { collectionOperationImports: [{ local: "load", operation: "find" as const }] }
        : {},
  }));
  const roots = [{ modulePath: "app/route.ts", localName: "route" }];
  const result = analyzeProjectCallables({ files, roots, collections });
  const closure = result.closures[0]!;
  expect(closure.effects.transitive).toContain("reads tasks (exact)");
  // The helper's analysis looked up `tasks` alone: `tasks` declares no rule a path would follow.
  expect(closure.collectionReads?.map(([name]) => name)).toEqual(["tasks"]);
  // A retained closure holds while the collections it looked up read the same.
  const again = (roster: readonly EntityStatement[]) =>
    analyzeProjectCallables({ files, roots, collections: roster, previous: () => closure })
      .closures[0]!;
  const notes: EntityStatement = {
    stmt: "entity",
    name: "notes",
    fields: { body: { type: { kind: "string" } } },
  };
  expect(again([...collections, notes])).toBe(closure);
  const [users, tasks] = collections;
  const retitled = again([users!, { ...tasks!, title: "title" }]);
  expect(retitled).not.toBe(closure);
  expect(retitled.effects).toEqual(closure.effects);
  // Without `tasks` the literal names no collection: as wide as a computed one.
  const removed = again([users!]);
  expect(removed.effects.transitive).toContain("reads db.* (envelope)");
  expect(removed.collectionReads).toEqual([["tasks", "[]"]]);
});

test("native drizzle resolves generated-schema namespace and bracket exports exactly", async () => {
  const module = await normalizeSource(
    `
import { drizzle } from "karst/db";
import * as schema from "karst/db/schema";
async function read() { "use server"; return drizzle.select().from(schema.tasks); }
async function write(args) { "use server"; return drizzle.insert(schema["audit-logs"]).values({ message: args.message }); }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const facts = analyzeModule(module, {
    capabilityImports: [{ local: "drizzle", path: ["db"] }],
    tableImports: [
      { local: "schema", exported: "tasks", entity: "tasks" },
      { local: "schema", exported: "audit-logs", entity: "audit-logs" },
    ],
  });
  expect(facts.functions.read!.effects.map(renderEffect)).toEqual(["reads tasks (exact)"]);
  expect(facts.functions.write!.effects.map(renderEffect)).toEqual([
    "writes audit-logs.message (exact)",
  ]);
});

test("relationshipOptions reads relation targets: one for a literal pair, every stored one for a computed field", async () => {
  const roster: readonly EntityStatement[] = [
    ...collections,
    { stmt: "entity", name: "projects", fields: { name: { type: { kind: "string" } } } },
    {
      stmt: "entity",
      name: "deals",
      fields: {
        ownerId: { type: { kind: "reference", entity: "users" } },
        projectId: { type: { kind: "reference", entity: "projects" } },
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
        project: {
          kind: "relationship",
          target: "projects",
          sourceField: "projectId",
          targetField: "id",
          required: false,
          unique: false,
        },
        tasks: {
          kind: "join",
          target: "tasks",
          on: "owner",
          sourceField: "id",
          targetField: "ownerId",
          hasMany: true,
        },
      },
    },
  ];
  const module = await normalizeSource(
    `
import { relationshipOptions as options } from "karst/db";
import * as api from "karst/db";
async function exact() { "use server"; return options({ collection: "deals", field: "projectId" }); }
async function computedField(name) { "use server"; return options({ collection: "deals", field: name as never }); }
async function computedCollection(args) { "use server"; return api.relationshipOptions({ collection: args.collection, field: "ownerId" }); }
async function linkless(name) { "use server"; return options({ collection: "users", field: name as never }); }
async function noRelation() { "use server"; return options({ collection: "deals", field: "tasks" }); }
async function unknownCollection() { "use server"; return options({ collection: "ghosts", field: "ownerId" }); }
async function spreadBefore(rest) { "use server"; return options({ ...rest, collection: "deals", field: "projectId" }); }
async function spreadAfter(rest) { "use server"; return options({ collection: "deals", field: "projectId", ...rest }); }
async function computedKey(key) { "use server"; return options({ collection: "deals", [key]: "projectId" }); }
async function castField() { "use server"; return options({ collection: "deals", field: "projectId" as never }); }
async function literalKey() { "use server"; return options({ collection: "deals", ["field"]: "projectId" }); }
async function duplicateKey() { "use server"; return options({ collection: "deals", field: "ownerId", field: "projectId" }); }
async function wholeArgument(input) { "use server"; return options(input); }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const facts = analyzeModule(module, {
    collectionOperationImports: [
      { local: "options", operation: "relationshipOptions" },
      { local: "api", operation: "*" },
    ],
    collections: roster,
  });
  const effects = (name: string) => facts.functions[name]!.effects.map(renderEffect).sort();
  expect(effects("exact")).toEqual(["reads projects (exact)"]);
  expect(effects("computedField")).toEqual(["reads projects (exact)", "reads users (exact)"]);
  expect(effects("computedCollection")).toEqual(["reads db.* (envelope)"]);
  expect(effects("linkless")).toEqual([]);
  expect(effects("noRelation")).toEqual([]);
  // A collection literal naming no collection is as wide as a computed one (the accepted deviation).
  expect(effects("unknownCollection")).toEqual(["reads db.* (envelope)"]);
  // Only an exact object literal decodes: a spread, a non-literal computed key, a duplicate key
  // (the runtime takes the last; the decode refuses to choose, as for `find`) or a whole-argument
  // identifier reads every collection. A string-literal computed key is exact.
  for (const name of [
    "spreadBefore",
    "spreadAfter",
    "computedKey",
    "duplicateKey",
    "wholeArgument",
  ]) {
    expect(effects(name), name).toEqual(["reads db.* (envelope)"]);
  }
  expect(effects("literalKey")).toEqual(["reads projects (exact)"]);
  // A type-only `as` on a literal member is looked through (the application projection agrees).
  expect(effects("castField")).toEqual(["reads projects (exact)"]);
});

test("asSystem has no effect of its own: its callback's effects are the call's", async () => {
  const module = await normalizeSource(
    `
import { find, update } from "karst/db";
import { asSystem, asSystem as privileged } from "karst/auth";
import * as auth from "karst/auth";
async function inline(args) { "use server"; return asSystem(async () => update({ collection: "tasks", id: args.id, data: { title: "x" } })); }
async function aliased() { "use server"; return privileged(() => find({ collection: "users" })); }
async function passed() { "use server"; const run = () => find({ collection: "users" }); return asSystem(run); }
async function nested() { "use server"; return asSystem(async () => asSystem(async () => find({ collection: "users" }))); }
async function spaced() { "use server"; return auth.asSystem(() => find({ collection: "users" })); }
async function afterward() { "use server"; await asSystem(() => 1); return find({ collection: "users" }); }
async function empty() { "use server"; return asSystem(() => 1); }
async function called() { "use server"; return asSystem.call(undefined, () => find({ collection: "users" })); }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const facts = analyzeModule(module, {
    collectionOperationImports: [
      { local: "find", operation: "find" },
      { local: "update", operation: "update" },
    ],
    capabilityImports: [
      { local: "asSystem", path: ["auth", "asSystem"] },
      { local: "privileged", path: ["auth", "asSystem"] },
      { local: "auth", path: ["me"], namespaceExport: "currentUser" },
    ],
    collections,
  });
  const effects = (name: string) => facts.functions[name]!.effects.map(renderEffect).sort();
  expect(effects("inline")).toEqual(["reads tasks (exact)", "writes tasks.title (exact)"]);
  for (const name of ["aliased", "passed", "nested", "spaced", "afterward"]) {
    expect(effects(name), name).toEqual(["reads users (exact)"]);
  }
  expect(effects("empty")).toEqual([]);
  // A spelling the analyzer cannot resolve to the exact capability widens, and still walks the callback.
  expect(effects("called")).toEqual(expect.arrayContaining(["reads users (exact)"]));
});

test("transaction accounts for the effects of its callback, however the callback is spelled", async () => {
  const module = await normalizeSource(
    `
import { find, transaction, transaction as group, update } from "karst/db";
import * as api from "karst/db";
async function writeTask(args) { return update({ collection: "tasks", id: args.id, data: { title: "x" } }); }
async function inline(args) { "use server"; return transaction(async () => update({ collection: "tasks", id: args.id, data: { title: "x" } })); }
async function named(args) { "use server"; return group(async () => writeTask(args)); }
async function passed(args) { "use server"; const run = () => find({ collection: "users" }); return transaction(run); }
async function nested() { "use server"; return transaction(async () => transaction(async () => find({ collection: "users" }))); }
async function spaced() { "use server"; return api.transaction(async () => api.find({ collection: "users" })); }
async function retained() { "use server"; const pending = transaction(async () => find({ collection: "users" })); return pending; }
async function afterward() { "use server"; await transaction(async () => undefined); return find({ collection: "users" }); }
async function empty() { "use server"; return transaction(async () => 1); }
async function unknown(callback) { "use server"; return transaction(callback); }
async function called(args) { "use server"; return transaction.call(undefined, () => update({ collection: "tasks", id: args.id, data: { title: "x" } })); }
async function mapped(args) { "use server"; return Promise.all([() => update({ collection: "tasks", id: args.id, data: { title: "x" } })].map(transaction)); }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const facts = analyzeModule(module, {
    collectionOperationImports: [
      { local: "find", operation: "find" },
      { local: "transaction", operation: "transaction" },
      { local: "group", operation: "transaction" },
      { local: "update", operation: "update" },
      { local: "api", operation: "*" },
    ],
    collections,
  });
  const effects = (name: string) => facts.functions[name]!.effects.map(renderEffect).sort();
  const write = ["reads tasks (exact)", "writes tasks.title (exact)"];
  expect(effects("inline")).toEqual(write);
  expect(effects("named")).toEqual(write);
  expect(effects("passed")).toEqual(["reads users (exact)"]);
  expect(effects("nested")).toEqual(["reads users (exact)"]);
  expect(effects("spaced")).toEqual(["reads users (exact)"]);
  expect(effects("retained")).toEqual(["reads users (exact)"]);
  expect(effects("afterward")).toEqual(["reads users (exact)"]);
  expect(effects("empty")).toEqual([]);
  // A server function's argument is wire data: it cannot call the database, and calling it throws.
  expect(effects("unknown")).toEqual([]);
  // Spellings the analyzer cannot resolve to the exact capability widen, and still walk the callback.
  expect(effects("called")).toEqual(expect.arrayContaining(write));
  expect(effects("mapped")).toEqual(expect.arrayContaining(write));
});
