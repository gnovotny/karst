import type { EntityStatement } from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import {
  identityCompatibleTransition,
  compatibleTransitionDetails,
} from "../../src/shape/compatible-transition";
import { renderApprovedKitDiff } from "../../src/shape/kit-diff";
import { drizzleKitSchemaIdentifiers, projectShape } from "../../src/shape/projection";

const users: EntityStatement = {
  stmt: "entity",
  name: "users",
  fields: {
    name: { type: { kind: "string" } },
    managerId: { type: { kind: "reference", entity: "users" }, optional: true },
  },
  relations: {
    manager: {
      kind: "relationship",
      target: "users",
      sourceField: "managerId",
      targetField: "id",
      required: false,
      unique: false,
    },
    reports: {
      kind: "join",
      target: "users",
      on: "manager",
      sourceField: "id",
      targetField: "managerId",
      hasMany: true,
    },
  },
};

const tasks: EntityStatement = {
  stmt: "entity",
  name: "tasks",
  fields: {
    title: { type: { kind: "string" } },
    status: { type: { kind: "enum", values: ["open", "done"] }, default: "open" },
    ownerId: { type: { kind: "reference", entity: "users" } },
    reviewerId: { type: { kind: "reference", entity: "users" }, optional: true },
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
    reviewer: {
      kind: "relationship",
      target: "users",
      sourceField: "reviewerId",
      targetField: "id",
      required: false,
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
    featured: {
      kind: "join",
      target: "comments",
      on: "featuredTask",
      sourceField: "id",
      targetField: "featuredTaskId",
      hasMany: false,
    },
  },
};

const comments: EntityStatement = {
  stmt: "entity",
  name: "comments",
  fields: {
    body: { type: { kind: "string" }, optional: true },
    taskId: { type: { kind: "reference", entity: "tasks" } },
    featuredTaskId: { type: { kind: "reference", entity: "tasks" }, optional: true, unique: true },
    authorId: { type: { kind: "reference", entity: "users" } },
  },
  relations: {
    task: {
      kind: "relationship",
      target: "tasks",
      sourceField: "taskId",
      targetField: "id",
      required: true,
      unique: false,
    },
    featuredTask: {
      kind: "relationship",
      target: "tasks",
      sourceField: "featuredTaskId",
      targetField: "id",
      required: false,
      unique: true,
    },
    author: {
      kind: "relationship",
      target: "users",
      sourceField: "authorId",
      targetField: "id",
      required: true,
      unique: false,
    },
  },
};

const roster = [users, tasks, comments];

describe("collection facts from one physical shape projection", () => {
  it("derives strict descriptor facts, resolved paths and exact native names", () => {
    const special: EntityStatement = {
      stmt: "entity",
      name: "audit-log",
      fields: { message: { type: { kind: "string" } } },
      relations: {},
    };
    const projection = projectShape([...roster, special]);
    const facts = projection.collectionFacts;
    expect(Object.keys(facts.collections)).toEqual(["audit-log", "comments", "tasks", "users"]);
    expect(facts.collections.tasks?.descriptors).toEqual({
      comments: { type: "join", collection: "comments", on: "task", hasMany: true },
      featured: { type: "join", collection: "comments", on: "featuredTask", hasMany: false },
      owner: { type: "relationship", collection: "users", required: true, unique: false },
      reviewer: { type: "relationship", collection: "users", required: false, unique: false },
      status: {
        type: "enum",
        values: ["open", "done"],
        required: true,
        unique: false,
        default: "open",
      },
      title: { type: "text", required: true, unique: false },
    });
    // An enum descriptor carries its declared colors and no others; the physical column is unchanged.
    const colored = projectShape([
      ...roster.filter((statement) => statement !== tasks),
      {
        ...tasks,
        fields: {
          ...tasks.fields,
          status: {
            type: { kind: "enum", values: ["open", "done"], colors: { done: "green" } },
            default: "open",
          },
        },
      },
    ]);
    expect(colored.collectionFacts.collections.tasks?.descriptors.status).toEqual({
      type: "enum",
      values: ["open", "done"],
      colors: { done: "green" },
      required: true,
      unique: false,
      default: "open",
    });
    expect(colored.collectionFacts.collections.tasks?.fields.status).toEqual(
      facts.collections.tasks?.fields.status,
    );
    // A number descriptor carries its declared decimals.
    const priced = projectShape([
      ...roster.filter((statement) => statement !== tasks),
      {
        ...tasks,
        fields: { ...tasks.fields, price: { type: { kind: "number", decimals: 2 } } },
      },
    ]);
    expect(priced.collectionFacts.collections.tasks?.descriptors.price).toEqual({
      type: "number",
      decimals: 2,
      required: true,
      unique: false,
    });
    // Descriptors keep the declaration's order: a relationship where its stored key is declared, joins last.
    expect(Object.keys(facts.collections.tasks!.descriptors)).toEqual([
      "title",
      "status",
      "owner",
      "reviewer",
      "comments",
      "featured",
    ]);
    expect(facts.collections.tasks?.fields.ownerId).toEqual({
      physicalName: "ownerId",
      kind: "relationship-id",
      required: true,
      unique: false,
      target: "users",
    });
    expect(facts.collections.tasks?.fields.title?.required).toBe(true);
    expect(facts.collections.tasks?.fields.title?.physicalName).toBe("title");
    expect(facts.collections.tasks?.fields.id?.kind).toBe("id");
    expect(facts.collections.tasks?.relations.featured).toMatchObject({
      kind: "join",
      target: "comments",
      sourceField: "id",
      targetField: "featuredTaskId",
      cardinality: "one",
      sourcePhysicalField: "id",
      targetPhysicalField: "featuredTaskId",
    });
    expect(facts.collections.users?.relations.manager).toMatchObject({
      target: "users",
      sourceField: "managerId",
      targetField: "id",
      cardinality: "one",
    });
    expect(
      facts.relationPaths.map(({ collection, relation }) => `${collection}.${relation}`),
    ).toEqual([
      "comments.author",
      "comments.featuredTask",
      "comments.task",
      "tasks.comments",
      "tasks.featured",
      "tasks.owner",
      "tasks.reviewer",
      "users.manager",
      "users.reports",
    ]);
    expect(facts.nativeExports.map(({ name }) => name)).toEqual([
      "audit-log",
      "comments",
      "tasks",
      "users",
    ]);
    expect(facts.nativeExports[0]?.columns).toEqual({ id: "id", message: "message" });
    expect(facts.usesBlob).toBe(false);
    expect(projection.drizzleTables["audit-log"]).toBeDefined();
  });

  it("is stable under roster reordering and snapshots mutable relation inputs", () => {
    const forward = projectShape(roster);
    const reverse = projectShape([...roster].reverse());
    expect(forward.collectionFacts).toEqual(reverse.collectionFacts);
    expect(forward.collectionFacts.generation).toMatch(/^[0-9a-f]{64}$/);
    expect(forward.collectionFacts.relationDigest).toMatch(/^[0-9a-f]{64}$/);

    const input = {
      ...users,
      relations: { ...users.relations },
    };
    const frozen = projectShape([input, tasks, comments]);
    (input.relations as Record<string, unknown>).manager = undefined;
    expect(frozen.validators.users?.relations?.manager).toEqual(users.relations?.manager);
    expect(frozen.collectionFacts.collections.users?.relations.manager?.target).toBe("users");
    expect(Object.isFrozen(frozen.collectionFacts.collections.users?.relations.manager)).toBe(true);
  });

  it("keeps prototype-looking collection names as exact own keys", () => {
    const projection = projectShape([
      { stmt: "entity", name: "__proto__", fields: {}, relations: {} },
    ]);
    expect(Object.hasOwn(projection.drizzleTables, "__proto__")).toBe(true);
    expect(Object.hasOwn(projection.collectionFacts.collections, "__proto__")).toBe(true);
    expect(projection.collectionFacts.nativeExports[0]?.name).toBe("__proto__");
  });

  it("uses the shared coded roster validation for reverse-one uniqueness", () => {
    const nonUnique: EntityStatement = {
      ...comments,
      fields: {
        ...comments.fields,
        featuredTaskId: { type: { kind: "reference", entity: "tasks" }, optional: true },
      },
      relations: {
        ...comments.relations,
        featuredTask: {
          kind: "relationship",
          target: "tasks",
          sourceField: "featuredTaskId",
          targetField: "id",
          required: false,
          unique: false,
        },
      },
    };
    expect(() => projectShape([users, tasks, nonUnique])).toThrowError(
      /KST_COLLECTION_DECLARATIONS_INVALID.*nonunique-reverse-one/,
    );
  });

  it("changes relation identity but emits no Kit DDL for a reverse-join rename", async () => {
    const renamed: EntityStatement = {
      ...tasks,
      relations: { ...tasks.relations, notes: tasks.relations!.comments! },
    };
    delete (renamed.relations as Record<string, unknown>).comments;
    const before = projectShape(roster);
    const after = projectShape([users, renamed, comments]);

    expect(after.collectionFacts.collections.tasks?.descriptors.notes).toEqual({
      type: "join",
      collection: "comments",
      on: "task",
      hasMany: true,
    });
    expect(after.collectionFacts.relationDigest).not.toBe(before.collectionFacts.relationDigest);
    expect(after.collectionFacts.generation).not.toBe(before.collectionFacts.generation);
    expect(drizzleKitSchemaIdentifiers(after)).toEqual(drizzleKitSchemaIdentifiers(before));
    expect(
      compatibleTransitionDetails(identityCompatibleTransition(before), after),
    ).toBeUndefined();
    await expect(renderApprovedKitDiff({ before, after, hints: [] })).resolves.toBe("");
  }, 30_000);
});
