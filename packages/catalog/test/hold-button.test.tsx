// @vitest-environment jsdom
/**
 * HoldButton: a full hold by pointer or key runs `onHold` once; a tap, a short key press or a
 * screen reader's bare click calls `onPress`; leaving, losing focus or a pointer cancel starts over
 * with neither. ConfirmedAction `hold` runs its action on a hold and opens its dialog on a press.
 */
import type { JSX } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { ConfirmedAction, HoldButton } from "../src/solid/index";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
  vi.useRealTimers();
});

function render(fn: () => JSX.Element): HTMLElement {
  const m = mount(fn);
  mounted.push(m);
  flush();
  return m.host;
}

const pointer = (target: Element, type: string): void => {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
  flush();
};
const key = (target: Element, type: "keydown" | "keyup", name: string, repeat = false): void => {
  target.dispatchEvent(
    new KeyboardEvent(type, { bubbles: true, cancelable: true, key: name, repeat }),
  );
  flush();
};
const advance = (ms: number): void => {
  vi.advanceTimersByTime(ms);
  flush();
};

describe("HoldButton", () => {
  let onHold: ReturnType<typeof vi.fn<() => void>>;
  let onPress: ReturnType<typeof vi.fn<() => void>>;
  let host: HTMLElement;
  const button = () => host.querySelector("button")!;
  const fill = () => host.querySelector<HTMLElement>("[data-hold-fill]")!;
  const status = () => host.querySelector('[role="status"]')!.textContent;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    onHold = vi.fn<() => void>();
    onPress = vi.fn<() => void>();
    host = render(() => (
      <HoldButton variant="destructive" onHold={onHold} onPress={onPress}>
        Delete
      </HoldButton>
    ));
  });

  test("a full pointer hold runs onHold once; its release and click are not a press", () => {
    pointer(button(), "pointerdown");
    expect(button().hasAttribute("data-holding")).toBe(true);
    expect(status()).toBe("Keep holding to confirm.");
    // The tint's classes raise it over the hold's second, linearly, while the button holds
    // `data-holding`.
    expect(fill().classList).toContain("in-data-[holding]:duration-1000");
    advance(999);
    expect(onHold).not.toHaveBeenCalled();
    advance(1);
    expect(onHold).toHaveBeenCalledOnce();
    expect(button().hasAttribute("data-holding")).toBe(false);
    pointer(button(), "pointerup");
    button().click();
    flush();
    expect(onPress).not.toHaveBeenCalled();
    // The accessible name is the label alone; the fill is hidden.
    expect(button().textContent).toBe("Delete");
    expect(fill().getAttribute("aria-hidden")).toBe("true");
  });

  test("a tap is a press: onPress, never onHold", () => {
    pointer(button(), "pointerdown");
    advance(200);
    pointer(button(), "pointerup");
    button().click();
    flush();
    advance(1_000);
    expect(onPress).toHaveBeenCalledOnce();
    expect(onHold).not.toHaveBeenCalled();
  });

  test.each(["Enter", " "])("holding %j runs onHold; key repeats do not restart it", (name) => {
    key(button(), "keydown", name);
    advance(600);
    key(button(), "keydown", name, true);
    advance(400);
    expect(onHold).toHaveBeenCalledOnce();
    key(button(), "keyup", name);
    button().click();
    flush();
    expect(onPress).not.toHaveBeenCalled();
  });

  test("a short key press is a press, and the browser's click for it is not a second one", () => {
    key(button(), "keydown", " ");
    advance(300);
    key(button(), "keyup", " ");
    button().click();
    flush();
    advance(1_000);
    expect(onPress).toHaveBeenCalledOnce();
    expect(onHold).not.toHaveBeenCalled();
  });

  test("a touch tap's click that comes tasks later is still not a second press", () => {
    pointer(button(), "pointerdown");
    advance(150);
    pointer(button(), "pointerup");
    advance(80);
    button().click();
    flush();
    expect(onPress).toHaveBeenCalledOnce();
    // The next bare click is a press again.
    button().click();
    flush();
    expect(onPress).toHaveBeenCalledTimes(2);
  });

  test("a bare click, as a screen reader sends, is a press", () => {
    button().click();
    flush();
    expect(onPress).toHaveBeenCalledOnce();
  });

  test.each([
    ["focus moves away", (target: HTMLElement) => target.dispatchEvent(new FocusEvent("blur"))],
    ["the pointer leaves", (target: HTMLElement) => pointer(target, "pointerleave")],
    ["the pointer is cancelled", (target: HTMLElement) => pointer(target, "pointercancel")],
  ])("the hold starts over when %s, with neither callback", (_, end) => {
    pointer(button(), "pointerdown");
    advance(400);
    end(button());
    flush();
    advance(1_000);
    expect(onHold).not.toHaveBeenCalled();
    expect(onPress).not.toHaveBeenCalled();
    expect(button().hasAttribute("data-holding")).toBe(false);
    expect(status()).toBe("Hold stopped.");
  });
});

