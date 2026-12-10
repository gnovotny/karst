import type { JSX } from "@solidjs/web";
import { createSignal } from "solid-js";
import { hole } from "karst/templates";

/** Holds one on/off value for its children. */
export function StateBoolean() {
  const [current, setCurrent] = createSignal(
    hole<boolean>("initial", { required: false, doc: "The starting value. Defaults to false." }) ??
      false,
  );
  const value: () => boolean = current;
  const setValue: (next: boolean) => void = (next) => setCurrent(next);
  const show: () => void = () => setCurrent(true);
  const hide: () => void = () => setCurrent(false);
  const toggle: () => void = () => setCurrent((previous) => !previous);
  return (
    <>
      {hole<JSX.Element[]>("content", {
        doc: "Children sharing the value, in order. They bind value, setValue, show, hide or toggle.",
      })}
    </>
  );
}
