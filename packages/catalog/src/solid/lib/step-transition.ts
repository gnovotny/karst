// The step change InputForm, RecordForm and SignInForm share: a step's heading and body enter from
// the side they come from, the body a moment later (`animate-step-*`, `theme.css`), and focus moves
// to the step's first field. A step's heading and body must be elements that appear with the step
// (new, or no longer `hidden`), so their animation starts then. RTL moves forward to the left. Under
// reduced motion the theme's global rule cuts the entry to 0.01 ms, with no fade, as for Popover
// and Select.
import { createEffect, createSignal } from "solid-js";

const MOTION = {
  heading: {
    forward: "animate-step-heading-forward rtl:animate-step-heading-back",
    back: "animate-step-heading-back rtl:animate-step-heading-forward",
  },
  body: {
    forward: "animate-step-body-forward rtl:animate-step-body-back",
    back: "animate-step-body-back rtl:animate-step-body-forward",
  },
} as const;

/** The first control a visitor can reach in `root`, outside hidden steps. */
const firstField = (root: HTMLElement): HTMLElement | undefined =>
  [...root.querySelectorAll<HTMLElement>("input, textarea, select, button, [tabindex]")].find(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(':disabled, [type="hidden"]') &&
      element.closest('[hidden], [aria-hidden="true"]') === null,
  );

/**
 * A numbered step with the direction of its last change. `root` holds the step's fields; after a
 * change, focus moves to its first one.
 */
export function createStepTransition(root: () => HTMLElement | undefined) {
  const [at, setAt] = createSignal<{ step: number; direction?: "forward" | "back" }>({ step: 0 });
  createEffect(at, (current) => {
    const element = root();
    if (current.direction !== undefined && element !== undefined) firstField(element)?.focus();
  });
  const motion = (part: keyof typeof MOTION): string | undefined => {
    const direction = at().direction;
    return direction && MOTION[part][direction];
  };
  return {
    step: (): number => at().step,
    /** Moves to `step`, forward or back from the current one. */
    go(step: number): void {
      const from = at().step;
      if (step !== from) setAt({ step, direction: step > from ? "forward" : "back" });
    },
    /** Back to the first step with no motion, as on a new form. */
    reset: (): void => void setAt({ step: 0 }),
    heading: (): string | undefined => motion("heading"),
    body: (): string | undefined => motion("body"),
  };
}
