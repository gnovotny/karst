import { describe, expect, it } from "vitest";
import type { EntityStatement } from "@karst/nf-core";
import { validate, writeValueRepair } from "@karst/db/shape";
import { blobEntity, taskEntity } from "./fixtures";

/**
 * Write-validation. `fields` is a `Record<string, FieldSpec>`; the
 * validator owns required-ness (DDL NOT NULL guards only `id`). Codes
 * KST_REQUIRED_FIELD_MISSING, KST_ENUM_VALUE_INVALID, KST_FIELD_TYPE_MISMATCH, KST_RESERVED_FIELD_WRITTEN, KST_UNKNOWN_FIELD (docs/specs/diagnostics.md).
 */

/** An entity exercising the pre-blob scalar/reference kinds plus a literal default. */
const wideEntity: EntityStatement = {
  stmt: "entity",
  name: "Wide",
  fields: {
    title: { type: { kind: "string" } },
    count: { type: { kind: "number" } },
    active: { type: { kind: "boolean" } },
    status: { type: { kind: "enum", values: ["open", "done"] } },
    owner: { type: { kind: "reference", entity: "User" } },
    dueDate: { type: { kind: "date" } },
    note: { type: { kind: "string" }, optional: true },
    priority: { type: { kind: "enum", values: ["low", "high"] }, default: "low" },
  },
};

const UUID = "00000000-0000-8000-8000-000000000000";
const BLOB_REF = `sha256-${"a".repeat(64)}`;
const NON_ENUMERABLE_BLOB_REF = Object.defineProperty({}, "ref", { value: BLOB_REF });

