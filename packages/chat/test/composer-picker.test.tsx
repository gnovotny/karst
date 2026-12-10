// @vitest-environment jsdom
// The composer's picker (`composer-picker.tsx`) over jsdom: a list of several sections titles each
// with its count, a list of one section shows none; the input names the active row by
// `aria-activedescendant` while open and drops it on close; an arrow move and the pointer move the
// active row; a press keeps the input's focus and a click chooses; a list without rows shows the
// status; matched text is marked; a closed picker leaves nothing behind.
import { render } from "@solidjs/web";
import { createSignal, flush, Show } from "solid-js";
import { describe, expect, test } from "vitest";

import { filePick } from "../src/chat-pick";
import { mentionSections, type MentionOption, type MentionSection } from "../src/composer-mentions";
import { ComposerPicker, createPickerState } from "../src/composer-picker";

const SOURCES = {
  element: true,
  files: ["src/styles/brand.css", "src/app.tsx"],
  components: [{ name: "Button", description: "A press target" }],
};

function mount(initial: readonly MentionSection[], query = "") {
  const host = document.createElement("div");
  const input = document.createElement("div");
  document.body.append(input, host);
  const [sections, setSections] = createSignal(initial);
  const [open, setOpen] = createSignal(true);
  const chosen: MentionOption[] = [];
  const state = createPickerState();
  const dispose = render(
    () => (
      <Show when={open()}>
        <ComposerPicker
          sections={sections}
          query={() => query}
          status={() => "Nothing matches."}
          notes={() => ["Routes: need the application's page."]}
          state={state}
          choose={(option) => chosen.push(option)}
          input={() => input}
          label="Mention"
        />
      </Show>
    ),
    host,
  );
  flush();
  return { host, input, state, chosen, setSections, setOpen, dispose };
}

const rows = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>("[role='option']")];

describe("composer picker", () => {
  test("titles each section with its count, names the active row on the input, moves and chooses", () => {
    const view = mount(mentionSections(SOURCES, ""));
    const titles = [...view.host.querySelectorAll("[role='group'] > [role='presentation']")];
    expect(titles.map((title) => title.textContent)).toEqual([
      "Element on page1",
      "Files2",
      "Components1",
    ]);
    const options = rows(view.host);
    expect(options.map((row) => row.dataset.optionKey)).toEqual([
      "element",
      "file:src/styles/brand.css",
      "file:src/app.tsx",
      "catalog:Button",
    ]);
    const list = view.host.querySelector<HTMLElement>("[role='listbox']")!;
    expect(list.getAttribute("aria-label")).toBe("Mention");
    // 4 rows of 30, 3 titles of 24, 2 gaps of 4 and the 4 px inset twice.
    expect(list.style.height).toBe(`${String(4 * 30 + 3 * 24 + 2 * 4 + 8)}px`);
    expect(view.input.getAttribute("aria-controls")).toBe(list.id);
    expect(view.input.getAttribute("aria-activedescendant")).toBe(options[0]!.id);
    expect(options[0]!.getAttribute("aria-selected")).toBe("true");

    view.state.move(-1, options.length);
    flush();
    expect(view.input.getAttribute("aria-activedescendant")).toBe(options[3]!.id);
    expect(view.state.keyMove()).toBe(true);
    options[1]!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    flush();
    expect(view.state.keyMove()).toBe(false);
    expect(options[1]!.getAttribute("aria-selected")).toBe("true");

    const press = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    options[1]!.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    options[1]!.click();
    expect(view.chosen.map((option) => option.key)).toEqual(["file:src/styles/brand.css"]);
    expect(view.chosen[0]).toMatchObject({ pick: filePick("src/styles/brand.css") });

    view.setOpen(false);
    flush();
    expect(view.host.querySelector("[data-conversation-picker]")).toBeNull();
    expect(view.input.hasAttribute("aria-activedescendant")).toBe(false);
    expect(view.input.hasAttribute("aria-controls")).toBe(false);
    view.dispose();
  });

  test("one section has no title; no rows shows the status; matches are marked", async () => {
    const view = mount(mentionSections({ files: ["src/styles/brand.css"] }, "bra"), "bra");
    // The status takes its text from the frame after the picker mounted.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(view.host.querySelector("[role='group'] > [role='presentation']")).toBeNull();
    expect(view.host.querySelector("[role='group']")!.getAttribute("aria-label")).toBe("Files");
    expect([...view.host.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual([
      "bra",
      "bra",
    ]);
    expect(view.host.textContent).toContain("Routes: need the application's page.");
    view.setSections([]);
    flush();
    expect(view.host.querySelector("[role='listbox']")).toBeNull();
    expect(view.host.querySelector("[role='status']")!.textContent).toBe("Nothing matches.");
    expect(view.input.hasAttribute("aria-activedescendant")).toBe(false);
    view.dispose();
  });
});