describe("HoldButton states", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });

  test("a disabled or loading button does not start a hold", () => {
    const onHold = vi.fn();
    const host = render(() => (
      <>
        <HoldButton disabled onHold={onHold} onPress={() => {}}>
          A
        </HoldButton>
        <HoldButton loading onHold={onHold} onPress={() => {}}>
          B
        </HoldButton>
      </>
    ));
    for (const button of host.querySelectorAll("button")) {
      pointer(button, "pointerdown");
      key(button, "keydown", "Enter");
    }
    advance(1_000);
    expect(onHold).not.toHaveBeenCalled();
  });

  test.each(["disabled", "loading"] as const)(
    "a button that turns %s mid-hold cancels the hold and never runs onHold",
    (state) => {
      const onHold = vi.fn();
      const onPress = vi.fn();
      const [blocked, setBlocked] = createSignal(false);
      const host = render(() => (
        <HoldButton
          disabled={state === "disabled" && blocked()}
          loading={state === "loading" && blocked()}
          onHold={onHold}
          onPress={onPress}
        >
          Delete
        </HoldButton>
      ));
      const button = host.querySelector("button")!;
      key(button, "keydown", "Enter");
      advance(400);
      expect(button.hasAttribute("data-holding")).toBe(true);
      setBlocked(true);
      flush();
      expect(button.hasAttribute("data-holding")).toBe(false);
      // HoldButton's own status sits after the button (a loading Button has one inside).
      expect(button.nextElementSibling!.textContent).toBe("Hold stopped.");
      advance(1_000);
      key(button, "keyup", "Enter");
      expect(onHold).not.toHaveBeenCalled();
      expect(onPress).not.toHaveBeenCalled();
    },
  );

  test("under reduced motion the tint covers the button and deepens instead of rising", () => {
    // The reduced-motion form is CSS alone: the hold's timing does not change.
    const host = render(() => (
      <HoldButton onHold={() => {}} onPress={() => {}}>
        Restore
      </HoldButton>
    ));
    const fill = host.querySelector<HTMLElement>("[data-hold-fill]")!;
    expect([...fill.classList]).toEqual(
      expect.arrayContaining([
        "motion-reduce:scale-y-100",
        "motion-reduce:opacity-0",
        "motion-reduce:transition-opacity",
        "motion-reduce:in-data-[holding]:opacity-100",
      ]),
    );
  });
});

describe("ConfirmedAction hold", () => {
  const alertDialog = () => document.body.querySelector('[role="alertdialog"]');

  test("holding runs the action once with no dialog; the confirmation shows under the button", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const run = vi.fn(async () => {});
    const onDone = vi.fn();
    const host = render(() => (
      <ConfirmedAction
        hold
        variant="destructive"
        label="Delete project"
        confirmation="Delete Apollo and its 12 tasks?"
        run={run}
        onDone={onDone}
      />
    ));
    const button = host.querySelector("button")!;
    const hint = document.getElementById(button.getAttribute("aria-describedby")!)!;
    expect(hint.textContent).toContain("Delete Apollo and its 12 tasks?");
    expect(hint.textContent).toContain("Hold the button to confirm");
    pointer(button, "pointerdown");
    advance(1_000);
    vi.useRealTimers();
    await waitUntil(() => onDone.mock.calls.length === 1);
    expect(run).toHaveBeenCalledOnce();
    expect(alertDialog()).toBeNull();
  });

  test("a press opens the dialog; a failed held run shows its error under the button", async () => {
    const run = vi.fn(async () => {
      throw new Error("KST_TEST_ROW_LOCKED: the row is locked");
    });
    const onDone = vi.fn();
    const host = render(() => (
      <ConfirmedAction hold label="Archive" confirmation="Archive it?" run={run} onDone={onDone} />
    ));
    const button = host.querySelector("button")!;
    button.click();
    flush();
    await waitUntil(() => alertDialog() !== null);
    expect(alertDialog()!.textContent).toContain("Archive it?");
    expect(run).not.toHaveBeenCalled();
    const cancel = [...alertDialog()!.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === "Cancel",
    )!;
    cancel.click();
    flush();
    await waitUntil(() => alertDialog() === null);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    pointer(button, "pointerdown");
    advance(1_000);
    vi.useRealTimers();
    await waitUntil(() => host.querySelector('[role="alert"]') !== null);
    await tick();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("The action failed.");
    expect(run).toHaveBeenCalledOnce();
    expect(onDone).not.toHaveBeenCalled();
  });

  test("a held run that resolves after the button unmounts still calls onDone", async () => {
    let resolve!: () => void;
    const run = vi.fn(() => new Promise<void>((done) => (resolve = done)));
    const onDone = vi.fn();
    const [shown, setShown] = createSignal(true);
    const host = render(() => (
      <>
        {shown() && (
          <ConfirmedAction
            hold
            label="Archive"
            confirmation="Archive it?"
            run={run}
            onDone={onDone}
          />
        )}
      </>
    ));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    pointer(host.querySelector("button")!, "pointerdown");
    advance(1_000);
    vi.useRealTimers();
    await waitUntil(() => run.mock.calls.length === 1);
    setShown(false);
    flush();
    expect(host.querySelector("button")).toBeNull();
    resolve();
    await waitUntil(() => onDone.mock.calls.length === 1);
  });
});