describe("validate", () => {
  const documentEntity: EntityStatement = {
    stmt: "entity",
    name: "Order",
    fields: {
      lines: { type: { kind: "json" } },
      metadata: { type: { kind: "json" }, optional: true },
    },
  };

  it("owns complete JSON documents without changing nested nulls or array order", () => {
    const lines = [
      { sku: "A", quantity: 2, note: null },
      { sku: "B", quantity: 1, note: null },
    ];
    const result = validate(documentEntity, "insert", { lines });
    expect(result).toEqual({ ok: true, row: { lines } });
    lines[0]!.quantity = 99;
    if (!result.ok) throw new Error("expected JSON document");
    expect(result.row.lines).toEqual([
      { sku: "A", quantity: 2, note: null },
      { sku: "B", quantity: 1, note: null },
    ]);
    expect(Object.isFrozen(result.row.lines)).toBe(true);
    expect(Object.isFrozen((result.row.lines as unknown[])[0])).toBe(true);
    expect(validate(documentEntity, "update", { metadata: null })).toEqual({
      ok: true,
      row: { metadata: null },
    });
    expect(validate(documentEntity, "update", {})).toEqual({ ok: true, row: {} });
    const special = JSON.parse('{"__proto__":{"saved":true},"constructor":null}');
    const owned = validate(documentEntity, "update", { lines: special });
    expect(owned).toEqual({ ok: true, row: { lines: special } });
  });

  it("snapshots JSON defaults on each insert and preserves omission, override and optional-null semantics", () => {
    const source = [{ sku: "A", options: { active: false, note: null } }];
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Defaulted",
      fields: {
        lines: { type: { kind: "json" }, default: source },
        metadata: { type: { kind: "json" }, optional: true, default: null },
      },
    };
    const first = validate(entity, "insert", {});
    const second = validate(entity, "insert", {});
    expect(first).toEqual({ ok: true, row: { lines: source, metadata: null } });
    expect(second).toEqual(first);
    if (!first.ok || !second.ok) throw new Error("expected defaulted documents");
    expect(first.row.lines).not.toBe(source);
    expect(first.row.lines).not.toBe(second.row.lines);
    source[0]!.options.active = true;
    expect(first.row.lines).toEqual([{ sku: "A", options: { active: false, note: null } }]);
    expect(validate(entity, "insert", { lines: [false, "", 0] })).toEqual({
      ok: true,
      row: { lines: [false, "", 0], metadata: null },
    });
    expect(validate(entity, "update", {})).toEqual({ ok: true, row: {} });
    expect(validate(entity, "insert", { lines: null }).ok).toBe(false);
  });

  it("refuses values JSON serialization would silently alter and never invokes getters", () => {
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    let reads = 0;
    const accessor = {
      get quantity() {
        reads++;
        return 1;
      },
    };
    for (const lines of [
      null,
      new Date(0),
      { quantity: undefined },
      [undefined],
      // oxlint-disable-next-line eslint/no-sparse-arrays -- a hole is the rejected input
      [, 1],
      Number.NaN,
      -0,
      { quantity: 1n },
      { callback() {} },
      cyclic,
      accessor,
      { value: "\u0000" },
      { value: "\ud800" },
      { "\udfff": 1 },
    ]) {
      const result = validate(documentEntity, "update", { lines });
      expect(result.ok).toBe(false);
      if (!result.ok)
        expect(result.diagnostics[0]).toMatchObject({
          code: "KST_FIELD_TYPE_MISMATCH",
          field: "lines",
        });
    }
    expect(reads).toBe(0);
    expect(validate(documentEntity, "update", { lines: ["\ud83d\ude00", "漢字"] })).toEqual({
      ok: true,
      row: { lines: ["\ud83d\ude00", "漢字"] },
    });
  });

  it("applies defaults at insert, never leaves them to PG (M4)", () => {
    const r = validate(wideEntity, "insert", {
      title: "t",
      count: 1,
      active: true,
      status: "open",
      owner: UUID,
      dueDate: new Date(0),
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.row.priority).toBe("low");
  });

  it("refuses a NUL in text or JSON and a date outside years 100 to 9999, on every engine", () => {
    const doc: EntityStatement = {
      stmt: "entity",
      name: "Doc",
      fields: {
        title: { type: { kind: "string" }, optional: true },
        body: { type: { kind: "json" }, optional: true },
        at: { type: { kind: "date" }, optional: true },
      },
    };
    const code = (values: Record<string, unknown>) => {
      const result = validate(doc, "update", values);
      return result.ok ? "ok" : result.diagnostics[0]!.code;
    };
    expect(code({ title: "a\0b" })).toBe("KST_FIELD_TYPE_MISMATCH");
    expect(code({ body: ["a\0b"] })).toBe("KST_FIELD_TYPE_MISMATCH");
    expect(code({ body: { nested: { "a\0b": 1 } } })).toBe("KST_FIELD_TYPE_MISMATCH");
    expect(code({ title: "a\\0b", body: { key: "a\\u0000b" } })).toBe("ok");
    expect(code({ at: new Date(Date.UTC(100, 0, 1)) })).toBe("ok");
    expect(code({ at: new Date(Date.UTC(9999, 11, 31, 23, 59, 59, 999)) })).toBe("ok");
    expect(code({ at: new Date(Date.UTC(100, 0, 1) - 1) })).toBe("KST_FIELD_TYPE_MISMATCH");
    expect(code({ at: new Date(Date.UTC(9999, 11, 31, 23, 59, 59, 999) + 1) })).toBe(
      "KST_FIELD_TYPE_MISMATCH",
    );
  });

  it("rejects an authored numeric date", () => {
    const r = validate(wideEntity, "update", { dueDate: 1751600000123.456 });
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.diagnostics[0]).toMatchObject({ code: "KST_FIELD_TYPE_MISMATCH", field: "dueDate" });
  });

  it("snapshots a valid native Date without an epoch-number round trip", () => {
    const source = new Date(1751600000123);
    const r = validate(wideEntity, "update", { dueDate: source });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.row.dueDate).toEqual(source);
      expect(r.row.dueDate).not.toBe(source);
    }
  });

  it("rejects an invalid native Date", () => {
    const r = validate(wideEntity, "update", { dueDate: new Date(Number.NaN) });
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.diagnostics[0]).toMatchObject({ code: "KST_FIELD_TYPE_MISMATCH", field: "dueDate" });
  });

  it("materializes a canonical date default as a valid native Date", () => {
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Event",
      fields: {
        createdAt: { type: { kind: "date" }, default: 1751600000123 },
      },
    };
    const r = validate(entity, "insert", {});
    expect(r).toEqual({ ok: true, row: { createdAt: new Date(1751600000123) } });
  });

  it("rejects a canonical date default outside the native Date range", () => {
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Event",
      fields: {
        createdAt: { type: { kind: "date" }, default: 1e20 },
      },
    };
    const r = validate(entity, "insert", {});
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.diagnostics[0]).toMatchObject({
        code: "KST_FIELD_TYPE_MISMATCH",
        field: "createdAt",
      });
  });

  it("rejects enum non-member with KST_ENUM_VALUE_INVALID fault:user", () => {
    const r = validate(wideEntity, "update", { status: "archived" });
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.diagnostics).toEqual([
        {
          code: "KST_ENUM_VALUE_INVALID",
          fault: "user",
          message: expect.any(String),
          field: "status",
        },
      ]);
  });

  it("required-ness enforced per sv against the decl (optional absent ok; required absent → KST_REQUIRED_FIELD_MISSING)", () => {
    // optional `note` and defaulted `priority` may be absent; the six required fields may not.
    const r = validate(wideEntity, "insert", { title: "t" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      const missing = r.diagnostics
        .filter((d) => d.code === "KST_REQUIRED_FIELD_MISSING")
        .map((d) => d.field)
        .sort();
      expect(missing).toEqual(["active", "count", "dueDate", "owner", "status"]);
    }
  });

  it("op=update validates only present fields; op=insert validates all", () => {
    // A single present, valid field on update is fine even though most fields are absent.
    const update = validate(wideEntity, "update", { title: "t" });
    expect(update.ok).toBe(true);
    // op=insert with the same lone field fails required checks.
    const insert = validate(wideEntity, "insert", { title: "t" });
    expect(insert.ok).toBe(false);
  });

  it("clears optional scalars and references while an omitted patch stays absent", () => {
    const optional: EntityStatement = {
      stmt: "entity",
      name: "nullable",
      fields: Object.fromEntries(
        Object.entries(wideEntity.fields).map(([key, spec]) => [key, { ...spec, optional: true }]),
      ),
    };
    const cleared = Object.fromEntries(Object.keys(optional.fields).map((key) => [key, null]));
    expect(validate(optional, "insert", cleared)).toEqual({ ok: true, row: cleared });
    expect(validate(optional, "update", cleared)).toEqual({ ok: true, row: cleared });
    expect(validate(optional, "update", {})).toEqual({ ok: true, row: {} });
    expect(validate(blobEntity, "update", { resume: null })).toEqual({
      ok: true,
      row: { resume: null },
    });
  });

  it.each(["insert", "update"] as const)(
    "refuses required null on %s, even with a default",
    (op) => {
      const result = validate(wideEntity, op, { title: null, priority: null });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.diagnostics).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ code: "KST_FIELD_TYPE_MISMATCH", field: "title" }),
            expect.objectContaining({ code: "KST_ENUM_VALUE_INVALID", field: "priority" }),
          ]),
        );
      }
    },
  );

  it("op=delete performs no field checks", () => {
    const r = validate(wideEntity, "delete", {});
    expect(r.ok).toBe(true);
  });

  it("reserved names rejected: values containing id or a _-prefixed key → KST_RESERVED_FIELD_WRITTEN", () => {
    const r = validate(wideEntity, "update", { id: UUID, _meta: 2 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.diagnostics.every((d) => d.code === "KST_RESERVED_FIELD_WRITTEN")).toBe(true);
      expect(r.diagnostics.map((d) => d.field).sort()).toEqual(["_meta", "id"]);
    }
  });

  it("unknown field → KST_UNKNOWN_FIELD", () => {
    const r = validate(wideEntity, "update", { nope: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.diagnostics[0]).toMatchObject({ code: "KST_UNKNOWN_FIELD", field: "nope" });
  });

  it("type mismatch → KST_FIELD_TYPE_MISMATCH (string decl, number value)", () => {
    const r = validate(wideEntity, "update", { title: 42 });
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.diagnostics[0]).toMatchObject({ code: "KST_FIELD_TYPE_MISMATCH", field: "title" });
  });

  it("number kind rejects non-finite with KST_FIELD_TYPE_MISMATCH", () => {
    const r = validate(wideEntity, "update", { count: Number.POSITIVE_INFINITY });
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.diagnostics[0]).toMatchObject({ code: "KST_FIELD_TYPE_MISMATCH", field: "count" });
  });

  it("boolean kind rejects non-boolean with KST_FIELD_TYPE_MISMATCH", () => {
    const r = validate(wideEntity, "update", { active: "yes" });
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.diagnostics[0]).toMatchObject({ code: "KST_FIELD_TYPE_MISMATCH", field: "active" });
  });

  it("ref kind rejects non-UUID shape with KST_FIELD_TYPE_MISMATCH, accepts a UUID", () => {
    const bad = validate(wideEntity, "update", { owner: "not-a-uuid" });
    expect(bad.ok).toBe(false);
    if (!bad.ok)
      expect(bad.diagnostics[0]).toMatchObject({ code: "KST_FIELD_TYPE_MISMATCH", field: "owner" });
    const good = validate(wideEntity, "update", { owner: UUID });
    expect(good.ok).toBe(true);
  });

  it("blob accepts a sha256 ref with or without a display name and preserves the value", () => {
    const refOnly = { ref: BLOB_REF };
    const named = { ref: BLOB_REF, name: "avatar.png" };
    const first = validate(blobEntity, "update", { avatar: refOnly });
    expect(first).toEqual({ ok: true, row: { avatar: refOnly } });
    const second = validate(blobEntity, "update", { avatar: named });
    expect(second).toEqual({ ok: true, row: { avatar: named } });
  });

  it.each([
    ["missing ref", {}],
    ["name without ref", { name: "x" }],
    ["wrong prefix", { ref: `md5-${"a".repeat(64)}` }],
    ["wrong length", { ref: `sha256-${"a".repeat(63)}` }],
    ["overlong hex", { ref: `sha256-${"a".repeat(65)}` }],
    ["uppercase hex", { ref: `sha256-${"A".repeat(64)}` }],
    ["non-hex", { ref: `sha256-${"g".repeat(64)}` }],
    ["non-enumerable ref", NON_ENUMERABLE_BLOB_REF],
    ["non-object", BLOB_REF],
    ["null", null],
    ["array", [{ ref: BLOB_REF }]],
    ["non-string name", { ref: BLOB_REF, name: 42 }],
    ["unknown property", { ref: BLOB_REF, public: true }],
  ])(
    "blob rejects %s with the standard KST_FIELD_TYPE_MISMATCH validate error",
    (_label, value) => {
      if (_label === "non-enumerable ref") {
        expect(Object.keys(value as object)).toEqual([]);
        expect((value as { ref: string }).ref).toBe(BLOB_REF);
      }
      const result = validate(blobEntity, "update", { avatar: value });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.diagnostics).toEqual([
          {
            code: "KST_FIELD_TYPE_MISMATCH",
            fault: "user",
            message: expect.any(String),
            field: "avatar",
          },
        ]);
      }
    },
  );

  it("collects ALL diagnostics, not just the first", () => {
    const r = validate(wideEntity, "update", { nope: 1, title: 42, status: "archived" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.diagnostics.map((d) => d.code).sort()).toEqual([
        "KST_ENUM_VALUE_INVALID",
        "KST_FIELD_TYPE_MISMATCH",
        "KST_UNKNOWN_FIELD",
      ]);
    }
  });

  it("passes a fully-populated Task insert (fixtures parity)", () => {
    const r = validate(taskEntity, "insert", {
      project: UUID,
      title: "t",
      status: "open",
      priority: "high",
      dueDate: new Date(0),
    });
    expect(r.ok).toBe(true);
  });
});

describe("writeValueRepair", () => {
  it("carries the shape message as detail, cut to 240 characters without a lone surrogate half", () => {
    expect(
      writeValueRepair("plants", {
        code: "KST_FIELD_TYPE_MISMATCH",
        fault: "user",
        message: 'field "lastWatered" expects a valid Date',
        field: "lastWatered",
      }),
    ).toEqual({
      id: "correct-write-value",
      params: {
        entity: "plants",
        field: "lastWatered",
        detail: 'field "lastWatered" expects a valid Date',
      },
    });
    // An enum with many members: the cut at 239 code units lands inside an emoji's surrogate pair.
    const message = `field "mood" is not a member of {${"a".repeat(205)}\u{1F600}b}`;
    expect(message.charCodeAt(238)).toBe(0xd83d);
    const detail = writeValueRepair("plants", {
      code: "KST_ENUM_VALUE_INVALID",
      fault: "user",
      message,
      field: "mood",
    })!.params.detail;
    expect(detail).toBe(`${message.slice(0, 238)}…`);
    expect(detail).not.toMatch(/\p{Cs}/u);
  });
});
