import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import type { CollectionName } from "karst/db";
import { hole } from "karst/templates";

/**
 * Shows its content while one field of a record compares true against a literal, such as a status
 * equal to "done" or a due date before now; an optional fallback shows otherwise. A missing record
 * or a null field never matches. Use it as a RecordDetail section.
 */
export function FieldCondition() {
  // The same comparison is copied into each comparison template: templates are inlined source.
  // `now` is read whenever the comparison reruns; it does not tick.
  const compareValue = (actual: unknown, operator: string, expected: unknown): boolean => {
    if (actual === null || actual === undefined) return false;
    switch (operator) {
      case "equals":
        return actual === expected;
      case "not-equals":
        return actual !== expected;
      case "greater-than":
        return typeof actual === "number" && typeof expected === "number" && actual > expected;
      case "less-than":
        return typeof actual === "number" && typeof expected === "number" && actual < expected;
      case "before":
        return (
          actual instanceof Date &&
          expected instanceof Date &&
          actual.getTime() < expected.getTime()
        );
      case "after":
        return (
          actual instanceof Date &&
          expected instanceof Date &&
          actual.getTime() > expected.getTime()
        );
      case "before-now":
        return actual instanceof Date && actual.getTime() < Date.now();
      case "after-now":
        return actual instanceof Date && actual.getTime() > Date.now();
      default:
        return false;
    }
  };
  // A hole call cannot head an optional chain: the chain would absorb it.
  const readField = (
    record: Readonly<Record<string, unknown>> | null | undefined,
    field: string,
  ): unknown => record?.[field];
  return (
    <Show
      when={compareValue(
        readField(
          hole<() => Readonly<Record<string, unknown>> | null | undefined>("record", {
            kind: "scope-binding",
            doc: "RecordDetail's loaded record accessor.",
          })(),
          hole<string>("field", {
            kind: "field-path",
            of: "collection",
            filter: "comparable",
            doc: "The compared field: a text, number, boolean, enum or date field.",
          }),
        ),
        hole<
          | "equals"
          | "not-equals"
          | "greater-than"
          | "less-than"
          | "before"
          | "after"
          | "before-now"
          | "after-now"
        >("operator", {
          of: "field",
          from: "comparison-operators",
          doc: "How the field compares: equals or not-equals for text, enum and boolean; also greater-than or less-than for numbers; before, after, before-now or after-now for dates.",
        }),
        hole<string | number | boolean | Date>("value", {
          of: "field",
          required: false,
          doc: "The literal the field is compared with, of the field's type; a date is ISO text. Omit it for before-now and after-now.",
        }),
      )}
      fallback={
        <>
          {hole<JSX.Element>("fallback", {
            required: false,
            doc: "Shown while the comparison is false. Omit to show nothing.",
          })}
        </>
      }
      data-collection={hole<CollectionName>("collection", {
        doc: "The record's collection, provided by RecordDetail.",
      })}
    >
      {hole<JSX.Element>("content", { doc: "Shown while the comparison is true." })}
    </Show>
  );
}
