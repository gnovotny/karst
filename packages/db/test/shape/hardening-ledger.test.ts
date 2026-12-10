/**
 * Skipped proving tests for `@karst/db/shape` FILE rows. Each
 * `it.skip` states the property not held today.
 */
import { describe, expect, it } from "vitest";
import type { EntityStatement } from "@karst/nf-core";

import { assertDeclaredShapeTransition, deriveShapeTransition } from "../../src/shape/transition";

describe("HRD-220 · the registry coverage test is a regex, not a type", () => {
  /**
   * `diagnostics-registry.test.ts` pins that every `repair.id` this package can
   * throw exists in the generated registry — the property the layer-2 fix
   * was written to establish. It finds those ids by scanning source text, so a
   * repair id bound outside an object literal (a const, a template, a value
   * computed in a branch) is invisible to it.
   *
   * Not fix-now: every id thrown today IS covered, and the scan is strictly
   * better than the nothing it replaced. The row is about the net's weave.
   */
  it.skip("sees a repair id that is bound to a variable before it is thrown", () => {
    // Setup: in a scratch copy, hoist one `repair: { id: "…" }` to
    // `const id = "unregistered-repair"` and throw `{ repair: { id } }`.
    // Assert the coverage test still fails. Today it passes: the regex sees no
    // literal, so the id is never checked against the registry.
  });
});

describe("HRD-221 · V0.1 value-mapping repair stays inside the authoring channel", () => {
  /**
   * Entity destroy does not exist in the agent's seven ops, and whole-app destroy
   * is operator-only. The in-channel repair is therefore a new parallel field:
   * add it under a new name, copy each record's value into it with data_update,
   * rewrite authored uses, then optionally remove the old declaration in a later
   * version. The transition maps no value; the old column stays as a retained field.
   */
  it("follows the repair through an add and a later remove that retains the old column", () => {
    const prior: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { count: { type: { kind: "number" } } },
    };
    const rejected: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { count: { type: { kind: "string" } } },
    };

    expect(() => assertDeclaredShapeTransition([prior], [rejected])).toThrowError(
      expect.objectContaining({
        code: "KST_FIELD_TYPE_CHANGE_UNSUPPORTED",
        // templates-first.plant-stock.1 (luna, run 20261127T202104610Z-6cf4c5, frame 1155): the
        // text said to abandon existing values, and the model concluded they could not be kept.
        message:
          "KST_FIELD_TYPE_CHANGE_UNSUPPORTED: this change gives Task field count type text; it is declared number, and stored values keep their type, so text values go in a new field. In order: 1. Edit this change so count is declared with type number again, and add the text field as a new optional field, such as countText. 2. Once that save is live, copy each record's count into countText with data_update, converted to type text. 3. Move reads, writes and bindings to countText. Check: step 1's save returns \"saved\", and data_find shows a countText value on every record.",
        repair: expect.objectContaining({
          id: "replace-value-mapping-with-parallel-field",
          params: expect.objectContaining({
            valuePolicy: "abandon-existing-values-without-mapping",
          }),
        }),
      }),
    );
    // Several fields get the same steps without names.
    expect(() =>
      assertDeclaredShapeTransition(
        [{ ...prior, fields: { ...prior.fields, done: { type: { kind: "boolean" } } } }],
        [{ ...rejected, fields: { ...rejected.fields, done: { type: { kind: "date" } } } }],
      ),
    ).toThrowError(
      "KST_FIELD_TYPE_CHANGE_UNSUPPORTED: this change gives Task fields count and done another type, and stored values keep their type, so the new declarations go in new fields. In order: 1. Edit this change so count and done are declared as before (count: number, done: boolean), and add the new declarations as new optional fields under new names. 2. Once that save is live, copy each record's value into the new fields with data_update, converted to the new type. 3. Move reads, writes and bindings to the new fields. Check: step 1's save returns \"saved\", and data_find shows the new fields' values on every record.",
    );

    const parallel: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: {
        count: { type: { kind: "number" } },
        countText: { type: { kind: "string" }, optional: true },
      },
    };
    const add = deriveShapeTransition({
      prior: [prior],
      retained: [],
      retainedEntities: [],
      target: [parallel],
    });
    expect(add).toMatchObject({ changed: true, rowChecks: [], retainedAfter: [] });

    const final: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { countText: { type: { kind: "string" }, optional: true } },
    };
    const remove = deriveShapeTransition({
      prior: [parallel],
      retained: [],
      retainedEntities: [],
      target: [final],
    });
    expect(remove.retainedAfter).toEqual([
      { entity: "Task", field: "count", declaration: { type: { kind: "number" } } },
    ]);
    expect(Object.keys(remove.physicalAfter[0]!.fields).sort()).toEqual(["count", "countText"]);
  });
});

describe("HRD-247 · a carrier miss reuses a code whose registry meaning omits it", () => {
  /**
   * A missing transition carrier refuses under KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN, whose registered
   * meaning does not mention shape transitions at all. The author reads a
   * diagnostic about a different subject.
   */
  it.skip("refuses a carrier miss under a code whose registry meaning names it", () => {
    // Setup: resolve a rename-shaped change with no sidecar; assert the code's
    // registry row describes shape-transition carriage.
  });
});
