/**
 * Collection-schema projection shapes: `EntityStatement`, `FieldSpec`, `FieldType`.
 */
import { describe, expect, test } from "vitest";

import type { EntityStatement, FieldSpec, FieldType } from "@karst/nf-core";

describe("entity ladder types", () => {
  test("FieldType covers the complete field-kind roster", () => {
    const kinds: FieldType[] = [
      { kind: "string" },
      { kind: "number" },
      { kind: "boolean" },
      { kind: "date" },
      { kind: "json" },
      { kind: "blob" },
      { kind: "enum", values: ["lead", "won"] },
      { kind: "reference", entity: "Company" },
    ];
    expect(kinds.map((k) => k.kind)).toEqual([
      "string",
      "number",
      "boolean",
      "date",
      "json",
      "blob",
      "enum",
      "reference",
    ]);
  });

  test("FieldSpec carries literal JSON defaults, optionality and uniqueness", () => {
    const withDefault: FieldSpec = {
      type: { kind: "enum", values: ["lead", "won"] },
      default: "lead",
    };
    const withOptional: FieldSpec = { type: { kind: "string" }, optional: true };
    const numDefault: FieldSpec = { type: { kind: "number" }, default: 5 };
    const boolDefault: FieldSpec = { type: { kind: "boolean" }, default: true };
    const withUnique: FieldSpec = { type: { kind: "string" }, unique: true };
    const jsonDefault: FieldSpec = {
      type: { kind: "json" },
      default: [{ value: null, enabled: false }],
    };
    expect(withDefault.default).toBe("lead");
    expect(withOptional.optional).toBe(true);
    expect(numDefault.default).toBe(5);
    expect(boolDefault.default).toBe(true);
    expect(withUnique.unique).toBe(true);
    expect(jsonDefault.default).toEqual([{ value: null, enabled: false }]);
  });

  test("unique?:true rides the wire VERBATIM — encode/decode (JSON) round-trips", () => {
    const e: EntityStatement = {
      stmt: "entity",
      name: "User",
      fields: {
        email: { type: { kind: "string" }, unique: true },
        name: { type: { kind: "string" } },
      },
    };
    // parse(print(g)) ≅ g for the wire projection — pure structured data, so a
    // JSON round-trip is the wire round-trip, and `unique` must survive it.
    const roundTripped = JSON.parse(JSON.stringify(e)) as EntityStatement;
    expect(roundTripped).toEqual(e);
    expect(roundTripped.fields.email!.unique).toBe(true);
  });
});
