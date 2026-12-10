// @vitest-environment jsdom
// Hold to confirm in Helm's confirmations (`hold-confirm.tsx`): a full hold confirms at once; a press
// asks again in place, where Back returns to the action and Confirm confirms, focus following.
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";

import { HoldConfirm } from "../src/hold-confirm";

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

function mount(onConfirm: () => void): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  render(
    () => (
      <HoldConfirm label="Continue this restore" action="continue-restore" onConfirm={onConfirm} />
    ),
    host,
  );
  flush();
  return host;
}

const action = (host: HTMLElement) =>
  host.querySelector<HTMLButtonElement>("[data-helm-action='continue-restore']");

describe("HoldConfirm", () => {
  test("a full hold confirms once with no second step; the hint describes the button", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const onConfirm = vi.fn();
    const host = mount(onConfirm);
    const button = action(host)!;
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Hold the button to confirm, or press it to confirm in a second step.",
    );
    button.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    flush();
    vi.advanceTimersByTime(1_000);
    flush();
    button.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Enter" }));
    flush();
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(host.querySelector("[data-helm-hold-step]")).toBeNull();
  });

  test("a press asks again: Back returns to the action, Confirm confirms", () => {
    const onConfirm = vi.fn();
    const host = mount(onConfirm);
    action(host)!.click();
    flush();
    const step = host.querySelector("[data-helm-hold-step]")!;
    expect(step.querySelector("legend")!.textContent).toBe("Confirm: Continue this restore?");
    const confirm = host.querySelector<HTMLButtonElement>(
      "[data-helm-action='continue-restore-confirm']",
    )!;
    expect(document.activeElement).toBe(confirm);
    expect(onConfirm).not.toHaveBeenCalled();

    [...step.querySelectorAll("button")].find((button) => button.textContent === "Back")!.click();
    flush();
    expect(host.querySelector("[data-helm-hold-step]")).toBeNull();
    expect(document.activeElement).toBe(action(host));
    expect(onConfirm).not.toHaveBeenCalled();

    action(host)!.click();
    flush();
    host.querySelector<HTMLButtonElement>("[data-helm-action='continue-restore-confirm']")!.click();
    flush();
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(action(host));
  });

  test("actionAttribute names the action as the surrounding buttons do", () => {
    const host = document.createElement("div");
    document.body.append(host);
    render(
      () => (
        <HoldConfirm
          label="Continue this restore"
          action="continue-restore"
          actionAttribute="data-history-action"
          onConfirm={() => {}}
        />
      ),
      host,
    );
    flush();
    const hold = host.querySelector<HTMLButtonElement>("[data-history-action='continue-restore']")!;
    expect(hold).not.toBeNull();
    expect(hold.hasAttribute("data-helm-action")).toBe(false);
    hold.click();
    flush();
    expect(host.querySelector("[data-history-action='continue-restore-confirm']")).not.toBeNull();
  });
});
