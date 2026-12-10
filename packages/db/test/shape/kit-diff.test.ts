import type { EntityStatement } from "@karst/nf-core";
import { afterEach, describe, expect, it, vi } from "vitest";

const kitControl = vi.hoisted(() => ({
  migration: undefined as undefined | ((statements: string[]) => string[]),
}));

vi.mock("drizzle-kit/api-postgres", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-kit/api-postgres")>();
  return {
    ...actual,
    async generateMigration(...args: Parameters<typeof actual.generateMigration>) {
      const statements = await actual.generateMigration(...args);
      return kitControl.migration === undefined ? statements : kitControl.migration(statements);
    },
  };
});

import * as generation from "../../src/shape/generation";
import {
  renderApprovedKitBootstrap,
  renderApprovedKitDiff,
  type ApprovedKitPhysicalHint,
} from "../../src/shape/kit-diff";
import { projectShape } from "../../src/shape/projection";

type EntityField = EntityStatement["fields"][string];

const field = (kind: "string" | "number" | "boolean" | "date" | "blob"): EntityField => ({
  type: { kind },
});

const reference = (entity: string): EntityField => ({
  type: { kind: "reference", entity },
});

const entity = (name: string, fields: Readonly<Record<string, EntityField>>): EntityStatement => ({
  stmt: "entity",
  name,
  fields,
});

const projection = (...entities: readonly EntityStatement[]) => projectShape(entities);

const parent = entity("Parent", { name: field("string") });
const task = (fields: Readonly<Record<string, EntityField>>) => entity("Task", fields);

const drop = (column: string): ApprovedKitPhysicalHint => ({
  kind: "drop-column",
  schema: "public",
  table: "task",
  column,
});

const createIndex = (index: string): ApprovedKitPhysicalHint => ({
  kind: "create-index",
  schema: "public",
  table: "task",
  index,
});

function expectKitRefusal(value: unknown, phase: string): void {
  expect(value).toMatchObject({
    name: "KitDiffError",
    code: "KST_DATABASE_EXECUTION_FAILED",
    fault: "system",
    repair: {
      id: "report-system-fault",
      params: { component: "kit-diff", phase },
    },
  });
}

const rename = (table: string, from: string, to: string): ApprovedKitPhysicalHint => ({
  kind: "rename-column",
  schema: "public",
  table,
  from,
  to,
});

afterEach(() => {
  kitControl.migration = undefined;
});

