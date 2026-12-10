import type { JSX } from "@solidjs/web";
import { createSignal } from "solid-js";
import { hole } from "karst/templates";

/** Holds one number for its children. */
export function StateNumber() {
  const [current, setCurrent] = createSignal(
    hole<number>("initial", { required: false, doc: "The starting number. Defaults to 0." }) ?? 0,
  );
  const value: () => number = current;
  const setValue: (next: number) => void = (next) => setCurrent(next);
  return (
    <>
      {hole<JSX.Element[]>("content", {
        doc: "Children sharing the number, in order. They bind value or setValue.",
      })}
    </>
  );
}
