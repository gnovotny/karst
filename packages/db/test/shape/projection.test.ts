import type { EntityStatement } from "@karst/nf-core";
import {
  classifyShapeChange,
  compatibleTransitionDetails,
  entityProjectionView,
  identityCompatibleTransition,
  POSTGRES_IDENTIFIER_BYTES,
  projectShape,
  PUBLIC_SCHEMA,
  reconcileEntityView,
  renderKarstMetadataDdl,
  KARST_SCHEMA_NAME,
  KARST_TABLES,
} from "@karst/db/shape";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

const project: EntityStatement = {
  stmt: "entity",
  name: "Project",
  fields: { title: { type: { kind: "string" } } },
};

const task: EntityStatement = {
  stmt: "entity",
  name: "Task",
  fields: {
    title: { type: { kind: "string" } },
    score: { type: { kind: "number" }, optional: true },
    done: { type: { kind: "boolean" } },
    dueAt: { type: { kind: "date" } },
    state: { type: { kind: "enum", values: ["open", "done"] } },
    cover: { type: { kind: "blob" }, optional: true },
    project: { type: { kind: "reference", entity: "Project" } },
  },
};

function configOf(projection: ReturnType<typeof projectShape>, entity: string) {
  return getTableConfig(projection.drizzleTables[entity]!);
}