describe("approved adjacent Drizzle Kit diff", () => {
  it("preserves PostgreSQL quoting for embedded quotes in physical identifiers", async () => {
    const before = projection(entity('Ta"sk', { 'ti"tle': field("string") }));
    const after = projection(
      entity('Ta"sk', {
        'ti"tle': field("string"),
        'do"ne': field("boolean"),
      }),
    );

    await expect(renderApprovedKitDiff({ before, after, hints: [] })).resolves.toBe(
      'ALTER TABLE "ta""sk" ADD COLUMN "do""ne" boolean;',
    );
  });

  it("restores quoted column and unique-index identifiers from safe Kit aliases", async () => {
    const before = projection(task({ 'ti"tle': field("string") }));
    const after = projection(
      task({
        'ti"tle': {
          ...field("string"),
          unique: true,
        },
      }),
    );

    await expect(renderApprovedKitDiff({ before, after, hints: [] })).resolves.toBe(
      'CREATE UNIQUE INDEX "task_ti""tle_unique" ON "task" ("ti""tle");',
    );
  });

  it("restores quoted reference index, constraint, and target-table identifiers", async () => {
    const quotedParent = entity('Pa"rent', { name: field("string") });
    const before = projection(quotedParent, entity('Ta"sk', { title: field("string") }));
    const after = projection(
      quotedParent,
      entity('Ta"sk', {
        title: field("string"),
        'pa"rent': reference('Pa"rent'),
      }),
    );
    const sql = await renderApprovedKitDiff({ before, after, hints: [] });

    expect(sql).toContain('ALTER TABLE "ta""sk" ADD COLUMN "pa""rent" uuid;');
    expect(sql).toContain('CREATE INDEX "ta""sk_pa""rent_reference_idx"');
    expect(sql).toContain('ADD CONSTRAINT "ta""sk_pa""rent_reference_fk"');
    expect(sql).toContain('REFERENCES "pa""rent"("id")');
    expect(sql).not.toMatch(/karst-kit-|snapshot|migration|\d{14}/i);
  });

  it("keeps quoted drop and rename hints bound to their exact real identifiers", async () => {
    const quotedTask = (fields: Readonly<Record<string, EntityField>>) => entity('Ta"sk', fields);
    const removed = await renderApprovedKitDiff({
      before: projection(quotedTask({ 'do"ne': field("boolean") })),
      after: projection(quotedTask({})),
      hints: [
        {
          kind: "drop-column",
          schema: "public",
          table: 'ta"sk',
          column: 'do"ne',
        },
      ],
    });
    expect(removed).toBe('ALTER TABLE "ta""sk" DROP COLUMN "do""ne";');

    const renamed = await renderApprovedKitDiff({
      before: projection(quotedTask({ 'be"fore': field("string") })),
      after: projection(quotedTask({ 'af"ter': field("string") })),
      hints: [
        {
          kind: "rename-column",
          schema: "public",
          table: 'ta"sk',
          from: 'be"fore',
          to: 'af"ter',
        },
      ],
    });
    expect(renamed).toBe('ALTER TABLE "ta""sk" RENAME COLUMN "be""fore" TO "af""ter";');
  });

  it("restores alias-looking names by exact token rather than substring replacement", async () => {
    const aliasLike = "__karst_kit_00000000";
    const before = projection(entity(aliasLike, { title: field("string") }));
    const after = projection(
      entity(aliasLike, {
        title: field("string"),
        [`${aliasLike}_extra`]: field("boolean"),
      }),
    );

    await expect(renderApprovedKitDiff({ before, after, hints: [] })).resolves.toBe(
      `ALTER TABLE "${aliasLike}" ADD COLUMN "${aliasLike}_extra" boolean;`,
    );
  });

  it("refuses an unrecognized identifier token in Kit SQL", async () => {
    kitControl.migration = () => [
      'ALTER TABLE "__karst_kit_00000000" ADD COLUMN "unrecognized" boolean;',
    ];

    expectKitRefusal(
      await renderApprovedKitDiff({
        before: projection(task({ title: field("string") })),
        after: projection(task({ title: field("string"), done: field("boolean") })),
        hints: [],
      }).catch((error: unknown) => error),
      "malformed-sql",
    );
  });

  it("refuses an unknown bare reserved alias token in Kit SQL", async () => {
    kitControl.migration = () => [
      'ALTER TABLE __karst_kit_deadbeef ADD COLUMN "__karst_kit_00000000" boolean;',
    ];

    expectKitRefusal(
      await renderApprovedKitDiff({
        before: projection(task({ title: field("string") })),
        after: projection(task({ title: field("string"), done: field("boolean") })),
        hints: [],
      }).catch((error: unknown) => error),
      "malformed-sql",
    );
  });

  it("renders one additive field from the canonical projection", async () => {
    const sql = await renderApprovedKitDiff({
      before: projection(task({ title: field("string") })),
      after: projection(task({ title: field("string"), done: field("boolean") })),
      hints: [],
    });

    expect(sql).toBe('ALTER TABLE "task" ADD COLUMN "done" boolean;');
    expect(sql).not.toMatch(/snapshot|migration|karst-kit-|\d{14}/i);
  });

  it("orders a reference column before its index and restrictive foreign key", async () => {
    const sql = await renderApprovedKitDiff({
      before: projection(parent, task({ title: field("string") })),
      after: projection(
        parent,
        task({
          title: field("string"),
          parent: reference("Parent"),
        }),
      ),
      hints: [],
    });
    const add = sql.indexOf('ADD COLUMN "parent" uuid');
    const index = sql.indexOf('CREATE INDEX "task_parent_reference_idx"');
    const foreignKey = sql.indexOf('ADD CONSTRAINT "task_parent_reference_fk"');

    expect(add).toBeGreaterThanOrEqual(0);
    expect(index).toBeGreaterThan(add);
    expect(foreignKey).toBeGreaterThan(add);
    expect(sql).toContain("ON DELETE RESTRICT");
  });

  it("renders approved field and reference removals without rename inference", async () => {
    const removedField = await renderApprovedKitDiff({
      before: projection(task({ title: field("string"), done: field("boolean") })),
      after: projection(task({ title: field("string") })),
      hints: [drop("done")],
    });
    expect(removedField).toBe('ALTER TABLE "task" DROP COLUMN "done";');

    const removedReference = await renderApprovedKitDiff({
      before: projection(parent, task({ title: field("string"), parent: reference("Parent") })),
      after: projection(parent, task({ title: field("string") })),
      hints: [drop("parent")],
    });
    expect(removedReference).toContain('DROP CONSTRAINT "task_parent_reference_fk"');
    expect(removedReference).toContain('DROP INDEX "task_parent_reference_idx"');
    expect(removedReference).toContain('DROP COLUMN "parent"');
    expect(removedReference.indexOf("DROP CONSTRAINT")).toBeLessThan(
      removedReference.indexOf("DROP COLUMN"),
    );
  });

  it("renders unique-index changes and treats enum narrowing as physically empty", async () => {
    const unique = await renderApprovedKitDiff({
      before: projection(task({ title: field("string") })),
      after: projection(task({ title: { ...field("string"), unique: true } })),
      hints: [],
    });
    expect(unique).toBe('CREATE UNIQUE INDEX "task_title_unique" ON "task" ("title");');

    const beforeEnum = projection(
      task({
        state: { type: { kind: "enum", values: ["open", "closed", "archived"] } },
      }),
    );
    const afterEnum = projection(
      task({
        state: { type: { kind: "enum", values: ["open", "closed"] } },
      }),
    );
    await expect(
      renderApprovedKitDiff({ before: beforeEnum, after: afterEnum, hints: [] }),
    ).resolves.toBe("");
    await expect(
      renderApprovedKitDiff({ before: afterEnum, after: afterEnum, hints: [] }),
    ).resolves.toBe("");
  });

  it("selects RC4 index creation when a reference index becomes unique", async () => {
    const before = projection(parent, task({ parent: reference("Parent") }));
    const after = projection(
      parent,
      task({
        parent: { ...reference("Parent"), unique: true },
      }),
    );

    await expect(
      renderApprovedKitDiff({
        before,
        after,
        hints: [createIndex("task_parent_unique")],
      }),
    ).resolves.toBe(
      [
        'DROP INDEX "task_parent_reference_idx";',
        'CREATE UNIQUE INDEX "task_parent_unique" ON "task" ("parent");',
      ].join("\n"),
    );
  });

  it("refuses missing, unexpected, and duplicate index-create hints", async () => {
    const referenceBefore = projection(parent, task({ parent: reference("Parent") }));
    const referenceAfter = projection(
      parent,
      task({
        parent: { ...reference("Parent"), unique: true },
      }),
    );
    expectKitRefusal(
      await renderApprovedKitDiff({
        before: referenceBefore,
        after: referenceAfter,
        hints: [],
      }).catch((error: unknown) => error),
      "missing-hint",
    );

    const scalarBefore = projection(task({ title: field("string") }));
    const scalarAfter = projection(
      task({
        title: { ...field("string"), unique: true },
      }),
    );
    expectKitRefusal(
      await renderApprovedKitDiff({
        before: scalarBefore,
        after: scalarAfter,
        hints: [createIndex("task_title_unique")],
      }).catch((error: unknown) => error),
      "unexpected-hint",
    );

    const hint = createIndex("task_parent_unique");
    expectKitRefusal(
      await renderApprovedKitDiff({
        before: referenceBefore,
        after: referenceAfter,
        hints: [hint, hint],
      }).catch((error: unknown) => error),
      "unexpected-hint",
    );
  });

  it("returns deterministic normalized SQL", async () => {
    const before = projection(task({ title: field("string") }));
    const after = projection(task({ title: field("string"), score: field("number") }));

    const first = await renderApprovedKitDiff({ before, after, hints: [] });
    const second = await renderApprovedKitDiff({ before, after, hints: [] });
    expect(first).toBe(second);
    expect(first).toBe('ALTER TABLE "task" ADD COLUMN "score" double precision;');
  });

  it("refuses missing, unexpected, and logical whole-rename hints", async () => {
    const before = projection(task({ title: field("string") }));
    const afterDrop = projection(task({}));
    expectKitRefusal(
      await renderApprovedKitDiff({ before, after: afterDrop, hints: [] }).catch(
        (error: unknown) => error,
      ),
      "missing-hint",
    );
    expectKitRefusal(
      await renderApprovedKitDiff({
        before,
        after: projection(task({ title: field("string"), done: field("boolean") })),
        hints: [drop("title")],
      }).catch((error: unknown) => error),
      "unexpected-hint",
    );
    expectKitRefusal(
      await renderApprovedKitDiff({
        before,
        after: projection(task({ summary: field("string") })),
        hints: [],
      }).catch((error: unknown) => error),
      "unsupported-destructive-diff",
    );
  });

  it("supports only an explicitly selected one-step physical rename hint", async () => {
    const sql = await renderApprovedKitDiff({
      before: projection(task({ title: field("string") })),
      after: projection(task({ summary: field("string") })),
      hints: [
        {
          kind: "rename-column",
          schema: "public",
          table: "task",
          from: "title",
          to: "summary",
        },
      ],
    });
    expect(sql).toBe('ALTER TABLE "task" RENAME COLUMN "title" TO "summary";');
  });

  it("keeps retype and reference-retarget outside the wrapper", async () => {
    const retype = await renderApprovedKitDiff({
      before: projection(task({ value: field("string") })),
      after: projection(task({ value: field("number") })),
      hints: [],
    }).catch((error: unknown) => error);
    expectKitRefusal(retype, "unsupported-destructive-diff");

    const other = entity("Other", {});
    const retarget = await renderApprovedKitDiff({
      before: projection(parent, other, task({ owner: reference("Parent") })),
      after: projection(parent, other, task({ owner: reference("Other") })),
      hints: [],
    }).catch((error: unknown) => error);
    expectKitRefusal(retarget, "unsupported-destructive-diff");
  });

  it("refuses empty Kit SQL", async () => {
    kitControl.migration = () => [" \r\n\t\n"];
    expectKitRefusal(
      await renderApprovedKitDiff({
        before: projection(task({ title: field("string") })),
        after: projection(task({ title: field("string"), done: field("boolean") })),
        hints: [],
      }).catch((error: unknown) => error),
      "malformed-sql",
    );
  });

  it("requires canonical projection and privately branded refusal provenance", async () => {
    const canonical = projection(task({ title: field("string") }));
    const forged = Object.freeze({ ...canonical });
    expectKitRefusal(
      await renderApprovedKitDiff({
        before: forged,
        after: canonical,
        hints: [],
      }).catch((error: unknown) => error),
      "projection-not-normalized",
    );

    kitControl.migration = () => {
      throw Object.assign(new Error("forged coded failure"), {
        name: "KitDiffError",
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: { params: { phase: "malformed-sql" } },
      });
    };
    expectKitRefusal(
      await renderApprovedKitDiff({
        before: canonical,
        after: projection(task({ title: field("string"), done: field("boolean") })),
        hints: [],
      }).catch((error: unknown) => error),
      "kit-result",
    );
  });

  it("treats field declaration order and logical optionality as physical no-changes", async () => {
    const ordered = projection(
      task({
        title: field("string"),
        done: field("boolean"),
      }),
    );
    const reorderedOptional = projection(
      task({
        done: { ...field("boolean"), optional: true },
        title: { ...field("string"), optional: true },
      }),
    );
    await expect(
      renderApprovedKitDiff({
        before: ordered,
        after: reorderedOptional,
        hints: [],
      }),
    ).resolves.toBe("");
  });
});

