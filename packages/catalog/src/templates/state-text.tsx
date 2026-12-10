import type { JSX } from "@solidjs/web";
import { createSignal } from "solid-js";
import { hole } from "karst/templates";

/** Holds one text value for its children. */
export function StateText() {
  const [current, setCurrent] = createSignal(
    hole<string>("initial", { required: false, doc: "The starting text. Defaults to empty." }) ??
      "",
  );
  const value: () => string = current;
  const setValue: (next: string) => void = (next) => setCurrent(next);
  return (
    <>
      {hole<JSX.Element[]>("content", {
        doc: "Children sharing the text, in order. They bind value or setValue.",
      })}
    </>
  );
}
