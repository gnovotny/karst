// @vitest-environment jsdom
// Chips outside the editor's typing (`composer-chips.ts`): a sent message's spellings drawn as
// read-only chips in one walk, and a chip's hover card opened in the top layer, kept inside the viewport.
import { afterEach, describe, expect, test, vi } from "vitest";

import { catalogPick, filePick } from "../src/chat-pick";
import { chipSentSpellings, createChip, type SentChip } from "../src/composer-chips";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const brand: SentChip = { kind: "pick", spelling: "@brand.css", pick: filePick("src/brand.css") };
const button: SentChip = { kind: "pick", spelling: "@Button", pick: catalogPick("Button") };

const drawn = (root: Element): (string | null)[] =>
  [...root.querySelectorAll("[data-conversation-reference]")].map((chip) =>
    chip.getAttribute("data-conversation-reference"),
  );

describe("a sent message's chips", () => {
  test("each spelling at its first whole-token place, two in one text node in order, code left alone", () => {
    const root = document.createElement("p");
    root.innerHTML =
      "<code>@Button</code> use @Button with @brand.css, not @Buttons or @Button again";
    document.body.append(root);
    const stop = chipSentSpellings(root, [brand, button, { ...button }]);
    expect(drawn(root)).toEqual(["@Button", "@brand.css"]);
    expect(root.querySelector("code")!.textContent).toBe("@Button");
    expect(root.textContent).toContain(" with ");
    expect(root.textContent).toContain("not @Buttons or @Button again");
    stop();
  });

  test("drawn again when the content is drawn anew", async () => {
    const root = document.createElement("p");
    root.textContent = "see @brand.css";
    document.body.append(root);
    const stop = chipSentSpellings(root, [brand]);
    root.textContent = "now @brand.css";
    await vi.waitFor(() => expect(drawn(root)).toEqual(["@brand.css"]));
    stop();
  });
});

describe("a chip's hover card", () => {
  test("sits just above the chip, moved in from the viewport's sides", () => {
    const chip = createChip(document, catalogPick("Button"), {
      remove: () => undefined,
      reselect: () => undefined,
    });
    document.body.append(chip);
    const card = chip.querySelector<HTMLElement>("[data-conversation-pick-detail]")!;
    // jsdom has no popover API: the card opens in the top layer, past the editor's fade mask.
    const opened = vi.fn();
    card.showPopover = opened;
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1000);
    const at = (left: number): void => {
      vi.spyOn(chip, "getBoundingClientRect").mockReturnValue(
        DOMRect.fromRect({ x: left, y: 100, width: 60, height: 24 }),
      );
      chip.dispatchEvent(new Event("pointerenter"));
    };
    at(2);
    expect([card.style.left, card.style.top]).toEqual(["8px", "94px"]);
    at(300);
    expect(card.style.left).toBe("300px");
    // 1000 - 288 (the card) - 8.
    at(900);
    expect(card.style.left).toBe("704px");
    expect(card.getAttribute("popover")).toBe("manual");
    expect(opened).toHaveBeenCalled();
  });
});