describe("approved empty-database Kit bootstrap", () => {
  it("renders CREATE TABLE for an empty-to-declared projection", async () => {
    const sql = await renderApprovedKitBootstrap(projection(task({ title: field("string") })));
    expect(sql).toContain('CREATE TABLE "task"');
    expect(sql).toContain('"id" uuid');
    expect(sql).toContain('"title" text');
    expect(sql).toContain("PRIMARY KEY");
    expect(sql).not.toMatch(/karst-kit-|snapshot|migration|\d{14}/i);
  });

  it("returns empty SQL when both sides are empty", async () => {
    await expect(
      renderApprovedKitDiff({
        before: projection(),
        after: projection(),
        hints: [],
      }),
    ).resolves.toBe("");
  });

  it("orders self-reference and cross-entity foreign keys as Kit CREATE output", async () => {
    const sql = await renderApprovedKitBootstrap(
      projection(
        parent,
        entity("Task", {
          title: field("string"),
          parent: reference("Parent"),
          owner: { type: { kind: "reference", entity: "Task" }, optional: true },
        }),
      ),
    );
    expect(sql).toContain('CREATE TABLE "parent"');
    expect(sql).toContain('CREATE TABLE "task"');
    expect(sql).toContain('REFERENCES "parent"("id")');
    expect(sql).toContain('REFERENCES "task"("id")');
    expect(sql).toContain("ON DELETE RESTRICT");
    expect(sql).toContain('CREATE INDEX "task_parent_reference_idx"');
  });

  it("restores quoted identifiers from an empty baseline", async () => {
    const sql = await renderApprovedKitBootstrap(
      projection(
        entity('Ta"sk', {
          'ti"tle': field("string"),
        }),
      ),
    );
    expect(sql).toContain('CREATE TABLE "ta""sk"');
    expect(sql).toContain('"ti""tle" text');
    expect(sql).not.toMatch(/__karst_kit_/);
  });

  it("emits the unique index for a unique field created from empty", async () => {
    const sql = await renderApprovedKitBootstrap(
      projection(
        task({
          title: { ...field("string"), unique: true },
        }),
      ),
    );
    expect(sql).toContain('CREATE UNIQUE INDEX "task_title_unique" ON "task" ("title")');
  });

  it("refuses a drop hint when the before projection is empty", async () => {
    expectKitRefusal(
      await renderApprovedKitDiff({
        before: projection(),
        after: projection(task({ title: field("string") })),
        hints: [drop("title")],
      }).catch((error: unknown) => error),
      "unexpected-hint",
    );
  });
});

