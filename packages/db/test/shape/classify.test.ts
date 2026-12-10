import { describe, expect, it } from "vitest";
import type { EntityStatement, FieldSpec } from "@karst/nf-core";
import { classifyShapeChange } from "@karst/db/shape";
import { compatibleTransitionDetails, projectShape } from "@karst/db/shape";
import { emitShapeTransition } from "@karst/db/shape/generation";

/** Kit DDL of the synchronous transition between two rosters. */
async function transitionDdl(
  _prev: EntityStatement,
  _next: EntityStatement,
  roster: {
    readonly before: readonly EntityStatement[];
    readonly after: readonly EntityStatement[];
  },
): Promise<readonly string[] | undefined> {
  const target = projectShape(roster.after);
  const { packet } = await emitShapeTransition(roster.before, [], [], target);
  return compatibleTransitionDetails(packet, target)?.ddl;
}

/**
 * Classification-table goldens for the pure classifier.
 * `classifyShapeChange` is a pure function of two `EntityStatement`s — no IO, no
 * policy — with deterministic output (changes sorted by field name). Each entity
 * below is the SAME entity ("Task") across two shape versions; table identity is
 * stable across shape versions, so the classifier compares fields only.
 */
const task = (fields: Record<string, FieldSpec>): EntityStatement => ({
  stmt: "entity",
  name: "Task",
  fields,
});

const S: FieldSpec = { type: { kind: "string" } };
const N: FieldSpec = { type: { kind: "number" } };
const B: FieldSpec = { type: { kind: "blob" } };

describe("classifyShapeChange — identical", () => {
  it("byte-equal fields classify identical", () => {
    const a = task({ title: S, count: N });
    const b = task({ title: { type: { kind: "string" } }, count: { type: { kind: "number" } } });
    expect(classifyShapeChange(a, b)).toEqual({ class: "identical" });
  });

  it("an enum colors-only change is no shape change", () => {
    const plain = task({ status: { type: { kind: "enum", values: ["open", "done"] } } });
    const colored = task({
      status: { type: { kind: "enum", values: ["open", "done"], colors: { done: "green" } } },
    });
    const recolored = task({
      status: {
        type: { kind: "enum", values: ["open", "done"], colors: { open: "gray", done: "teal" } },
      },
    });
    expect(classifyShapeChange(plain, colored)).toEqual({ class: "identical" });
    expect(classifyShapeChange(colored, recolored)).toEqual({ class: "identical" });
  });

  it("a number decimals-only change is no shape change", () => {
    const priced = task({ price: { type: { kind: "number", decimals: 2 } } });
    expect(classifyShapeChange(task({ price: N }), priced)).toEqual({ class: "identical" });
    expect(
      classifyShapeChange(priced, task({ price: { type: { kind: "number", decimals: 3 } } })),
    ).toEqual({ class: "identical" });
  });

  it("blob↔blob types compare equal", () => {
    expect(
      classifyShapeChange(task({ avatar: B }), task({ avatar: { type: { kind: "blob" } } })),
    ).toEqual({
      class: "identical",
    });
  });
});

describe("classifyShapeChange — compatible column", () => {
  it("add optional field → compatible + Kit structural SQL", async () => {
    const prev = task({ title: S });
    const next = task({ title: S, note: { type: { kind: "string" }, optional: true } });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "compatible",
      changes: [{ kind: "add-optional-field", field: "note" }],
    });
    await expect(transitionDdl(prev, next, { before: [prev], after: [next] })).resolves.toEqual([
      'ALTER TABLE "task" ADD COLUMN "note" text;',
    ]);
  });

  it("add field with default → compatible + Kit structural SQL", async () => {
    const prev = task({ title: S });
    const next = task({ title: S, count: { type: { kind: "number" }, default: 0 } });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "compatible",
      changes: [{ kind: "add-defaulted-field", field: "count" }],
    });
    await expect(transitionDdl(prev, next, { before: [prev], after: [next] })).resolves.toEqual([
      'ALTER TABLE "task" ADD COLUMN "count" double precision;',
    ]);
  });

  it("required → optional → compatible, zero structural SQL (validator-owned)", async () => {
    const prev = task({ assignee: { type: { kind: "reference", entity: "User" } } });
    const next = task({
      assignee: { type: { kind: "reference", entity: "User" }, optional: true },
    });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "compatible",
      changes: [{ kind: "required-to-optional", field: "assignee" }],
    });
    await expect(
      transitionDdl(prev, next, {
        before: [prev, { stmt: "entity", name: "User", fields: {} }],
        after: [next, { stmt: "entity", name: "User", fields: {} }],
      }),
    ).resolves.toEqual([]);
  });

  it("append enum member → compatible, zero structural SQL (enum is text + validator)", async () => {
    const prev = task({ status: { type: { kind: "enum", values: ["open", "done"] } } });
    const next = task({ status: { type: { kind: "enum", values: ["open", "done", "archived"] } } });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "compatible",
      changes: [{ kind: "enum-append", field: "status", added: ["archived"] }],
    });
    await expect(transitionDdl(prev, next, { before: [prev], after: [next] })).resolves.toEqual([]);
    // A value a template write inserts between two others is the same compatible change.
    const between = task({
      status: { type: { kind: "enum", values: ["open", "blocked", "done"] } },
    });
    expect(classifyShapeChange(prev, between)).toEqual({
      class: "compatible",
      changes: [{ kind: "enum-append", field: "status", added: ["blocked"] }],
    });
    await expect(
      transitionDdl(prev, between, { before: [prev], after: [between] }),
    ).resolves.toEqual([]);
  });

  it("adding an optional blob uses the ordinary add-field path + Kit structural SQL", async () => {
    const prev = task({ title: S });
    const next = task({ title: S, avatar: { ...B, optional: true } });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "compatible",
      changes: [{ kind: "add-optional-field", field: "avatar" }],
    });
    await expect(transitionDdl(prev, next, { before: [prev], after: [next] })).resolves.toEqual([
      'ALTER TABLE "task" ADD COLUMN "avatar" jsonb;',
    ]);
  });
});

