import { NO_CATALOG_RECORDS_V1, type NormNode } from "@karst/nf-core";
import { ImportDecl } from "@karst/nf-core/nodes";
import type { CollectionDtsEntryV1 } from "@karst/nf-transform";
import { normalizeProjectModulesSync } from "@karst/nf-transform/project";
import { describe, expect, it } from "vitest";
import {
  affectedCollectionsV1,
  collectionTypingsUsesV1,
  type CollectionTypingsShapeV1,
} from "../src/collection-typings-uses";

/** The normalized module of one source text, through the project normalizer. */
function normalized(source: string, path = "src/m.ts"): NormNode {
  const [file] = normalizeProjectModulesSync([{ path, source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  }).files;
  return file!.nf;
}

/** A `"use server"` module importing `imports` from `karst/db` with one exported function `body`. */
const server = (imports: string, body: string, head = "") =>
  `"use server";\nimport { ${imports} } from "karst/db";\n${head}\nexport async function run(name: string) {\n${body}\n}\n`;

const uses = (source: string, path?: string) => collectionTypingsUsesV1(normalized(source, path));
const names = (...values: string[]) => new Set(values);

describe("collectionTypingsUsesV1", () => {
  describe("closed modules", () => {
    it("returns the literal collection of each direct operation call", () => {
      expect(
        uses(
          server(
            "find, count, create",
            `await count({ collection: "clients" });
             await create({ collection: "tasks", data: { title: name } });
             return find({ collection: "clients", where: {}, sort: [], limit: 3 });`,
          ),
        ),
      ).toEqual(names("clients", "tasks"));
    });

    it("reads an aliased import", () => {
      expect(uses(server("find as rows", `return rows({ collection: "tasks" });`))).toEqual(
        names("tasks"),
      );
    });

    it("reads a quoted key, parentheses and a template literal without substitutions", () => {
      expect(uses(server("find", 'return find(({ "collection": `tasks`, limit: 1 }));'))).toEqual(
        names("tasks"),
      );
    });

    it("returns the shapes catalog fills produce", () => {
      expect(
        uses(
          server(
            "find, create, update, relationshipOptions",
            `const rows = await find({ collection: "clients", where: { name: { contains: name } } as {}, sort: [{ name: "asc" }] });
             await create({ collection: "clients", data: { name } as never });
             await update({ collection: "tasks", id: name, data: { title: name } as never });
             const options = await relationshipOptions({ collection: "tasks", field: name as never });
             return [rows, options];`,
          ),
        ),
      ).toEqual(names("clients", "tasks"));
    });

    it("returns each literal rollup from beside the collection: find types each rollup by it", () => {
      expect(
        uses(
          server(
            "find",
            `return find({ collection: "customers", rollups: {
               paid: { from: "orders", on: "customerId", sum: "total", where: { status: { equals: name } } },
               notes: { from: "notes", on: "customerId", count: true },
               again: { from: "orders", on: "referrerId", count: true },
             } });`,
          ),
        ),
      ).toEqual(names("customers", "orders", "notes"));
      expect(
        uses(server("find", `return find({ collection: "customers", rollups: {} });`)),
      ).toEqual(names("customers"));
    });

    it("keeps a module that calls transaction narrowed (R2)", () => {
      expect(
        uses(
          server(
            "createMany, transaction",
            `return transaction(async () => createMany({ collection: "tasks", data: [] }));`,
          ),
        ),
      ).toEqual(names("tasks"));
    });

    it("returns the name of a collection declaration and not its relationship or join targets", () => {
      expect(
        uses(`import { collection } from "karst/db";
export const Tasks = collection("tasks", {
  title: { type: "text", required: true },
  owner: { type: "relationship", collection: "users" },
  notes: { type: "join", collection: "notes", on: "task" },
}, { title: "title" });
`),
      ).toEqual(names("tasks"));
    });

    it("returns all for a module with no named karst/db import, which it cannot read", () => {
      expect(uses(`export const value = [1].find((item) => item === 1);\n`)).toBe("all");
    });

    it("ignores property names, prop reads and JSX attributes that spell an imported name", () => {
      expect(
        uses(
          `import { count, find } from "karst/db";
async function load() { "use server"; return find({ collection: "tasks" }); }
export default function App(props: { count: number; find: string }) {
  const item = [props.find].find((value) => value === "a");
  return <p count={props.count} title={item}>{"count"}</p>;
}
async function total() { "use server"; return count({ collection: "tasks" }); }
`,
          "src/app.tsx",
        ),
      ).toEqual(names("tasks"));
    });
  });

  describe("all", () => {
    // Bullet 1: the import forms that are not named value imports, and every karst/db/schema use.
    it.each([
      [
        "a namespace import",
        `"use server";\nimport * as db from "karst/db";\nexport async function run() { return db.find({ collection: "tasks" }); }\n`,
      ],
      [
        "an import type",
        `"use server";\nexport async function run(where: import("karst/db").Where<"tasks">) { return where; }\n`,
      ],
      [
        "a dynamic import of karst/db",
        `"use server";\nexport async function run() { const db = await import("karst/db"); return db.find({ collection: "tasks" }); }\n`,
      ],
      [
        "a dynamic import with a computed specifier",
        `"use server";\nexport async function run(name: string) { return import(name); }\n`,
      ],
      [
        "a karst/db/schema import",
        `"use server";\nimport { tasks } from "karst/db/schema";\nexport async function run() { return tasks; }\n`,
      ],
      [
        "a dynamic import of karst/db/schema",
        `"use server";\nexport async function run() { return import("karst/db/schema"); }\n`,
      ],
    ])("for %s", (_, source) => {
      expect(uses(source)).toBe("all");
    });

    // A rollup's `from` names the collection whose typings check it.
    it.each([
      ["rollups that are not an object literal", `rollups: name as never`],
      ["a spread in rollups", `rollups: { ...(name as never) }`],
      [
        "a computed rollup name",
        `rollups: { [name]: { from: "orders", on: "customerId", count: true } }`,
      ],
      ["a rollup that is not an object literal", `rollups: { n: name as never }`],
      [
        "a spread in a rollup",
        `rollups: { n: { ...(name as never), on: "customerId", count: true } }`,
      ],
      ["a rollup with no from", `rollups: { n: { on: "customerId", count: true } }`],
      [
        "a from that is not a literal",
        `rollups: { n: { from: name as never, on: "customerId", count: true } }`,
      ],
      ["a from method", `rollups: { n: { from() {}, on: "customerId", count: true } as never }`],
      ["a rollups method", `rollups() {}`],
    ])("for %s", (_, member) => {
      expect(uses(server("find", `return find({ collection: "customers", ${member} });`))).toBe(
        "all",
      );
    });

    // Bullet 2: a binding that is not a value import of an operation, `collection` or `transaction`.
    it("for a drizzle import (R3)", () => {
      expect(
        uses(server("drizzle, find", `return [drizzle, await find({ collection: "tasks" })];`)),
      ).toBe("all");
    });

    it("for a binding in type mode", () => {
      // Admission refuses a type binding from karst/db (KST_UNRESOLVED_IMPORT), so the case rewrites the mode of a
      // normalized value binding with the generated writer.
      const module = normalized(server("find", `return find({ collection: "tasks" });`));
      const retyped = {
        ...module,
        children: module.children.map((statement) =>
          ImportDecl.is(statement)
            ? ImportDecl.build(ImportDecl.withBindingMode(statement, 0, "type"), statement.children)
            : statement,
        ),
      } as NormNode;
      expect(collectionTypingsUsesV1(retyped)).toBe("all");
    });

    // Bullet 3: a reference to an imported binding that is not the callee of a call.
    it.each([
      ["an optional call", `return find?.({ collection: "tasks" });`],
      ["find.call()", `return find.call(undefined, { collection: "tasks" });`],
      ["const f = find", `const f = find;\nreturn f({ collection: "tasks" });`],
      ["a non-null callee", `return find!({ collection: "tasks" });`],
      ["an argument", `return [name].map(find);`],
    ])("for %s", (_, body) => {
      expect(uses(server("find", body))).toBe("all");
    });

    it("for typeof find", () => {
      expect(
        uses(
          server(
            "find",
            `return find({ collection: "tasks" });`,
            "export type Find = typeof find;",
          ),
        ),
      ).toBe("all");
    });

    it("for a type reference headed by an imported name", () => {
      expect(uses(server("find", `const rows: find.Rows = []; return rows;`))).toBe("all");
    });

    it.each([
      ["<find />", "<find />"],
      ["<find.Item />", "<find.Item />"],
    ])("for the JSX tag %s", (_, tag) => {
      expect(
        uses(
          `import { find } from "karst/db";
async function load() { "use server"; return find({ collection: "tasks" }); }
export default function App() { return ${tag}; }
`,
          "src/app.tsx",
        ),
      ).toBe("all");
    });

    it.each([
      [
        "a nested function",
        `function find(value: unknown) { return value; }\nreturn find({ collection: "tasks" });`,
      ],
      [
        "a local const",
        `const find = (value: unknown) => value;\nreturn find({ collection: "tasks" });`,
      ],
      [
        "a parameter",
        `const run = (find: (value: unknown) => unknown) => find({ collection: "tasks" });\nreturn run;`,
      ],
      [
        "a destructured local",
        `const { find } = { find: (value: unknown) => value };\nreturn find({ collection: "tasks" });`,
      ],
    ])("for a local that shadows find: %s", (_, body) => {
      expect(uses(server("find", body))).toBe("all");
    });

    // Bullet 4: an operation call that does not name exactly one literal collection.
    it.each([
      ["type arguments", `return count<"clients" | "tasks">({ collection: "clients" });`],
      [
        "a variable argument",
        `const options = { collection: "tasks" } as const;\nreturn count(options);`,
      ],
      // Normalization does not type-check, so a call TypeScript refuses still reaches the rule.
      ["no argument", `return count();`],
      ["a second argument", `return count({ collection: "tasks" }, 1);`],
      ["a spread", `return count({ ...{}, collection: "tasks" });`],
      ["a computed key", `return count({ ["collection"]: "tasks" });`],
      ["a shorthand collection", `const collection = "tasks";\nreturn count({ collection });`],
      ['"x" as const', `return count({ collection: "tasks" as const });`],
      [
        "a const holding the name",
        `const collection = "tasks";\nreturn count({ collection: collection });`,
      ],
      ["a parameter as the name", `return count({ collection: name as never });`],
      ["a template literal with a substitution", 'return count({ collection: `ta${"sks"}` });'],
      ["no collection member", `return count({ where: {} } as never);`],
    ])("for %s", (_, body) => {
      expect(uses(server("count", body))).toBe("all");
    });
  });
});

const entry = (
  registry: string,
  targets: readonly string[] = [],
  title?: string,
): CollectionDtsEntryV1 =>
  title === undefined ? { registry, targets } : { registry, title, targets };

const typings = (
  entries: Readonly<Record<string, CollectionDtsEntryV1>>,
  remainderSha256 = "sha256:remainder",
): CollectionTypingsShapeV1 => ({
  entries: new Map(Object.entries(entries)),
  remainderSha256,
});

/** `tasks.project -> projects`, `notes` joins `tasks`, `clients` stands alone. */
const BASE = {
  clients: entry("clients: { name: text }", [], "name"),
  projects: entry("projects: { name: text }"),
  tasks: entry("tasks: { title: text; project: relationship projects }", ["projects"], "title"),
  notes: entry("notes: { body: text; tasks: join tasks }", ["tasks"]),
};

describe("affectedCollectionsV1", () => {
  it("returns the changed collection alone when nothing points at it", () => {
    expect(
      affectedCollectionsV1(
        typings(BASE),
        typings({ ...BASE, clients: entry("clients: { name: text; email: text }", [], "name") }),
      ),
    ).toEqual(names("clients"));
  });

  it("reaches through a relationship, a join and two hops, and leaves unrelated collections out", () => {
    expect(
      affectedCollectionsV1(
        typings(BASE),
        typings({ ...BASE, projects: entry("projects: { name: text; due: date }") }),
      ),
    ).toEqual(names("projects", "tasks", "notes"));
  });

  it("reaches through a join alone", () => {
    expect(
      affectedCollectionsV1(
        typings(BASE),
        typings({
          ...BASE,
          tasks: entry(
            "tasks: { title: text; done: boolean; project: relationship projects }",
            ["projects"],
            "title",
          ),
        }),
      ),
    ).toEqual(names("tasks", "notes"));
  });

  it("treats an added and a removed collection as changed and reaches their referrers", () => {
    const { projects: _, ...withoutProjects } = BASE;
    expect(affectedCollectionsV1(typings(BASE), typings(withoutProjects))).toEqual(
      names("projects", "tasks", "notes"),
    );
    expect(
      affectedCollectionsV1(typings(BASE), typings({ ...BASE, labels: entry("labels: {}") })),
    ).toEqual(names("labels"));
  });

  it("reaches through targets that only the accepted side names", () => {
    expect(
      affectedCollectionsV1(
        typings(BASE),
        typings({
          ...BASE,
          projects: entry("projects: { name: text; due: date }"),
          tasks: entry("tasks: { title: text }", [], "title"),
        }),
      ),
    ).toEqual(names("projects", "tasks", "notes"));
  });

  it("treats a title change as a change", () => {
    expect(
      affectedCollectionsV1(
        typings(BASE),
        typings({ ...BASE, clients: entry("clients: { name: text }", [], "email") }),
      ),
    ).toEqual(names("clients"));
    expect(
      affectedCollectionsV1(
        typings(BASE),
        typings({ ...BASE, clients: entry("clients: { name: text }") }),
      ),
    ).toEqual(names("clients"));
  });

  it("returns an empty set when nothing changed", () => {
    expect(affectedCollectionsV1(typings(BASE), typings({ ...BASE }))).toEqual(names());
  });

  it("returns all when the remainder differs (a blob capability change)", () => {
    expect(affectedCollectionsV1(typings(BASE), typings(BASE, "sha256:remainder-with-blob"))).toBe(
      "all",
    );
  });
});