describe("Kit statement order for Karst-stated changes", () => {
  it("states a rename after CREATE TABLE and foreign-key drops, before index and column drops", async () => {
    await expect(
      renderApprovedKitDiff({
        before: projection(task({ title: field("string") })),
        after: projection(
          entity("Aaa", { x: field("string") }),
          task({ summary: field("string") }),
        ),
        hints: [rename("task", "title", "summary")],
      }),
    ).resolves.toBe(
      [
        'CREATE TABLE "aaa" (',
        '\t"id" uuid,',
        '\t"x" text,',
        '\tCONSTRAINT "aaa_pkey" PRIMARY KEY("id")',
        ");",
        "",
        'ALTER TABLE "task" RENAME COLUMN "title" TO "summary";',
      ].join("\n"),
    );

    await expect(
      renderApprovedKitDiff({
        before: projection(parent, task({ title: field("string"), parent: reference("Parent") })),
        after: projection(parent, task({ summary: field("string") })),
        hints: [rename("task", "title", "summary"), drop("parent")],
      }),
    ).resolves.toBe(
      [
        'ALTER TABLE "task" DROP CONSTRAINT "task_parent_reference_fk";',
        'ALTER TABLE "task" RENAME COLUMN "title" TO "summary";',
        'DROP INDEX "task_parent_reference_idx";',
        'ALTER TABLE "task" DROP COLUMN "parent";',
      ].join("\n"),
    );

    await expect(
      renderApprovedKitDiff({
        before: projection(task({ title: field("string") })),
        after: projection(task({ summary: field("string"), done: field("boolean") })),
        hints: [rename("task", "title", "summary")],
      }),
    ).resolves.toBe(
      [
        'ALTER TABLE "task" RENAME COLUMN "title" TO "summary";',
        'ALTER TABLE "task" ADD COLUMN "done" boolean;',
      ].join("\n"),
    );
  });

  it("orders several renames by table and then column position, not by hint order", async () => {
    await expect(
      renderApprovedKitDiff({
        before: projection(
          task({ a: field("string"), b: field("string") }),
          entity("Other", { c: field("string") }),
        ),
        after: projection(
          task({ a2: field("string"), b2: field("string") }),
          entity("Other", { c2: field("string") }),
        ),
        hints: [rename("task", "b", "b2"), rename("other", "c", "c2"), rename("task", "a", "a2")],
      }),
    ).resolves.toBe(
      [
        'ALTER TABLE "other" RENAME COLUMN "c" TO "c2";',
        'ALTER TABLE "task" RENAME COLUMN "a" TO "a2";',
        'ALTER TABLE "task" RENAME COLUMN "b" TO "b2";',
      ].join("\n"),
    );
  });

  it("refuses two renames onto one column or out of one column as unexpected hints", async () => {
    expectKitRefusal(
      await renderApprovedKitDiff({
        before: projection(task({ a: field("string"), b: field("string") })),
        after: projection(task({ x: field("string") })),
        hints: [rename("task", "a", "x"), rename("task", "b", "x")],
      }).catch((error: unknown) => error),
      "unexpected-hint",
    );

    expectKitRefusal(
      await renderApprovedKitDiff({
        before: projection(task({ a: field("string") })),
        after: projection(task({ x: field("string"), y: field("string") })),
        hints: [rename("task", "a", "x"), rename("task", "a", "y")],
      }).catch((error: unknown) => error),
      "unexpected-hint",
    );
  });

  it("refuses an empty Kit result for a change beside an approved rename", async () => {
    kitControl.migration = () => [];
    expectKitRefusal(
      await renderApprovedKitDiff({
        before: projection(task({ title: field("string") })),
        after: projection(task({ summary: field("string"), done: field("boolean") })),
        hints: [rename("task", "title", "summary")],
      }).catch((error: unknown) => error),
      "kit-result",
    );
  });

  it("refuses Kit statements beside a rename that is the whole change", async () => {
    kitControl.migration = () => ['ALTER TABLE "x" ADD COLUMN "y" boolean;'];
    expectKitRefusal(
      await renderApprovedKitDiff({
        before: projection(task({ title: field("string") })),
        after: projection(task({ summary: field("string") })),
        hints: [rename("task", "title", "summary")],
      }).catch((error: unknown) => error),
      "kit-result",
    );
  });

  it("drops a replaced reference index with the other indexes its table loses", async () => {
    const before = projection(
      parent,
      task({
        parent: { ...reference("Parent"), unique: true },
        a: { ...field("string"), unique: true },
      }),
    );
    await expect(
      renderApprovedKitDiff({
        before,
        after: projection(parent, task({ parent: reference("Parent") })),
        hints: [createIndex("task_parent_reference_idx"), drop("a")],
      }),
    ).resolves.toBe(
      [
        'DROP INDEX "task_parent_unique";',
        'DROP INDEX "task_a_unique";',
        'ALTER TABLE "task" DROP COLUMN "a";',
        'CREATE INDEX "task_parent_reference_idx" ON "task" ("parent");',
      ].join("\n"),
    );

    await expect(
      renderApprovedKitDiff({
        before,
        after: projection(parent, task({ parent: reference("Parent"), a: field("string") })),
        hints: [createIndex("task_parent_reference_idx")],
      }),
    ).resolves.toBe(
      [
        'DROP INDEX "task_parent_unique";',
        'DROP INDEX "task_a_unique";',
        'CREATE INDEX "task_parent_reference_idx" ON "task" ("parent");',
      ].join("\n"),
    );
  });

  it("renames a unique column's index with it in a table whose reference index is replaced", async () => {
    await expect(
      renderApprovedKitDiff({
        before: projection(
          parent,
          task({
            parent: { ...reference("Parent"), unique: true },
            a: { ...field("string"), unique: true },
          }),
        ),
        after: projection(
          parent,
          task({
            parent: reference("Parent"),
            b: { ...field("string"), unique: true },
          }),
        ),
        hints: [createIndex("task_parent_reference_idx"), rename("task", "a", "b")],
      }),
    ).resolves.toBe(
      [
        'ALTER TABLE "task" RENAME COLUMN "a" TO "b";',
        'ALTER INDEX "task_a_unique" RENAME TO "task_b_unique";',
        'DROP INDEX "task_parent_unique";',
        'CREATE INDEX "task_parent_reference_idx" ON "task" ("parent");',
      ].join("\n"),
    );
  });

  it("renames the indexes and constraints named after a renamed unique or reference column", async () => {
    await expect(
      renderApprovedKitDiff({
        before: projection(task({ a: { ...field("string"), unique: true } })),
        after: projection(task({ b: { ...field("string"), unique: true } })),
        hints: [rename("task", "a", "b")],
      }),
    ).resolves.toBe(
      [
        'ALTER TABLE "task" RENAME COLUMN "a" TO "b";',
        'ALTER INDEX "task_a_unique" RENAME TO "task_b_unique";',
      ].join("\n"),
    );

    await expect(
      renderApprovedKitDiff({
        before: projection(parent, task({ a: reference("Parent") })),
        after: projection(parent, task({ b: reference("Parent") })),
        hints: [rename("task", "a", "b")],
      }),
    ).resolves.toBe(
      [
        'ALTER TABLE "task" RENAME COLUMN "a" TO "b";',
        'ALTER INDEX "task_a_reference_idx" RENAME TO "task_b_reference_idx";',
        'ALTER TABLE "task" RENAME CONSTRAINT "task_a_reference_fk" TO "task_b_reference_fk";',
      ].join("\n"),
    );
  });

  it("renames a table with its derived names while references to it stay", async () => {
    const todo = (name: string) =>
      entity(name, { title: { ...field("string"), unique: true }, parent: reference(name) });
    await expect(
      renderApprovedKitDiff({
        before: projection(todo("Todo"), entity("Comment", { todo: reference("Todo") })),
        after: projection(todo("Task"), entity("Comment", { todo: reference("Task") })),
        hints: [{ kind: "rename-table", schema: "public", from: "todo", to: "task" }],
      }),
    ).resolves.toBe(
      [
        'ALTER TABLE "todo" RENAME TO "task";',
        'ALTER TABLE "task" RENAME CONSTRAINT "todo_pkey" TO "task_pkey";',
        'ALTER INDEX "todo_title_unique" RENAME TO "task_title_unique";',
        'ALTER INDEX "todo_parent_reference_idx" RENAME TO "task_parent_reference_idx";',
        'ALTER TABLE "task" RENAME CONSTRAINT "todo_parent_reference_fk" TO "task_parent_reference_fk";',
      ].join("\n"),
    );
  });

  it("refuses a table rename hint the projections do not explain", async () => {
    expectKitRefusal(
      await renderApprovedKitDiff({
        before: projection(entity("Todo", { title: field("string") })),
        after: projection(
          entity("Task", { title: field("string") }),
          entity("Todo", { title: field("string") }),
        ),
        hints: [{ kind: "rename-table", schema: "public", from: "todo", to: "task" }],
      }).catch((error: unknown) => error),
      "unexpected-hint",
    );
  });

  it("refuses an index drop and create Kit would ask to pair", async () => {
    expectKitRefusal(
      await renderApprovedKitDiff({
        before: projection(task({ a: { ...field("string"), unique: true }, b: field("string") })),
        after: projection(task({ b: { ...field("string"), unique: true } })),
        hints: [drop("a")],
      }).catch((error: unknown) => error),
      "kit-missing-hints",
    );
  });

  it("drops a replaced reference index in Kit's drop position", async () => {
    await expect(
      renderApprovedKitDiff({
        before: projection(parent, task({ parent: { ...reference("Parent"), unique: true } })),
        after: projection(parent, task({ parent: reference("Parent") })),
        hints: [createIndex("task_parent_reference_idx")],
      }),
    ).resolves.toBe(
      [
        'DROP INDEX "task_parent_unique";',
        'CREATE INDEX "task_parent_reference_idx" ON "task" ("parent");',
      ].join("\n"),
    );

    await expect(
      renderApprovedKitDiff({
        before: projection(parent, task({ parent: reference("Parent"), title: field("string") })),
        after: projection(
          parent,
          task({
            parent: { ...reference("Parent"), unique: true },
            summary: field("string"),
          }),
        ),
        hints: [createIndex("task_parent_unique"), rename("task", "title", "summary")],
      }),
    ).resolves.toBe(
      [
        'ALTER TABLE "task" RENAME COLUMN "title" TO "summary";',
        'DROP INDEX "task_parent_reference_idx";',
        'CREATE UNIQUE INDEX "task_parent_unique" ON "task" ("parent");',
      ].join("\n"),
    );

    await expect(
      renderApprovedKitDiff({
        before: projection(parent, task({ parent: reference("Parent") })),
        after: projection(
          parent,
          entity("Aaa", { x: field("string") }),
          task({
            parent: { ...reference("Parent"), unique: true },
            done: field("boolean"),
          }),
        ),
        hints: [createIndex("task_parent_unique")],
      }),
    ).resolves.toBe(
      [
        'CREATE TABLE "aaa" (',
        '\t"id" uuid,',
        '\t"x" text,',
        '\tCONSTRAINT "aaa_pkey" PRIMARY KEY("id")',
        ");",
        "",
        'DROP INDEX "task_parent_reference_idx";',
        'ALTER TABLE "task" ADD COLUMN "done" boolean;',
        'CREATE UNIQUE INDEX "task_parent_unique" ON "task" ("parent");',
      ].join("\n"),
    );
  });
});

describe("Kit generation isolation and authoring API", () => {
  it("keeps the public authoring API to synchronous transitions, standalone migrations and the planner warm", () => {
    expect(Object.keys(generation).sort()).toEqual([
      "emitShapeTransition",
      "generateStandaloneCollectionMigration",
      "generateStandaloneSqliteCollectionMigration",
      "warmShapePlanner",
    ]);
  });

  it("isolates overlapping in-process generations without mixing SQL", async () => {
    const [done, score, bootstrap] = await Promise.all([
      renderApprovedKitDiff({
        before: projection(task({ title: field("string") })),
        after: projection(task({ title: field("string"), done: field("boolean") })),
        hints: [],
      }),
      renderApprovedKitDiff({
        before: projection(task({ title: field("string") })),
        after: projection(task({ title: field("string"), score: field("number") })),
        hints: [],
      }),
      renderApprovedKitBootstrap(projection(entity("Other", { title: field("string") }))),
    ]);
    expect(done).toBe('ALTER TABLE "task" ADD COLUMN "done" boolean;');
    expect(score).toBe('ALTER TABLE "task" ADD COLUMN "score" double precision;');
    expect(bootstrap).toContain('CREATE TABLE "other"');
    expect(bootstrap).toContain('"title" text');
  });
});
