// A clamp that grows in place: content past a fixed height is cut off under a fade with a "Show
// more" button, instead of scrolling inside the activity panel, which is the only scroller there.
// Class strings stay static literals: the UI stylesheet generator scans this source text.
import type { JSX } from "@solidjs/web";
import { createSignal, onSettled, Show } from "solid-js";
import { Button } from "@karst/catalog";

/**
 * `children` clamped to 16rem (`sm`) or 24rem (`md`). The button shows only when the content is
 * taller than the clamp; it grows the box to its full height and back.
 */
export function ShowMore(props: {
  readonly size: "sm" | "md";
  readonly children: JSX.Element;
}): JSX.Element {
  let box: HTMLDivElement | undefined;
  const [over, setOver] = createSignal(false);
  const [open, setOpen] = createSignal(false);
  // Only a clamped box can tell whether its content overflows; an open one keeps the last answer.
  const measure = (): void => {
    if (box !== undefined && !open()) setOver(box.scrollHeight > box.clientHeight + 1);
  };
  onSettled(() => {
    measure();
    if (typeof ResizeObserver === "undefined" || box === undefined) return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    if (box.firstElementChild !== null) observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  });
  const clamp = () =>
    open()
      ? undefined
      : props.size === "sm"
        ? over()
          ? "max-h-64 overflow-hidden [mask-image:linear-gradient(to_bottom,black_calc(100%-2.5rem),transparent)]"
          : "max-h-64 overflow-hidden"
        : over()
          ? "max-h-96 overflow-hidden [mask-image:linear-gradient(to_bottom,black_calc(100%-2.5rem),transparent)]"
          : "max-h-96 overflow-hidden";
  return (
    <>
      <div
        ref={(node: HTMLDivElement) => {
          box = node;
        }}
        data-show-more-box=""
        class={clamp()}
      >
        <div>{props.children}</div>
      </div>
      <Show when={over()}>
        <Button
          variant="link"
          size="xs"
          data-show-more=""
          aria-expanded={open() ? "true" : "false"}
          class="mt-1 text-muted-foreground hover:text-foreground"
          onClick={() => setOpen((was) => !was)}
        >
          {open() ? "Show less" : "Show more"}
        </Button>
      </Show>
    </>
  );
}
