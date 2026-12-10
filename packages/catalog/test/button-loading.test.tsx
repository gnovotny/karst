// @vitest-environment jsdom
import { createSignal, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { Button } from "../src/solid/ui/button";
import { installCatalogDomShims, mount } from "./solid-harness";

let restoreDom: (() => void) | undefined;
const cleanups: (() => void)[] = [];
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A form with a field and a submit Button whose `loading` the test sets. */
function mountForm() {
  const [loading, setLoading] = createSignal(true);
  const clicked = vi.fn();
  const keyed = vi.fn();
  const submitted = vi.fn((event: SubmitEvent) => event.preventDefault());
  const view = mount(() => (
    <form onSubmit={submitted}>
      <input aria-label="Title" />
      <Button type="submit" loading={loading()} onClick={clicked} onKeyDown={keyed}>
        Save
      </Button>
    </form>
  ));
  cleanups.push(view.dispose);
  const button = view.host.querySelector("button")!;
  const input = view.host.querySelector("input")!;
  return { setLoading, clicked, keyed, submitted, button, input };
}

const press = (target: HTMLElement, key: string): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

describe("a loading Button", () => {
  test("ignores click, Enter and Space, keeps focus, and is announced busy", () => {
    const form = mountForm();
    form.button.focus();
    form.button.click();
    const enter = press(form.button, "Enter");
    const space = press(form.button, " ");
    expect(form.clicked).not.toHaveBeenCalled();
    expect(form.keyed).not.toHaveBeenCalled();
    expect(enter.defaultPrevented).toBe(true);
    expect(space.defaultPrevented).toBe(true);
    expect(form.submitted).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(form.button);
    expect(form.button.disabled).toBe(false);
    expect(form.button.getAttribute("aria-busy")).toBe("true");
    expect(form.button.getAttribute("aria-disabled")).toBe("true");
    // Another key still reaches the caller.
    press(form.button, "Tab");
    expect(form.keyed).toHaveBeenCalledTimes(1);
  });

  test("does not submit its form through Enter in a field", () => {
    const form = mountForm();
    form.input.focus();
    press(form.input, "Enter");
    // Implicit submission is a click on the form's default button (HTML, "implicit submission");
    // jsdom does not run it from a key, so the test sends that click.
    form.button.click();
    expect(form.submitted).not.toHaveBeenCalled();
    expect(form.clicked).not.toHaveBeenCalled();
  });

  test("clicks and submits again once it settles", () => {
    const form = mountForm();
    form.setLoading(false);
    flush();
    form.button.click();
    expect(form.clicked).toHaveBeenCalledTimes(1);
    expect(form.submitted).toHaveBeenCalledTimes(1);
    expect(form.button.hasAttribute("aria-busy")).toBe(false);
  });

  test("keeps its children beside the spinner, so a text name inside them survives", () => {
    const view = mount(() => (
      <Button size="icon" loading>
        <svg aria-hidden="true" data-icon="" />
        <span class="sr-only">Add a row</span>
      </Button>
    ));
    cleanups.push(view.dispose);
    const button = view.host.querySelector("button")!;
    expect(button.textContent).toBe("Add a row");
    expect(button.querySelector("[data-icon]")).not.toBeNull();
    expect(button.querySelector('svg[role="status"]')).not.toBeNull();
  });
});
