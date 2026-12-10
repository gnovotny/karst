// @vitest-environment jsdom
// IconButton: the required label names the button, sizes and loading come from Button, the label
// tooltip, and an icon-only menu trigger.
import type { JSX } from "@solidjs/web";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../src/solid/ui/dropdown-menu";
import { IconButton } from "../src/solid/ui/icon-button";

const disposers: (() => void)[] = [];
afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
  document.body.replaceChildren();
});

function mount(fn: () => JSX.Element): HTMLDivElement {
  const host = document.createElement("div");
  document.body.append(host);
  disposers.push(render(fn, host));
  flush();
  return host;
}

const icon = () => <svg aria-hidden="true" data-icon="" viewBox="0 0 24 24" />;
const settle = async (ms = 300): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, ms));
  flush();
};
/** jsdom matches `:focus-visible` only after a key press, as a browser does for keyboard focus. */
const keyboardFocus = (element: HTMLElement): void => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  element.focus();
};

describe("IconButton", () => {
  test("label is the accessible name; the default size is icon-sm (32 px)", () => {
    const host = mount(() => <IconButton label="Search">{icon()}</IconButton>);
    const button = host.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toBe("Search");
    // The tooltip trigger marks its closed state.
    expect(button.hasAttribute("data-closed")).toBe(true);
    expect(button.getAttribute("type")).toBe("button");
    expect(button.className.split(" ")).toContain("size-8");
    expect(button.className.split(" ")).not.toContain("size-9");
  });

  test("size picks Button's square class and icon-xs shrinks the icon", () => {
    const host = mount(() => (
      <IconButton label="Add" size="icon-xs" variant="ghost" class="rounded-full">
        {icon()}
      </IconButton>
    ));
    const classes = host.querySelector("button")!.className.split(" ");
    expect(classes).toEqual(
      expect.arrayContaining(["size-6", "[&_svg:not([class*='size-'])]:size-3.5", "rounded-full"]),
    );
    expect(classes).not.toContain("[&_svg:not([class*='size-'])]:size-4");
  });

  test("loading adds the spinner, hides the icon by class and keeps the label", () => {
    const host = mount(() => (
      <IconButton label="Save" loading>
        {icon()}
      </IconButton>
    ));
    const button = host.querySelector("button")!;
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.getAttribute("aria-label")).toBe("Save");
    expect(button.querySelector("[role='status']")).not.toBeNull();
    // Button's icon sizes keep the child and hide it while busy, so the spinner stands alone.
    expect(button.querySelector("[data-icon]")).not.toBeNull();
    expect(button.className.split(" ")).toContain("aria-busy:[&>svg:not([role=status])]:hidden");
  });

  test("keyboard focus opens the label tooltip; tooltip={false} never opens one", async () => {
    const host = mount(() => (
      <>
        <IconButton label="Search" tooltip="Search (Ctrl+K)">
          {icon()}
        </IconButton>
        <IconButton label="Close" tooltip={false} data-action="close">
          {icon()}
        </IconButton>
      </>
    ));
    const [search, close] = host.querySelectorAll("button");
    keyboardFocus(close!);
    await settle();
    expect(document.querySelector("[role='tooltip']")).toBeNull();
    expect(close!.dataset.action).toBe("close");
    keyboardFocus(search!);
    await settle();
    expect(document.querySelector("[role='tooltip']")?.textContent).toBe("Search (Ctrl+K)");
    expect(search!.getAttribute("aria-label")).toBe("Search");
  });

  test("focus a script moves, with no focus ring and no hover, does not open the tooltip", async () => {
    const host = mount(() => <IconButton label="Close dialog">{icon()}</IconButton>);
    const button = host.querySelector("button")!;
    // A pointer press ends keyboard modality, so the focus below shows no ring.
    document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    button.focus();
    await settle();
    expect(button.matches(":focus")).toBe(true);
    expect(button.matches(":focus-visible")).toBe(false);
    expect(document.querySelector("[role='tooltip']")).toBeNull();
    keyboardFocus(button);
    button.blur();
    keyboardFocus(button);
    await settle();
    expect(document.querySelector("[role='tooltip']")?.textContent).toBe("Close dialog");
  });

  test("a tooltip that repeats the label does not also describe the button", async () => {
    const host = mount(() => (
      <>
        <IconButton label="Search">{icon()}</IconButton>
        <IconButton label="Find" tooltip="Find (Ctrl+F)">
          {icon()}
        </IconButton>
      </>
    ));
    const [same, other] = host.querySelectorAll("button");
    keyboardFocus(same!);
    await settle();
    expect(document.querySelector("[role='tooltip']")?.textContent).toBe("Search");
    expect(same!.hasAttribute("aria-describedby")).toBe(false);
    keyboardFocus(other!);
    await settle();
    const tip = document.querySelector<HTMLElement>("[role='tooltip']")!;
    expect(tip.textContent).toBe("Find (Ctrl+F)");
    expect(other!.getAttribute("aria-describedby")).toBe(tip.id);
  });

  test("tooltipPlacement chooses the side the tooltip and its arrow face", async () => {
    const host = mount(() => (
      <IconButton label="Branches" tooltipPlacement="bottom">
        {icon()}
      </IconButton>
    ));
    keyboardFocus(host.querySelector("button")!);
    await settle();
    expect(document.querySelector<HTMLElement>("[role='tooltip']")?.dataset.placement).toBe(
      "bottom",
    );
  });

  test("as a menu trigger it stays one labelled button that opens the menu", async () => {
    const host = mount(() => (
      <DropdownMenu>
        <DropdownMenuTrigger as={IconButton} label="More actions" variant="ghost">
          {icon()}
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Rename</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ));
    const buttons = host.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    const trigger = buttons[0]!;
    expect(trigger.getAttribute("aria-label")).toBe("More actions");
    expect(trigger.getAttribute("aria-haspopup")).toBe("true");
    trigger.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }),
    );
    await settle(50);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector("[role='menuitem']")?.textContent).toBe("Rename");
  });

  test("a missing label is a type error", () => {
    // @ts-expect-error label is required
    const element = () => <IconButton>{icon()}</IconButton>;
    expect(typeof element).toBe("function");
  });
});
