import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { hole } from "karst/templates";

/**
 * Shows its content while a bound accessor compares true against a literal, such as a StateNumber's
 * value greater than 2 or a StateText's value equal to "draft"; an optional fallback shows
 * otherwise. A null or undefined value never matches.
 */
export function ValueCondition() {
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
  return (
    <Show
      when={compareValue(
        hole<() => string | number | boolean | Date | null | undefined>("subject", {
          kind: "scope-binding",
          doc: "The compared accessor, such as a StateNumber's or StateText's value; it returns text, a number, a boolean, a date or one of fixed values.",
        })(),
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
          of: "subject",
          from: "comparison-operators",
          doc: "How the value compares: equals or not-equals for text, booleans and fixed values; also greater-than or less-than for numbers; before, after, before-now or after-now for dates.",
        }),
        hole<string | number | boolean | Date>("value", {
          of: "subject",
          required: false,
          doc: "The literal the value is compared with, of the accessor's type; a date is ISO text. Omit it for before-now and after-now.",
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
    >
      {hole<JSX.Element>("content", { doc: "Shown while the comparison is true." })}
    </Show>
  );
}
