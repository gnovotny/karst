import { describe, expect, test } from "vitest";
import { projectCollectionStatementsV1 } from "../src/entity-statement";
import { deriveColdSemanticProject } from "../src/project-derive";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const source = (body: string) => `import { collection } from "karst/db";\n${body}\n`;

describe("collection statement identity", () => {
  test("a private cross-file roster resolves self, mutual and reverse relations by literal name", async () => {
    const project = await deriveColdSemanticProject(
      [
        {
          path: "app/users.ts",
          source: source(`const LocalUsers = collection("users", {
        name: { type: "text", required: true },
        manager: { type: "relationship", collection: "users" },
        reports: { type: "join", collection: "users", on: "manager" },
        tasks: { type: "join", collection: "tasks", on: "owner" },
      });`),
        },
        {
          path: "app/tasks.ts",
          source: source(`export const Work = collection("tasks", {
        title: { type: "text", required: true },
        owner: { type: "relationship", collection: "users", required: true },
        notes: { type: "join", collection: "notes", on: "task" },
      });`),
        },
        {
          path: "app/notes.ts",
          source: source(`const LocalNotes = collection("notes", {
        task: { type: "relationship", collection: "tasks", unique: true },
      });`),
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const roster = projectCollectionStatementsV1(project);
    expect([...roster.keys()].sort()).toEqual(["notes", "tasks", "users"]);
    expect(roster.get("tasks")?.fields.ownerId).toEqual({
      type: { kind: "reference", entity: "users" },
    });
    expect(roster.get("users")?.relations?.reports).toEqual({
      kind: "join",
      target: "users",
      on: "manager",
      sourceField: "id",
      targetField: "managerId",
      hasMany: true,
    });
  });

  test.each([
    [
      "duplicate-collection",
      [
        { path: "app/a.ts", source: source('const One = collection("same", {});') },
        { path: "app/b.ts", source: source('const Two = collection("same", {});') },
      ],
    ],
    [
      "missing-target",
      [
        {
          path: "app/a.ts",
          source: source(
            'const One = collection("one", { owner: { type: "relationship", collection: "missing" } });',
          ),
        },
      ],
    ],
    [
      "nonunique-reverse-one",
      [
        {
          path: "app/a.ts",
          source: source(
            'const One = collection("one", { twos: { type: "join", collection: "two", on: "one", hasMany: false } });',
          ),
        },
        {
          path: "app/b.ts",
          source: source(
            'const Two = collection("two", { one: { type: "relationship", collection: "one" } });',
          ),
        },
      ],
    ],
  ] as const)("refuses %s from the complete project roster", async (reason, files) => {
    const project = await deriveColdSemanticProject(files, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    expect(() => projectCollectionStatementsV1(project)).toThrowError(
      expect.objectContaining({
        code: "KST_COLLECTION_DECLARATIONS_INVALID",
        repair: expect.objectContaining({
          id: "fix-collection-decl",
          params: expect.objectContaining({ reason }),
        }),
      }),
    );
  });
});