describe("classifyShapeChange — destructive column", () => {
  it("remove field → destructive (pure deletion needs no migration fn)", () => {
    const prev = task({ title: S, note: S });
    const next = task({ title: S });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "destructive",
      changes: [{ kind: "remove-field", field: "note" }],
      needsMigrationFn: false,
    });
  });

  it("add required field without default → destructive", () => {
    const prev = task({ title: S });
    const next = task({ title: S, owner: S });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "destructive",
      changes: [{ kind: "add-required-field", field: "owner" }],
      needsMigrationFn: false,
    });
  });

  it("optional → required → destructive", () => {
    const prev = task({
      assignee: { type: { kind: "reference", entity: "User" }, optional: true },
    });
    const next = task({ assignee: { type: { kind: "reference", entity: "User" } } });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "destructive",
      changes: [{ kind: "optional-to-required", field: "assignee" }],
      needsMigrationFn: false,
    });
  });

  it("type change → destructive + needsMigrationFn (value mapping)", () => {
    const prev = task({ count: N });
    const next = task({ count: S });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "destructive",
      changes: [
        { kind: "retype-field", field: "count", from: { kind: "number" }, to: { kind: "string" } },
      ],
      needsMigrationFn: true,
    });
  });

  it("blob↔other types compare unequal and classify as retype", () => {
    expect(classifyShapeChange(task({ avatar: B }), task({ avatar: S }))).toEqual({
      class: "destructive",
      changes: [
        { kind: "retype-field", field: "avatar", from: { kind: "blob" }, to: { kind: "string" } },
      ],
      needsMigrationFn: true,
    });
  });

  it("enum member removal → enum-narrow, destructive + needsMigrationFn", () => {
    const prev = task({ status: { type: { kind: "enum", values: ["open", "done"] } } });
    const next = task({ status: { type: { kind: "enum", values: ["open"] } } });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "destructive",
      changes: [{ kind: "enum-narrow", field: "status", removed: ["done"] }],
      needsMigrationFn: true,
    });
  });

  it("enum member rename (remove+add values) → enum-narrow (destructive), added folded", () => {
    const prev = task({ status: { type: { kind: "enum", values: ["open", "done"] } } });
    const next = task({ status: { type: { kind: "enum", values: ["open", "archived"] } } });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "destructive",
      changes: [{ kind: "enum-narrow", field: "status", removed: ["done"] }],
      needsMigrationFn: true,
    });
  });

  it("unique-ify existing field → destructive, no migration fn", () => {
    const prev = task({ email: S });
    const next = task({ email: { type: { kind: "string" }, unique: true } });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "destructive",
      changes: [{ kind: "unique-ify", field: "email" }],
      needsMigrationFn: false,
    });
  });

  it("ref retarget → destructive + needsMigrationFn (stored ids point at the old target)", () => {
    const prev = task({ owner: { type: { kind: "reference", entity: "User" } } });
    const next = task({ owner: { type: { kind: "reference", entity: "Account" } } });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "destructive",
      changes: [{ kind: "ref-retarget", field: "owner", from: "User", to: "Account" }],
      needsMigrationFn: true,
    });
  });
});

describe("classifyShapeChange — remove plus add", () => {
  it("stays two changes and needs no migration fn: without a declared rename they are unrelated", () => {
    expect(classifyShapeChange(task({ oldName: S }), task({ newName: S }))).toEqual({
      class: "destructive",
      // sorted by field name: newName < oldName
      changes: [
        { kind: "add-required-field", field: "newName" },
        { kind: "remove-field", field: "oldName" },
      ],
      needsMigrationFn: false,
    });
  });
});

describe("classifyShapeChange — mixed compatible + destructive", () => {
  it("classifies destructive and lists ALL changes (compatible + destructive)", () => {
    const prev = task({ a: S, b: { type: { kind: "string" }, optional: true } });
    const next = task({ a: S, b: S, c: { type: { kind: "string" }, optional: true } });
    // b: optional→required (destructive); c: add optional (compatible)
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "destructive",
      changes: [
        { kind: "optional-to-required", field: "b" },
        { kind: "add-optional-field", field: "c" },
      ],
      needsMigrationFn: false,
    });
  });
});

