// @vitest-environment jsdom
// The pointer focus guard: after a pointer press, script focus outside typing fields asks for no
// ring until a navigation key; the last release restores the native `focus`.
import { afterEach, describe, expect, test, vi } from "vitest";

import { quietPointerFocus } from "../src/panel/pointer-focus";

describe("quietPointerFocus", () => {
  const native = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "focus")!;
  afterEach(() => {
    Object.defineProperty(HTMLElement.prototype, "focus", native);
    document.body.replaceChildren();
  });

  /** Records the options each `focus` call passes through to the focus below the guard. */
  function recordFocus(): (FocusOptions | undefined)[] {
    const calls: (FocusOptions | undefined)[] = [];
    const spy = vi.fn(function (this: HTMLElement, options?: FocusOptions) {
      calls.push(options);
    });
    Object.defineProperty(HTMLElement.prototype, "focus", {
      configurable: true,
      writable: true,
      value: spy,
    });
    return calls;
  }

  const element = (html: string): HTMLElement => {
    document.body.innerHTML = html;
    return document.body.firstElementChild as HTMLElement;
  };
  const key = (name: string, init: KeyboardEventInit = {}) =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: name, ...init }));
  const point = () => document.dispatchEvent(new Event("pointerdown"));

  test("after a pointer press a button's script focus hides the ring; a navigation key ends it", () => {
    const calls = recordFocus();
    const release = quietPointerFocus(document);
    const button = element("<button>Go</button>");
    button.focus();
    point();
    button.focus();
    button.focus({ focusVisible: true });
    // A lone modifier and a chord keep pointer mode; a plain key ends it.
    key("Shift");
    key("k", { metaKey: true });
    button.focus();
    key("Escape");
    button.focus();
    expect(calls).toEqual([
      undefined,
      { focusVisible: false },
      { focusVisible: true },
      { focusVisible: false },
      undefined,
    ]);
    release();
  });

  test("text and date fields, a textarea and an input of unknown type keep the default; a checkbox does not", () => {
    const calls = recordFocus();
    const release = quietPointerFocus(document);
    point();
    const fields = [
      "<input type='search'>",
      "<input type='date'>",
      "<textarea></textarea>",
      // An empty or unknown type attribute makes a text field.
      "<input type=''>",
      "<input type='foo'>",
    ];
    for (const html of fields) element(html).focus();
    element("<input type='checkbox'>").focus();
    expect(calls).toEqual([...fields.map(() => undefined), { focusVisible: false }]);
    release();
  });

  test("holders share one guard; the last release restores the focus below it", () => {
    const calls = recordFocus();
    const below = HTMLElement.prototype.focus;
    const first = quietPointerFocus(document);
    const second = quietPointerFocus(document);
    const wrapped = HTMLElement.prototype.focus;
    expect(wrapped).not.toBe(below);
    first();
    first();
    expect(HTMLElement.prototype.focus).toBe(wrapped);
    second();
    expect(HTMLElement.prototype.focus).toBe(below);
    point();
    element("<button>Go</button>").focus();
    expect(calls).toEqual([undefined]);
  });
});
