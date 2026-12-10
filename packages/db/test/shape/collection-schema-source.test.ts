import type { EntityStatement } from "@karst/nf-core";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { generate } from "drizzle-kit/cli";
import { generateStandaloneCollectionMigration } from "@karst/db/shape/generation";
import {
  classifyShapeChange,
  emitCollectionSchemaModule,
  collectionSchemaBindingExportName,
  projectShape,
} from "@karst/db/shape";
import type { AnyPgTable } from "drizzle-orm/pg-core";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import ts from "@typescript/typescript6";
import { describe, expect, it } from "vitest";

const owner: EntityStatement = {
  stmt: "entity",
  name: "owner",
  fields: { name: { type: { kind: "string" } } },
};
const entry: EntityStatement = {
  stmt: "entity",
  name: "entry",
  fields: {
    title: { type: { kind: "string" }, default: "new", unique: true },
    score: { type: { kind: "number" }, default: 0 },
    done: { type: { kind: "boolean" }, default: false },
    dueAt: { type: { kind: "date" }, default: 1_725_000_000_000 },
    state: { type: { kind: "enum", values: ["open", "done"] }, default: "open" },
    lines: { type: { kind: "json" }, default: [{ sku: "A", active: false }] },
    cover: { type: { kind: "blob" }, optional: true },
    ownerId: { type: { kind: "reference", entity: "owner" } },
    note: { type: { kind: "string" }, optional: true },
    shares: { type: { kind: "enum-set", values: ["ana", "ben"] }, default: ["ana", "ben"] },
    tags: { type: { kind: "enum-set", values: ["x", "y"] }, optional: true },
  },
  relations: {
    owner: {
      kind: "relationship",
      target: "owner",
      sourceField: "ownerId",
      targetField: "id",
      required: true,
      unique: false,
    },
  },
};

function compiledSource(source: string): string {
  return ts
    .transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    })
    .outputText.replaceAll(
      '"drizzle-orm/pg-core"',
      JSON.stringify(import.meta.resolve("drizzle-orm/pg-core")),
    )
    .replaceAll('"drizzle-orm"', JSON.stringify(import.meta.resolve("drizzle-orm")));
}

async function load(source: string, names = ["owner", "entry"]) {
  const compiled = compiledSource(source);
  const namespace = await import(
    `data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`
  );
  return { ...namespace, binding: namespace[collectionSchemaBindingExportName(names)] } as {
    readonly [name: string]: AnyPgTable;
  } & {
    readonly binding: {
      readonly tables: Readonly<Record<string, AnyPgTable>>;
      readonly entities: readonly EntityStatement[];
      readonly collectionSchema: {
        readonly generation: string;
        readonly collections: Readonly<Record<string, unknown>>;
      };
    };
  };
}

