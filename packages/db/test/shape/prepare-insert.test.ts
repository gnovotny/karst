import { describe, expect, it } from "vitest";
import type { EntityStatement } from "@karst/nf-core";
import { mintRowId, prepareInsertRow } from "@karst/db/shape";

const entity: EntityStatement = {
  stmt: "entity",
  name: "Task",
  fields: {
    title: { type: { kind: "string" } },
    done: { type: { kind: "boolean" }, default: false },
    dueAt: { type: { kind: "date" }, default: 1751600000123 },
  },
};
const context = Object.freeze({ entity });
const explicitId = "00000000-0000-8000-8000-000000000000";

describe("native insert preparation", () => {
  it("supplies deterministic identity, defaults, and native dates", () => {
    expect(
      prepareInsertRow({
        context,
        mutationId: "invocation-1",
        raw: { title: "write" },
        allocationOrdinal: 2,
      }),
    ).toEqual({
      ok: true,
      row: {
        title: "write",
        done: false,
        dueAt: new Date(1751600000123),
        id: mintRowId("invocation-1", 2),
      },
      allocationOrdinal: 2,
    });
  });

  it("preserves explicit supported values and consumes no allocation ordinal", () => {
    const dueAt = new Date(1751600000456);
    const result = prepareInsertRow({
      context,
      mutationId: "invocation-1",
      raw: { id: explicitId, title: "explicit", done: true, dueAt },
    });
    expect(result).toEqual({
      ok: true,
      row: { id: explicitId, title: "explicit", done: true, dueAt },
    });
    if (result.ok) expect(result.row.dueAt).not.toBe(dueAt);
  });

  it("refuses missing required data and invalid dates", () => {
    const missing = prepareInsertRow({
      context,
      mutationId: "invocation-1",
      raw: {},
      allocationOrdinal: 0,
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok)
      expect(missing.diagnostics).toContainEqual(
        expect.objectContaining({ code: "KST_REQUIRED_FIELD_MISSING", field: "title" }),
      );

    const invalidDate = prepareInsertRow({
      context,
      mutationId: "invocation-1",
      raw: { title: "x", dueAt: new Date(Number.NaN) },
      allocationOrdinal: 0,
    });
    expect(invalidDate.ok).toBe(false);
    if (!invalidDate.ok)
      expect(invalidDate.diagnostics).toContainEqual(
        expect.objectContaining({ code: "KST_FIELD_TYPE_MISMATCH", field: "dueAt" }),
      );
  });

  it("requires an ordinal only for an omitted id", () => {
    expect(
      prepareInsertRow({
        context,
        mutationId: "invocation-1",
        raw: { title: "x" },
      }),
    ).toMatchObject({ ok: false, diagnostics: [{ code: "KST_DATABASE_EXECUTION_FAILED" }] });
    expect(
      prepareInsertRow({
        context,
        mutationId: "invocation-1",
        raw: { id: explicitId, title: "x" },
        allocationOrdinal: 0,
      }),
    ).toMatchObject({ ok: false, diagnostics: [{ code: "KST_DATABASE_EXECUTION_FAILED" }] });
  });

  it("applies optional defaults only to omission, preserving an explicit null", () => {
    const optionalContext = {
      ...context,
      entity: {
        ...entity,
        fields: {
          note: { type: { kind: "string" as const }, optional: true as const, default: "draft" },
        },
      },
    };
    const prepare = (raw: Record<string, unknown>) =>
      prepareInsertRow({
        context: optionalContext,
        mutationId: "invocation-1",
        raw,
        allocationOrdinal: 0,
      });
    expect(prepare({})).toMatchObject({ ok: true, row: { note: "draft" } });
    expect(prepare({ note: null })).toMatchObject({ ok: true, row: { note: null } });
  });
});