describe("canonical EntityStatement to Drizzle projection", () => {
  it("projects a JSON document to one nullable JSONB column with the same validator identity", () => {
    const orders: EntityStatement = {
      stmt: "entity",
      name: "Orders",
      fields: { lines: { type: { kind: "json" } } },
    };
    const projection = projectShape([orders]);
    const column = configOf(projection, "Orders").columns.find(({ name }) => name === "lines")!;
    expect(column.getSQLType()).toBe("jsonb");
    expect(column.notNull).toBe(false);
    expect(projection.validators.Orders).toEqual(orders);
    expect(column.mapToDriverValue([{ sku: "A", quantity: 2 }])).toEqual([
      { sku: "A", quantity: 2 },
    ]);
  });

  it("owns nested JSON default facts and rederived identity without a PostgreSQL column default", () => {
    const defaults = [{ sku: "A", options: { active: false, note: null } }];
    const orders: EntityStatement = {
      stmt: "entity",
      name: "Orders",
      fields: {
        lines: { type: { kind: "json" }, default: defaults },
      },
    };
    const projection = projectShape([orders]);
    const column = configOf(projection, "Orders").columns.find(({ name }) => name === "lines")!;
    expect(column.getSQLType()).toBe("jsonb");
    expect(column.default).toBeUndefined();
    expect(projection.collectionFacts.collections.Orders?.descriptors.lines).toMatchObject({
      type: "json",
      default: defaults,
    });
    const generation = projection.collectionFacts.generation;
    defaults[0]!.options.active = true;
    expect(projection.validators.Orders?.fields.lines?.default).toEqual([
      { sku: "A", options: { active: false, note: null } },
    ]);
    expect(Object.isFrozen(projection.validators.Orders?.fields.lines?.default)).toBe(true);
    const rebuilt = projectShape(Object.values(projection.validators));
    expect(rebuilt.collectionFacts.generation).toBe(generation);
    expect(
      compatibleTransitionDetails(identityCompatibleTransition(projection), rebuilt)?.ddl,
    ).toEqual([]);
  });

  it("compares JSON defaults by document value, preserving array order", () => {
    const statement = (value: EntityStatement["fields"][string]["default"]): EntityStatement => ({
      stmt: "entity",
      name: "Orders",
      fields: { lines: { type: { kind: "json" }, default: value } },
    });
    const before = statement({ a: [1, 2], b: { note: null, active: false } });
    expect(
      classifyShapeChange(before, statement({ b: { active: false, note: null }, a: [1, 2] })),
    ).toEqual({ class: "identical" });
    expect(
      classifyShapeChange(before, statement({ a: [2, 1], b: { note: null, active: false } })),
    ).toEqual({ class: "compatible", changes: [] });
    expect(
      classifyShapeChange(before, statement({ a: [1, 2], b: { note: null, active: true } })),
    ).toEqual({ class: "compatible", changes: [] });
  });

  it("targets public and preserves quoted mixed-case column identity", () => {
    const projection = projectShape([project, task]);
    const config = configOf(projection, "Task");
    expect(config.schema).toBeUndefined();
    expect(projection.entities[1]?.schema).toBe(PUBLIC_SCHEMA);
    expect(config.name).toBe("task");
    expect(config.columns.map(({ name }) => name)).toEqual([
      "id",
      "title",
      "score",
      "done",
      "dueAt",
      "state",
      "cover",
      "project",
    ]);
  });

  it("maps every field kind and keeps authored fields physically nullable", () => {
    const config = configOf(projectShape([project, task]), "Task");
    expect(
      Object.fromEntries(config.columns.map((column) => [column.name, column.getSQLType()])),
    ).toEqual({
      id: "uuid",
      title: "text",
      score: "double precision",
      done: "boolean",
      dueAt: "timestamp with time zone",
      state: "text",
      cover: "jsonb",
      project: "uuid",
    });
    expect(config.columns.filter(({ notNull }) => notNull).map(({ name }) => name)).toEqual(["id"]);
  });

  it("creates an exact named primary key, reference index and restrictive foreign key", () => {
    const config = configOf(projectShape([project, task]), "Task");
    expect(config.primaryKeys.map((key) => key.getName())).toEqual(["task_pkey"]);
    expect(config.indexes.map(({ config: indexConfig }) => indexConfig.name)).toContain(
      "task_project_reference_idx",
    );
    const reference = config.foreignKeys[0]!;
    expect(reference.getName()).toBe("task_project_reference_fk");
    expect(reference.onDelete).toBe("restrict");
    expect(getTableConfig(reference.reference().foreignTable).name).toBe("project");
  });

  it("projects optional references to the same nullable FK mechanics", () => {
    const optional: EntityStatement = {
      ...task,
      fields: { owner: { type: { kind: "reference", entity: "Project" }, optional: true } },
    };
    const config = configOf(projectShape([project, optional]), "Task");
    expect(config.columns.find(({ name }) => name === "owner")?.notNull).toBe(false);
    expect(config.foreignKeys[0]?.getName()).toBe("task_owner_reference_fk");
  });

  it("uses one unique index and no duplicate plain reference index", () => {
    const uniqueReference: EntityStatement = {
      ...task,
      fields: {
        code: { type: { kind: "string" }, unique: true },
        project: { type: { kind: "reference", entity: "Project" }, unique: true },
      },
    };
    const config = configOf(projectShape([project, uniqueReference]), "Task");
    expect(
      config.indexes.map(({ config: indexConfig }) => ({
        name: indexConfig.name,
        unique: indexConfig.unique,
      })),
    ).toEqual([
      { name: "task_code_unique", unique: true },
      { name: "task_project_unique", unique: true },
    ]);
    expect(config.foreignKeys[0]?.getName()).toBe("task_project_reference_fk");
  });

  it("supports cyclic and self references without a second mapping", () => {
    const node: EntityStatement = {
      stmt: "entity",
      name: "Node",
      fields: { parent: { type: { kind: "reference", entity: "Node" }, optional: true } },
    };
    const left: EntityStatement = {
      stmt: "entity",
      name: "Left",
      fields: { right: { type: { kind: "reference", entity: "Right" } } },
    };
    const right: EntityStatement = {
      stmt: "entity",
      name: "Right",
      fields: { left: { type: { kind: "reference", entity: "Left" } } },
    };
    const projection = projectShape([node, left, right]);
    expect(configOf(projection, "Node").foreignKeys[0]?.reference().foreignTable).toBe(
      projection.drizzleTables.Node,
    );
    expect(configOf(projection, "Left").foreignKeys[0]?.reference().foreignTable).toBe(
      projection.drizzleTables.Right,
    );
    expect(configOf(projection, "Right").foreignKeys[0]?.reference().foreignTable).toBe(
      projection.drizzleTables.Left,
    );
  });

  it("refuses a dangling target before exposing Kit inputs", () => {
    expect(() => projectShape([task])).toThrowError(
      /KST_DATABASE_IDENTIFIER_INVALID.*dangling-reference.*Project/s,
    );
    try {
      projectShape([task]);
      expect.unreachable("dangling reference must refuse");
    } catch (error) {
      expect(error).toMatchObject({
        code: "KST_DATABASE_IDENTIFIER_INVALID",
        fault: "user",
        candidateDisposition: "permanent",
        repair: {
          id: "fix-entity-decl",
          params: { reason: "dangling-ref", entity: "Task", field: "project", target: "Project" },
        },
      });
    }
  });

  it("keeps generated, validator, Drizzle and Kit views correspondent", () => {
    const projection = projectShape([project, task]);
    expect(projection.generatedTables.map(({ entity }) => entity)).toEqual(["Project", "Task"]);
    expect(
      projection.generatedTables[1]?.columns.map(({ name, pgType }) => ({ name, pgType })),
    ).toEqual(projection.entities[1]?.columns.map(({ name, pgType }) => ({ name, pgType })));
    expect(configOf(projection, "Task").columns.map(({ name }) => name)).toEqual(
      projection.generatedTables[1]?.columns.map(({ name }) => name),
    );
    expect(Object.keys(projection.validators)).toEqual(["Project", "Task"]);
    expect(projection.kit.tables).toEqual(Object.values(projection.drizzleTables));
    expect(projection.kit.schema).toBe(projection.drizzleTables);
  });

  it("snapshots validator inputs before exposing projected views", () => {
    const values = ["open", "done"];
    const mutable = {
      stmt: "entity" as const,
      name: "Mutable",
      fields: {
        state: { type: { kind: "enum" as const, values } },
      },
    };
    const projection = projectShape([mutable]);

    mutable.name = "Changed";
    values[0] = "mutated";

    expect(projection.validators.Mutable).toEqual({
      stmt: "entity",
      name: "Mutable",
      fields: {
        state: { type: { kind: "enum", values: ["open", "done"] } },
      },
    });
    expect(projection.entities[0]?.entity).toBe("Mutable");
    expect(projection.entities[0]?.columns.at(-1)?.enumValues).toEqual(["open", "done"]);
    expect(Object.isFrozen(projection.validators.Mutable?.fields.state?.type)).toBe(true);
  });

  it("independently rederives the exact physical-to-entity roster", () => {
    expect(projectShape([task, project]).physicalToEntity).toEqual([
      { physical: "public.project", entity: "Project" },
      { physical: "public.task", entity: "Task" },
    ]);
  });

  it("exposes exact logical constraint and reference rosters", () => {
    const projection = projectShape([project, task]);
    expect(projection.references).toEqual([
      {
        name: "task_project_reference_fk",
        kind: "reference",
        entity: "Task",
        field: "project",
        targetEntity: "Project",
        onDelete: "restrict",
        indexName: "task_project_reference_idx",
      },
    ]);
    expect(projection.constraints.map(({ name }) => name)).toEqual([
      "project_pkey",
      "task_pkey",
      "task_project_reference_fk",
    ]);
  });

  it("counts the PostgreSQL identifier limit in UTF-8 bytes", () => {
    expect(POSTGRES_IDENTIFIER_BYTES).toBe(63);
    const overLimit: EntityStatement = { ...project, name: "é".repeat(32) };
    expect(() => projectShape([overLimit])).toThrowError(
      /KST_DATABASE_IDENTIFIER_INVALID.*identifier-over-limit.*64 UTF-8 bytes/s,
    );
    try {
      projectShape([overLimit]);
      expect.unreachable("over-limit identifier must refuse");
    } catch (error) {
      expect(error).toMatchObject({
        code: "KST_DATABASE_IDENTIFIER_INVALID",
        fault: "user",
        repair: {
          id: "fix-entity-decl",
          params: {
            reason: "physical-identifier",
            finalKind: "relation",
            finalName: "é".repeat(32),
            namespace: "public",
            owners: [{ owner: "é".repeat(32), entity: "é".repeat(32) }],
          },
        },
      });
    }
  });

  it("refuses relation collisions in the real public relation namespace", () => {
    expect(() => projectShape([project, { ...project, name: "project" }])).toThrowError(
      /KST_DATABASE_IDENTIFIER_INVALID.*identifier-collision.*relation.*project/s,
    );
  });

  it("refuses generated index collisions in the real public index namespace", () => {
    const first: EntityStatement = {
      stmt: "entity",
      name: "A_B",
      fields: { c: { type: { kind: "string" }, unique: true } },
    };
    const second: EntityStatement = {
      stmt: "entity",
      name: "A",
      fields: { b_c: { type: { kind: "string" }, unique: true } },
    };
    expect(() => projectShape([first, second])).toThrowError(
      /KST_DATABASE_IDENTIFIER_INVALID.*identifier-collision.*index.*a_b_c_unique/s,
    );
  });

  it("refuses a generated index colliding with a public relation", () => {
    const indexed: EntityStatement = {
      stmt: "entity",
      name: "A_B",
      fields: { c: { type: { kind: "string" }, unique: true } },
    };
    const relation: EntityStatement = {
      stmt: "entity",
      name: "A_B_C_UNIQUE",
      fields: {},
    };
    expect(() => projectShape([indexed, relation])).toThrowError(
      /KST_DATABASE_IDENTIFIER_INVALID.*identifier-collision.*index\/relation.*a_b_c_unique/s,
    );
  });

  it("reconciles only missing declared columns without emitting handwritten DDL", () => {
    const view = entityProjectionView(task);
    const result = reconcileEntityView(view, ["id", "title"]);
    expect(result.missing.map(({ name }) => name)).toEqual([
      "score",
      "done",
      "dueAt",
      "state",
      "cover",
      "project",
    ]);
    expect(result).not.toHaveProperty("ddl");
  });

  it("defines the control tables and durable refresh journal in karst", () => {
    for (const table of Object.values(KARST_TABLES)) {
      expect(getTableConfig(table).schema).toBe(KARST_SCHEMA_NAME);
    }
    expect(getTableConfig(KARST_TABLES.changeStreamHeads).name).toBe("change_stream_heads");
    expect(getTableConfig(KARST_TABLES.changeFacts).primaryKeys[0]?.getName()).toBe(
      "change_facts_pkey",
    );
    expect(getTableConfig(KARST_TABLES.versionActivations).columns.map(({ name }) => name)).toEqual(
      [
        "tenantId",
        "moduleId",
        "acceptedHead",
        "acceptedRevisionId",
        "acceptedRecordId",
        "buildInputs",
        "rowRules",
        "renames",
        "lsn",
        "activatedSeq",
      ],
    );
    expect(
      getTableConfig(KARST_TABLES.versionActivations).indexes.map(({ config }) => ({
        name: config.name,
        unique: config.unique,
        columns: config.columns.map((column) => (column as { name?: unknown }).name),
      })),
    ).toEqual([
      {
        name: "version_activations_tenant_record_unique",
        unique: true,
        columns: ["tenantId", "acceptedRecordId"],
      },
    ]);
  });

  it("renders canonical karst metadata DDL from KARST_TABLES", () => {
    const ddl = renderKarstMetadataDdl();
    expect(ddl).toContain('create schema if not exists "karst"');
    expect(ddl).toContain('create table if not exists "karst"."request_records"');
    expect(ddl).toContain('create table if not exists "karst"."version_activations"');
    expect(ddl).toContain("version_activations_tenant_record_unique");
    expect(ddl).not.toMatch(/alter table/i);
    expect(ddl).not.toMatch(/(?:create|alter)\s+publication/i);
  });
});
