// @vitest-environment jsdom
// The composer editor's keys under jsdom (`composer-editor.ts`); typing, IME and chips run in
// Chrome (`composer-editor-browser.test.ts`). WebKit can deliver the Enter that commits a
// composition after `compositionend` with neither `isComposing` nor keyCode 229: there that Enter
// sends nothing; elsewhere it sends.
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  createComposerEditor,
  isWebKitEngine,
  keyCommand,
  LEAVE_AFTER_MS,
} from "../src/composer-editor";

const SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";
const CHROME =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("Enter after a composition", () => {
  test("WebKit is Safari and iOS browsers; Chromium, Edge, Android and Firefox are not", () => {
    expect(isWebKitEngine(SAFARI)).toBe(true);
    expect(
      isWebKitEngine(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/124.0.6367.88 Mobile/15E148 Safari/604.1",
      ),
    ).toBe(true);
    expect(isWebKitEngine(CHROME)).toBe(false);
    expect(isWebKitEngine(`${CHROME} Edg/124.0.0.0`)).toBe(false);
    expect(
      isWebKitEngine(
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Mobile Safari/537.36",
      ),
    ).toBe(false);
    expect(
      isWebKitEngine("Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0"),
    ).toBe(false);
  });

  /** An editor under `userAgent`, its submit calls, and an Enter press. */
  function editorUnder(userAgent: string) {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(userAgent);
    const element = document.createElement("div");
    element.contentEditable = "true";
    document.body.append(element);
    const submit = vi.fn();
    const keydown = vi.fn(() => false);
    const editor = createComposerEditor(element, {
      chip: () => document.createElement("span"),
      change: () => undefined,
      keydown,
      submit,
      disabled: () => false,
    });
    const enter = (): KeyboardEvent => {
      const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      element.dispatchEvent(event);
      return event;
    };
    const compose = (): void => {
      element.dispatchEvent(new CompositionEvent("compositionstart"));
      element.dispatchEvent(new CompositionEvent("compositionend", { data: "日本" }));
    };
    return { editor, submit, keydown, enter, compose };
  }

  test("in WebKit, within 100 ms of compositionend sends nothing and is consumed; later it sends", () => {
    vi.useFakeTimers();
    const { editor, submit, keydown, enter, compose } = editorUnder(SAFARI);
    compose();
    vi.advanceTimersByTime(50);
    expect(enter().defaultPrevented).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    expect(keydown).not.toHaveBeenCalled();
    // The grace is one key: the next Enter sends, as does one after 100 ms.
    enter();
    expect(submit).toHaveBeenCalledOnce();
    compose();
    vi.advanceTimersByTime(100);
    enter();
    expect(submit).toHaveBeenCalledTimes(2);
    editor.dispose();
  });

  test("elsewhere an Enter right after a composition sends: the composition marks suffice", () => {
    vi.useFakeTimers();
    const { editor, submit, enter, compose } = editorUnder(CHROME);
    compose();
    vi.advanceTimersByTime(10);
    enter();
    expect(submit).toHaveBeenCalledOnce();
    editor.dispose();
  });
});

describe("keys", () => {
  const key = (init: KeyboardEventInit) => keyCommand(new KeyboardEvent("keydown", init));

  test("undo, redo and select all take Ctrl or Cmd without Alt; Enter submits and Shift+Enter breaks", () => {
    expect(key({ key: "z", ctrlKey: true })).toBe("undo");
    expect(key({ key: "Z", metaKey: true, shiftKey: true })).toBe("redo");
    expect(key({ key: "y", ctrlKey: true })).toBe("redo");
    expect(key({ key: "a", metaKey: true })).toBe("select-all");
    expect(key({ key: "a", ctrlKey: true, shiftKey: true })).toBeNull();
    expect(key({ key: "z", ctrlKey: true, altKey: true })).toBeNull();
    expect(key({ key: "z" })).toBeNull();
    expect(key({ key: "Enter" })).toBe("submit");
    expect(key({ key: "Enter", ctrlKey: true })).toBe("submit");
    expect(key({ key: "Enter", shiftKey: true })).toBe("line-break");
    expect(key({ key: "Backspace", ctrlKey: true })).toBe("delete-backward");
    expect(key({ key: "Delete" })).toBe("delete-forward");
  });
});

describe("leaving the editor", () => {
  test(`counts as left only when the focus stays away ${String(LEAVE_AFTER_MS)} ms`, () => {
    vi.useFakeTimers();
    const element = document.createElement("div");
    element.tabIndex = 0;
    const other = document.createElement("button");
    document.body.append(element, other);
    const blur = vi.fn();
    const editor = createComposerEditor(element, {
      chip: () => document.createElement("span"),
      change: () => undefined,
      submit: () => undefined,
      blur,
      disabled: () => false,
    });
    element.focus();
    other.focus();
    vi.advanceTimersByTime(LEAVE_AFTER_MS - 10);
    element.focus();
    vi.advanceTimersByTime(LEAVE_AFTER_MS);
    expect(blur).not.toHaveBeenCalled();
    other.focus();
    vi.advanceTimersByTime(LEAVE_AFTER_MS);
    expect(blur).toHaveBeenCalledOnce();
    editor.dispose();
  });
});
