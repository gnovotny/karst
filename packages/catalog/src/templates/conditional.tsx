import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { hole } from "karst/templates";

/** Shows its content while a bound accessor is truthy (falsy with negate); an optional fallback shows otherwise. */
export function Conditional() {
  const negate =
    hole<boolean>("negate", {
      required: false,
      doc: "True shows the content while the accessor is falsy. Defaults to false.",
    }) ?? false;
  // No typed or `when`-scoped locals: children see no bindings of this template, and `when` sees
  // every ancestor binding except `negate` and `shown`.
  const shown = () =>
    Boolean(
      hole<() => unknown>("when", {
        kind: "scope-binding",
        doc: "The accessor tested for truthiness, such as StateBoolean's value, Selection's selectedId or RecordDetail's record.",
      })(),
    ) !== negate;
  return (
    <Show
      when={shown()}
      fallback={
        <>
          {hole<JSX.Element>("fallback", {
            required: false,
            doc: "Shown while the content is hidden. Omit to show nothing.",
          })}
        </>
      }
    >
      {hole<JSX.Element>("content", {
        doc: "Shown while the accessor is truthy, or falsy with negate.",
      })}
    </Show>
  );
}