describe("collection schema source", () => {
  it("preserves the worker's column types, order, physical names and nullable application columns", async () => {
    const projection = projectShape([owner, entry]);
    const module = await load(emitCollectionSchemaModule(projection, { profile: "karst" }));
    for (const view of projection.entities) {
      const config = getTableConfig(module[view.entity]!);
      expect(config.name).toBe(view.table);
      expect(config.schema).toBeUndefined();
      expect(
        config.columns.map((column) => [column.name, column.getSQLType(), column.notNull]),
      ).toEqual(
        getTableConfig(projection.drizzleTables[view.entity]!).columns.map((column) => [
          column.name,
          column.getSQLType(),
          column.notNull,
        ]),
      );
      expect(config.columns.every((column) => column.default === undefined)).toBe(true);
      expect(config.primaryKeys).toEqual([]);
      expect(config.foreignKeys).toEqual([]);
      expect(config.indexes).toEqual([]);
    }
    expect(module.binding.entities).toEqual([owner, entry]);
    expect(module.binding.collectionSchema.generation).toBe(projection.collectionFacts.generation);
    expect(module.binding.collectionSchema.collections.entry).toMatchObject({
      fields: { id: { kind: "uuid" }, ownerId: { kind: "reference" } },
      relations: { owner: { target: "owner", cardinality: "one" } },
    });
    expect(Object.isFrozen(module.binding.entities[1]?.fields)).toBe(true);
    expect(module.binding.tables.entry).toBe(module.entry);
  });

  it("makes standalone requiredness, defaults, keys, references and unavailable blobs database constraints", async () => {
    const source = emitCollectionSchemaModule(projectShape([owner, entry]), {
      profile: "standalone",
    });
    expect(source).toContain('["tags"]: __karstPg.jsonb("tags").$type<string[]>(),');
    const module = await load(source);
    const config = getTableConfig(module.entry!);
    expect(config.columns.filter((column) => !column.notNull).map((column) => column.name)).toEqual(
      ["cover", "note", "tags"],
    );
    const columns = Object.fromEntries(config.columns.map((column) => [column.name, column]));
    expect(
      new PgDialect().sqlToQuery(columns.id!.default as Parameters<PgDialect["sqlToQuery"]>[0]).sql,
    ).toBe("gen_random_uuid()");
    expect(columns.title!.default).toBe("new");
    expect(columns.score!.default).toBe(0);
    expect(columns.done!.default).toBe(false);
    expect(columns.dueAt!.default).toEqual(new Date(1_725_000_000_000));
    expect(columns.state!.default).toBe("open");
    expect(columns.lines!.default).toEqual([{ sku: "A", active: false }]);
    // A multiple enum is a jsonb array of its values.
    expect([columns.shares!.getSQLType(), columns.tags!.getSQLType()]).toEqual(["jsonb", "jsonb"]);
    expect(columns.shares!.default).toEqual(["ana", "ben"]);
    expect(config.primaryKeys.map((key) => key.getName())).toEqual(["entry_pkey"]);
    expect(config.indexes.map((index) => [index.config.name, index.config.unique])).toEqual([
      ["entry_title_unique", true],
      ["entry_ownerId_reference_idx", false],
    ]);
    expect(config.foreignKeys[0]?.getName()).toBe("entry_ownerId_reference_fk");
    expect(config.foreignKeys[0]?.onDelete).toBe("restrict");
    expect(config.foreignKeys[0]?.reference().foreignTable).toBe(module.owner);
    expect(config.checks.map((check) => check.name)).toEqual([
      "karst_blob_unavailable_entry_cover",
    ]);
    expect(new PgDialect().sqlToQuery(config.checks[0]!.value).sql).toBe('"entry"."cover" IS NULL');
  });

  it("retains exact named collection exports when they collide with metadata names and supports self references", async () => {
    const entity: EntityStatement = {
      stmt: "entity",
      name: "entities",
      fields: {
        parentId: { type: { kind: "reference", entity: "entities" }, optional: true },
      },
    };
    const module = await load(
      emitCollectionSchemaModule(projectShape([entity]), { profile: "standalone" }),
      [entity.name],
    );
    expect(module.binding.entities).toEqual([entity]);
    expect(module.entities).toBe(module.binding.tables.entities);
    expect(getTableConfig(module.entities!).foreignKeys[0]?.reference().foreignTable).toBe(
      module.entities,
    );
  });

  it("preserves a default collection and a collection named after the metadata export", async () => {
    const entities: EntityStatement[] = [
      "default",
      "__karstCollectionDatabase",
      "__karstCollectionDatabase1",
    ].map((name) => ({
      stmt: "entity",
      name,
      fields: {},
    }));
    const names = entities.map((entity) => entity.name);
    expect(collectionSchemaBindingExportName(names)).toBe("__karstCollectionDatabase2");
    const module = await load(
      emitCollectionSchemaModule(projectShape(entities), { profile: "standalone" }),
      names,
    );
    for (const name of names) expect(module[name]).toBe(module.binding.tables[name]);
    expect(module.binding.entities).toEqual(entities);
  });

  it("carries a collection title in both profiles; a title-only change moves the generation and needs no migration", async () => {
    const titled: EntityStatement = { ...entry, title: "title" };
    const before = projectShape([owner, entry]);
    const after = projectShape([owner, titled]);
    expect(before.collectionFacts.collections.entry).not.toHaveProperty("title");
    expect(after.collectionFacts.collections.entry?.title).toBe("title");
    expect(after.collectionFacts.generation).not.toBe(before.collectionFacts.generation);
    expect(classifyShapeChange(entry, titled)).toEqual({ class: "identical" });
    for (const profile of ["karst", "standalone"] as const) {
      const module = await load(emitCollectionSchemaModule(after, { profile }));
      expect(module.binding.collectionSchema.generation).toBe(after.collectionFacts.generation);
      expect(module.binding.collectionSchema.collections.entry).toMatchObject({ title: "title" });
      expect(module.binding.collectionSchema.collections.owner).not.toHaveProperty("title");
      expect(module.binding.entities).toEqual([owner, titled]);
    }
    // An export whose baseline predates the title generates no migration for it.
    const root = await mkdtemp(join(tmpdir(), "karst-export-title-"));
    try {
      for (const [path, content] of await generateStandaloneCollectionMigration(before)) {
        const destination = join(root, path);
        await mkdir(dirname(destination), { recursive: true });
        await writeFile(destination, content);
      }
      const schema = join(root, "schema.mjs");
      await writeFile(
        schema,
        compiledSource(emitCollectionSchemaModule(after, { profile: "standalone" })),
      );
      const next = await generate({
        dialect: "postgresql",
        schema,
        out: join(root, "drizzle"),
        name: "next",
        breakpoints: true,
      });
      expect(next).toMatchObject({ status: "no_changes" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("carries an access rule in both profiles; a rule-only change moves the generation and is not a shape change", async () => {
    const rule = { read: "public", write: "none" } as const;
    const before = projectShape([owner, { ...entry, access: { read: "none" } }]);
    const after = projectShape([owner, { ...entry, access: rule }]);
    expect(after.collectionFacts.collections.entry?.access).toEqual(rule);
    expect(before.collectionFacts.collections.owner).not.toHaveProperty("access");
    expect(after.collectionFacts.generation).not.toBe(before.collectionFacts.generation);
    expect(
      classifyShapeChange({ ...entry, access: { read: "none" } }, { ...entry, access: rule }),
    ).toEqual({ class: "identical" });
    for (const profile of ["karst", "standalone"] as const) {
      const module = await load(emitCollectionSchemaModule(after, { profile }));
      expect(module.binding.collectionSchema.generation).toBe(after.collectionFacts.generation);
      expect(module.binding.collectionSchema.collections.entry).toMatchObject({ access: rule });
      expect(module.binding.collectionSchema.collections.owner).not.toHaveProperty("access");
      expect(module.binding.entities).toEqual([owner, { ...entry, access: rule }]);
    }
  });

  it("exports a deterministic Kit baseline and its next generate has no schema changes", async () => {
    const projection = projectShape([owner, entry]);
    const first = await generateStandaloneCollectionMigration(projection);
    const second = await generateStandaloneCollectionMigration(projection);
    expect([...second]).toEqual([...first]);
    const sql = [...first].find(([path]) => path.endsWith("migration.sql"))![1];
    expect(sql).toContain('"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()');
    expect(sql).toContain("\"title\" text DEFAULT 'new' NOT NULL");
    expect(sql).toContain('"entry_title_unique"');
    expect(sql).toContain('"entry_ownerId_reference_fk"');
    expect(sql).toContain('"karst_blob_unavailable_entry_cover"');
    const root = await mkdtemp(join(tmpdir(), "karst-export-baseline-"));
    try {
      for (const [path, content] of first) {
        const destination = join(root, path);
        await mkdir(dirname(destination), { recursive: true });
        await writeFile(destination, content);
      }
      const schema = join(root, "schema.mjs");
      await writeFile(
        schema,
        compiledSource(emitCollectionSchemaModule(projection, { profile: "standalone" })),
      );
      const next = await generate({
        dialect: "postgresql",
        schema,
        out: join(root, "drizzle"),
        name: "next",
        breakpoints: true,
      });
      expect(next).toMatchObject({ status: "no_changes" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps authored values that spell a drizzle specifier in the exported migration and snapshot", async () => {
    const projection = projectShape([
      {
        stmt: "entity",
        name: "spec",
        fields: {
          orm: { type: { kind: "string" }, default: "drizzle-orm" },
          core: {
            type: { kind: "enum", values: ["drizzle-orm/pg-core", "drizzle-orm"] },
            default: "drizzle-orm/pg-core",
          },
        },
      },
    ]);
    const files = await generateStandaloneCollectionMigration(projection);
    const sql = [...files].find(([path]) => path.endsWith("migration.sql"))![1];
    const snapshot = [...files].find(([path]) => path.endsWith("snapshot.json"))![1];
    expect(sql).toContain("\"orm\" text DEFAULT 'drizzle-orm'");
    expect(sql).toContain("\"core\" text DEFAULT 'drizzle-orm/pg-core'");
    for (const text of [sql, snapshot]) expect(text).not.toMatch(/file:|node_modules/u);
  });
});