describe("classifyShapeChange — needsMigrationFn is exactly the value-mapping classes", () => {
  const retype = classifyShapeChange(task({ x: N }), task({ x: S }));
  const narrow = classifyShapeChange(
    task({ s: { type: { kind: "enum", values: ["a", "b"] } } }),
    task({ s: { type: { kind: "enum", values: ["a"] } } }),
  );
  const removePlusAdd = classifyShapeChange(task({ old: S }), task({ neu: S }));
  const pureRemove = classifyShapeChange(task({ a: S, b: S }), task({ a: S }));
  const addRequired = classifyShapeChange(task({ a: S }), task({ a: S, b: S }));
  const uniqueIfy = classifyShapeChange(
    task({ e: S }),
    task({ e: { type: { kind: "string" }, unique: true } }),
  );
  const optToReq = classifyShapeChange(
    task({ a: { type: { kind: "string" }, optional: true } }),
    task({ a: S }),
  );
  const refRetarget = classifyShapeChange(
    task({ r: { type: { kind: "reference", entity: "A" } } }),
    task({ r: { type: { kind: "reference", entity: "B" } } }),
  );

  const needs = (c: ReturnType<typeof classifyShapeChange>) =>
    c.class === "destructive" ? c.needsMigrationFn : false;

  it("true for retype, enum-narrow, ref-retarget", () => {
    expect(needs(retype)).toBe(true);
    expect(needs(narrow)).toBe(true);
    expect(needs(refRetarget)).toBe(true);
  });
  it("false for remove-plus-add, pure-remove, add-required, unique-ify, optional→required", () => {
    expect(needs(removePlusAdd)).toBe(false);
    expect(needs(pureRemove)).toBe(false);
    expect(needs(addRequired)).toBe(false);
    expect(needs(uniqueIfy)).toBe(false);
    expect(needs(optToReq)).toBe(false);
  });
});

describe("classifyShapeChange — deterministic ordering", () => {
  it("multiple added compatible fields sort by field name; Kit SQL follows declaration order", async () => {
    const prev = task({ title: S });
    const next = task({
      title: S,
      zeta: { type: { kind: "boolean" }, optional: true },
      alpha: { type: { kind: "number" }, default: 0 },
    });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "compatible",
      changes: [
        { kind: "add-defaulted-field", field: "alpha" },
        { kind: "add-optional-field", field: "zeta" },
      ],
    });
    await expect(transitionDdl(prev, next, { before: [prev], after: [next] })).resolves.toEqual([
      'ALTER TABLE "task" ADD COLUMN "zeta" boolean;\nALTER TABLE "task" ADD COLUMN "alpha" double precision;',
    ]);
  });

  it("compatible changes retain their field/type metadata and Kit SQL", async () => {
    const prev = task({ title: S });
    const next = task({
      title: S,
      due: { type: { kind: "date" }, optional: true },
      link: { type: { kind: "reference", entity: "Doc" }, optional: true },
    });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "compatible",
      changes: [
        { kind: "add-optional-field", field: "due" },
        { kind: "add-optional-field", field: "link" },
      ],
    });
    const doc: EntityStatement = { stmt: "entity", name: "Doc", fields: {} };
    await expect(
      transitionDdl(prev, next, {
        before: [prev, doc],
        after: [next, doc],
      }),
    ).resolves.toEqual([
      'ALTER TABLE "task" ADD COLUMN "due" timestamp with time zone;\nALTER TABLE "task" ADD COLUMN "link" uuid;\nCREATE INDEX "task_link_reference_idx" ON "task" ("link");\nALTER TABLE "task" ADD CONSTRAINT "task_link_reference_fk" FOREIGN KEY ("link") REFERENCES "doc"("id") ON DELETE RESTRICT;',
    ]);
  });
});

describe("classifyShapeChange — documented edge calls", () => {
  it("default value change alone is NOT classified — compatible with no changes (not identical)", () => {
    const prev = task({ n: { type: { kind: "number" }, default: 1 } });
    const next = task({ n: { type: { kind: "number" }, default: 2 } });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "compatible",
      changes: [],
    });
  });

  it("un-unique-ifying an existing field is not in the shape-change vocabulary — compatible, no change", () => {
    const prev = task({ e: { type: { kind: "string" }, unique: true } });
    const next = task({ e: S });
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "compatible",
      changes: [],
    });
  });

  it("adding a NEW field that is unique is conservatively destructive (documented)", () => {
    const prev = task({ title: S });
    const next = task({
      title: S,
      slug: { type: { kind: "string" }, optional: true, unique: true },
    });
    // add-optional-field is compatible, but the unique index makes the whole change destructive;
    // both changes are listed. No value mapping ⇒ needsMigrationFn false.
    expect(classifyShapeChange(prev, next)).toEqual({
      class: "destructive",
      changes: [
        { kind: "add-optional-field", field: "slug" },
        { kind: "unique-ify", field: "slug" },
      ],
      needsMigrationFn: false,
    });
  });
});
