import { describe, expect, it } from "vitest";
import { attributeIntrinsicTypeRepairs } from "../src/intrinsic-type-repair";
import type { VerdictDiagnostic } from "../src/verdict";

/** A KST_TYPE_ERROR at the first occurrence of `at` in `source`, with the checker's `message`. */
function rowAt(source: string, at: string, message: string, tsCode = 2353): VerdictDiagnostic {
  const offset = source.indexOf(at);
  const before = source.slice(0, offset).split("\n");
  return {
    code: "KST_TYPE_ERROR",
    fault: "user",
    file: "src/routes/index.tsx",
    line: before.length,
    col: before.at(-1)!.length + 1,
    tsCode,
    message,
    repair: { id: "resolve-type-error", params: { tsCode } },
  };
}

describe("a relationship filtered with an operator", () => {
  // The sweep's class-booking build: `where: { class: { equals: id } }` read
  // "'equals' does not exist in type 'Where<"classes">'" and named no fix.
  const source =
    'import { find } from "karst/db";\n' +
    "export async function bookingsOf(id: string) {\n" +
    '  return find({ collection: "bookings", where: { class: { equals: id } } });\n' +
    "}\n";
  const message =
    "Object literal may only specify known properties, and 'equals' does not exist in type 'Where<\"classes\">'.";

  it("names the stored key to filter the link's id on, with the rewritten condition", () => {
    const [row] = attributeIntrinsicTypeRepairs([rowAt(source, "equals", message)], {
      "src/routes/index.tsx": source,
    });
    expect(row!.message).toBe(
      'In where, "class" takes a filter over the linked classes record\'s fields. ' +
        'If "class" is a relationship, filter its id under the stored key: write classId: { equals: id } in place of class: { equals: id }.\n' +
        message,
    );
  });

  it("reads a multiple enum's operators as operators too", () => {
    const set = source.replace("equals", "includes");
    const [row] = attributeIntrinsicTypeRepairs(
      [rowAt(set, "includes", message.replace("equals", "includes"))],
      { "src/routes/index.tsx": set },
    );
    expect(row!.message).toContain(
      "write classId: { includes: id } in place of class: { includes: id }",
    );
  });

  it("leaves a row on another type, or an unknown field of the linked record, as it is", () => {
    const files = { "src/routes/index.tsx": source };
    const other = rowAt(
      source,
      "equals",
      "Object literal may only specify known properties, and 'equals' does not exist in type 'Select<\"classes\">'.",
    );
    const field = rowAt(
      source,
      "equals",
      "Object literal may only specify known properties, and 'title' does not exist in type 'Where<\"classes\">'.",
    );
    expect(attributeIntrinsicTypeRepairs([other, field], files)).toEqual([other, field]);
  });
});
