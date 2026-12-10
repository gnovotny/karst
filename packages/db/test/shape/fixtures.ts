import type { EntityStatement } from "@karst/nf-core";

/**
 * The Taskly `Task`, constructed via the `@karst/nf-core` EntityStatement shape
 * (`fields` is a `Record<string, FieldSpec>`; declaration order is column order).
 * The field vocabulary in play: ref · string · enum · date. Refs (`project`,
 * `assignee`) become indexed uuid columns; `assignee` is the optional ref.
 */
export const taskEntity: EntityStatement = {
  stmt: "entity",
  name: "Task",
  fields: {
    project: { type: { kind: "reference", entity: "Project" } },
    title: { type: { kind: "string" } },
    status: { type: { kind: "enum", values: ["open", "done"] } },
    priority: { type: { kind: "enum", values: ["low", "high"] } },
    assignee: { type: { kind: "reference", entity: "User" }, optional: true },
    dueDate: { type: { kind: "date" } },
  },
};

/** Blob-bearing entity: the value is one JSONB object with
 * content identity (`ref`) and optional record-owned presentation (`name`). */
export const blobEntity: EntityStatement = {
  stmt: "entity",
  name: "Profile",
  fields: {
    avatar: { type: { kind: "blob" } },
    resume: { type: { kind: "blob" }, optional: true },
  },
};
