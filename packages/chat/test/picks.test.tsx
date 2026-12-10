// @vitest-environment jsdom
// Element picks and page context in the chat parts: one page-wide
// picker owner across chats, chat roots never picked or captured, `<Chat>`'s send carrying page
// context while its switch is on, `<CompactChat>` sending none, the parts following the application
// as it starts and stops, and disabled with their reason where the page offers none; the app-use
// switch a message reads.
import { render } from "@solidjs/web";
import { createSignal, flush, Show } from "solid-js";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  documentPageObservation,
  documentPageObservationOff,
} from "@karst/client-runtime/page-observation";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@karst/catalog";
import { Chat, ChatComposer, CompactChat } from "../src/chat";
import {
  ChatProvider,
  NO_CONVERSATION_REASON,
  useChat,
  type ChatController,
} from "../src/chat-controller";
import { ChatAppUse, ChatPageContext, ChatPicks } from "../src/chat-picks";
import { createChip } from "../src/composer-chips";
import { placeCaret, selectionOffsets } from "../src/composer-dom";
import { createClassifierFormInput } from "../src/classifier-question-form";
import { filePick, NODE_PICKS_MAX, nodePick, ownChatPicks } from "../src/chat-pick";
import { chatComposerStore, withDraftPicks, withNodePicks } from "../src/composer-store";
import { popoverPlace } from "../src/pick-popover";
import { captureElementContext, NO_APPLICATION_REASON } from "../src/page-picks";
import { initialHelmState } from "../src/state";
import { FakeFeed } from "./helpers/fake-helm-server";
import {
  RUN,
  cleanup,
  implementation,
  mount,
  opened,
  server,
  settled,
  slot,
  useApplicationConversations,
} from "./helpers/application-conversations";
import { typeInto } from "./helpers/composer-input";
import { startElementPicker } from "../src/element-picker";

useApplicationConversations();

const PAGE = Symbol.for("karst.runtime-observation.page");
const PAGE_OFF = Symbol.for("karst.runtime-observation.page-off");
beforeAll(() => {
  documentPageObservation(true);
});
afterAll(() => {
  delete slot[PAGE];
});

/** Renders `element` into a new element appended to `parent` (inside the application, unlike `mount`). */
function mountIn(parent: HTMLElement, element: () => unknown): HTMLElement {
  const host = document.createElement("div");
  parent.append(host);
  cleanup.push(render(element as never, host));
  flush();
  return host;
}

/** The running project application, holding one paragraph. */
function application(text = "Orders"): HTMLElement {
  const main = document.createElement("main");
  main.setAttribute("data-project-application", "");
  main.setAttribute("data-project-version", "version-1");
  main.innerHTML = `<p>${text}</p>`;
  document.body.prepend(main);
  return main;
}

function controller(key: string, extra: Partial<ChatController> = {}): ChatController {
  return {
    log: () => undefined,
    conversationId: () => key,
    connected: () => true,
    unresolved: () => null,
    state: () => initialHelmState,
    queue: () => initialHelmState.queue,
    closed: () => false,
    draftKey: () => key,
    stoppable: () => false,
    submit: async () => ({ ok: true, queued: false }),
    stop: async () => ({ ok: true }),
    command: async (command) => ({
      ok: false,
      failure: { kind: "transport", requestId: null, command: command.type, message: "none" },
    }),
    classifierInput: createClassifierFormInput(),
    ...extra,
  };
}

/** One chat: a `[data-chat]` root holding its composer and picks, in `parent` (default: beside the application). */
function chat(name: string, chatController: ChatController, parent?: HTMLElement): HTMLElement {
  const view = () => (
    <section data-chat="" data-name={name}>
      <ChatProvider controller={chatController}>
        <ChatComposer />
        <ChatPicks />
      </ChatProvider>
    </section>
  );
  const host = parent === undefined ? mount(view) : mountIn(parent, view);
  return host.querySelector("section")!;
}

/** Opens `<Chat>`'s Additional settings popover and returns its page-context switch input. */
async function openMessageSettings(root: Element): Promise<() => HTMLInputElement> {
  root.querySelector<HTMLButtonElement>("[data-conversation-action='message-settings']")!.click();
  flush();
  const toggle = (): HTMLInputElement =>
    document.querySelector<HTMLInputElement>("[data-conversation-page-context] input")!;
  await settled(() => expect(toggle()).not.toBeNull());
  return toggle;
}

const selectButton = (root: Element): HTMLButtonElement =>
  root.querySelector<HTMLButtonElement>("[data-conversation-action='select-element']")!;
const selecting = (root: Element): boolean =>
  selectButton(root).getAttribute("aria-pressed") === "true";
const ctrl = (type: "keydown" | "keyup"): void => {
  document.dispatchEvent(
    new KeyboardEvent(type, { key: "Control", ctrlKey: type === "keydown", bubbles: true }),
  );
  flush();
};
const focusComposer = (root: Element): void => {
  root
    .querySelector("[data-conversation-input]")!
    .dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  flush();
};

const popover = (): Element | null => document.querySelector("[data-conversation-pick-popover]");
const actions = (): (string | null)[] =>
  [...(popover()?.querySelectorAll("button") ?? [])].map((button) => button.textContent);
/** Presses `action` in the picked element's popover. */
const choose = (action: string): void => {
  popover()!.querySelector<HTMLButtonElement>(`[data-conversation-action='${action}']`)!.click();
  flush();
};
/** Picks `element` with the running picker and attaches it. */
const attach = (element: Element): void => {
  (element as HTMLElement).click();
  flush();
  choose("attach-element");
};

describe("one picker owner per page", () => {
  test("of two chats, the last focused composer answers Ctrl held; a pick lands in that chat's draft only", async () => {
    const page = application();
    const store = chatComposerStore();
    // Chat a sits inside the application's mount: its root is still never picked.
    const a = chat("a", controller("draft-a"), page);
    const b = chat("b", controller("draft-b"));
    // The first registered chat owns the page until another composer takes focus.
    ctrl("keydown");
    expect([selecting(a), selecting(b)]).toEqual([true, false]);
    ctrl("keyup");
    expect(selecting(a)).toBe(false);

    focusComposer(b);
    ctrl("keydown");
    expect([selecting(a), selecting(b)]).toEqual([false, true]);
    // A chat is never picked, even one inside the application: the click reaches it as usual.
    const clicked = new MouseEvent("click", { bubbles: true, cancelable: true });
    a.querySelector("[data-conversation-input]")!.dispatchEvent(clicked);
    expect(clicked.defaultPrevented).toBe(false);
    attach(page.querySelector("p")!);
    // Held: the selection continues after a pick, until Ctrl is released.
    expect(selecting(b)).toBe(true);
    ctrl("keyup");
    expect(selecting(b)).toBe(false);
    expect(
      store
        .get("draft-b")
        .picks?.flatMap((pick) => (pick.kind === "element" ? [pick.selection.text] : [])),
    ).toEqual(["Orders"]);
    expect(store.get("draft-a").picks).toBeUndefined();
    await settled(() => expect(b.querySelectorAll("[data-conversation-pick]")).toHaveLength(1));
    expect(a.querySelectorAll("[data-conversation-pick]")).toHaveLength(0);

    // Starting a picker from the other chat's button stops the running one: one picker on the page.
    selectButton(b).click();
    flush();
    expect(selecting(b)).toBe(true);
    selectButton(a).click();
    flush();
    expect([selecting(a), selecting(b)]).toEqual([true, false]);
    selectButton(a).focus();
    attach(page.querySelector("p")!);
    // Attach ends a selection the button started, and the button gives up the focus it took.
    expect(selecting(a)).toBe(false);
    expect(document.activeElement).not.toBe(selectButton(a));
    expect(store.get("draft-a").picks).toHaveLength(1);
    expect(store.get("draft-b").picks).toHaveLength(1);
  });

  test("successive picks land in order at the caret, which moves past each chip, at the end or mid-text", () => {
    const page = application();
    page.innerHTML = "<p>A</p><p>B</p><p>C</p>";
    const store = chatComposerStore();
    for (const [key, typed, caret, text] of [
      ["draft-end", "fix ", 4, "fix \uFFFC \uFFFC \uFFFC "],
      ["draft-mid", "hello world", 5, "hello \uFFFC \uFFFC \uFFFC world"],
    ] as const) {
      const root = chat(key, controller(key));
      const input = root.querySelector<HTMLElement>("[data-conversation-input]")!;
      typeInto(input, typed);
      placeCaret(input, caret);
      input.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
      focusComposer(root);
      ctrl("keydown");
      for (const paragraph of page.querySelectorAll("p")) {
        attach(paragraph);
      }
      ctrl("keyup");
      const draft = store.get(key);
      expect(draft.text).toBe(text);
      expect(
        draft.picks?.flatMap((pick) => (pick.kind === "element" ? [pick.selection.text] : [])),
      ).toEqual(["A", "B", "C"]);
    }
  });

  test("an attached element is not attached again: its hover label says so and its popover offers Remove alone", () => {
    const page = application();
    page.innerHTML = "<p>A</p><p>A</p>";
    const [first, second] = [...page.querySelectorAll("p")];
    const store = chatComposerStore();
    const root = chat("a", controller("draft-again"));
    const picked = (): number => store.get("draft-again").picks?.length ?? 0;
    selectButton(root).click();
    flush();
    attach(first!);
    expect(picked()).toBe(1);
    selectButton(root).click();
    flush();
    first!.click();
    flush();
    expect(actions()).toEqual(["Remove"]);
    expect(picked()).toBe(1);
    expect(selecting(root)).toBe(true);
    const label = (element: Element): string | null | undefined => {
      element.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
      return document.querySelector("[data-helm-element-picker='hover']")?.textContent;
    };
    expect(label(first!)).toBe('text "A" (attached)');
    // Another element with the same source and text is another element.
    expect(label(second!)).toBe('text "A"');
    attach(second!);
    expect(picked()).toBe(2);
    selectButton(root).click();
    flush();
    // Read back from storage, a pick names no node: the same source, tag and text is the same element.
    store.update("draft-again", (draft) =>
      withDraftPicks(
        draft,
        (draft.picks ?? []).map((held) => JSON.parse(JSON.stringify(held)) as typeof held),
      ),
    );
    flush();
    first!.click();
    flush();
    choose("remove-element");
    expect(picked()).toBe(1);
    expect(popover()).toBeNull();
    expect(selecting(root)).toBe(true);
  });

  test("with Ctrl held an attached element is known; a replaced node is matched by source and text, other text is another element", () => {
    const page = application();
    const store = chatComposerStore();
    const root = chat("a", controller("draft-held"));
    const picked = (): number => store.get("draft-held").picks?.length ?? 0;
    const label = (): string | null | undefined =>
      document.querySelector("[data-helm-element-picker='hover']")?.textContent;
    const over = (): HTMLElement => {
      const element = page.querySelector("p")!;
      element.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
      return element;
    };
    focusComposer(root);
    ctrl("keydown");
    attach(over());
    expect(picked()).toBe(1);
    over().click();
    flush();
    expect(actions()).toEqual(["Remove"]);
    expect(label()).toBe('text "Orders" (attached)');
    // The page replaced the node; no observation event says so.
    page.innerHTML = "<p>Orders</p>";
    over().click();
    flush();
    expect(actions()).toEqual(["Remove"]);
    expect(label()).toBe('text "Orders" (attached)');
    // `aria-hidden` text is sent but is not in the description.
    page.innerHTML = '<p><b aria-hidden="true">Alice</b></p>';
    attach(over());
    expect(picked()).toBe(2);
    page.innerHTML = '<p><b aria-hidden="true">Bob</b></p>';
    attach(over());
    expect(picked()).toBe(3);
    ctrl("keyup");
  });

  test("an element chip and its box on the page carry the same number, counted among the elements", async () => {
    const page = application();
    page.innerHTML = "<p>A</p><p>B</p>";
    const root = chat("a", controller("draft-numbers"));
    chatComposerStore().update("draft-numbers", (draft) =>
      withDraftPicks({ ...draft, text: "\uFFFC " }, [filePick("src/brand.css")]),
    );
    flush();
    for (const paragraph of page.querySelectorAll("p")) {
      selectButton(root).click();
      flush();
      attach(paragraph);
    }
    const numbers = (): (string | undefined)[] =>
      [...root.querySelectorAll("[data-conversation-pick]")].map(
        (chip) => chip.querySelector("[data-conversation-pick-number]")?.textContent || undefined,
      );
    const boxes = (): string | undefined =>
      document.querySelector("[data-helm-element-picker='selection']")?.textContent ?? undefined;
    await settled(() => expect([...numbers()].sort()).toEqual(["1", "2", undefined]));
    expect(boxes()).toBe("12");
    // The first element leaves: the second one is number 1 in both places.
    [...root.querySelectorAll("[data-conversation-pick]")]
      .find((chip) => chip.querySelector("[data-conversation-pick-number]")?.textContent === "1")!
      .querySelector<HTMLButtonElement>("[data-conversation-action='remove-chip']")!
      .click();
    flush();
    await settled(() => expect([...numbers()].sort()).toEqual(["1", undefined]));
    expect(boxes()).toBe("1");
  });

  test("a picker belongs to the conversation it started in: switching the chat's conversation stops it", () => {
    const page = application();
    const [key, setKey] = createSignal<string>("draft-a", { ownedWrite: true });
    const root = chat("a", controller("draft-a", { draftKey: key, conversationId: () => key() }));
    selectButton(root).click();
    flush();
    expect(selecting(root)).toBe(true);
    setKey("draft-c");
    flush();
    expect(selecting(root)).toBe(false);
    page.querySelector("p")!.click();
    flush();
    expect(chatComposerStore().get("draft-a").picks).toBeUndefined();
    expect(chatComposerStore().get("draft-c").picks).toBeUndefined();
  });
});

describe("the picked element's popover", () => {
  const write = (text: string): HTMLTextAreaElement => {
    const field = popover()!.querySelector("textarea")!;
    field.value = text;
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    return field;
  };
  const enter = (field: Element): void => {
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    flush();
  };

  test("a comment is the draft's last line, its chip first; comments stack in order", () => {
    const page = application();
    page.innerHTML = "<p>A</p><p>B</p>";
    const store = chatComposerStore();
    const root = chat("a", controller("draft-comment"));
    const input = root.querySelector<HTMLElement>("[data-conversation-input]")!;
    typeInto(input, "Please fix these:");
    placeCaret(input, 0);
    selectButton(root).click();
    flush();
    for (const [index, paragraph] of [...page.querySelectorAll("p")].entries()) {
      paragraph.click();
      flush();
      expect(actions()).toEqual(["Attach", "Comment"]);
      expect(store.get("draft-comment").picks ?? []).toHaveLength(index);
      choose("comment-element");
      enter(write(`note ${String(index)}`));
      expect(popover()).toBeNull();
    }
    expect(store.get("draft-comment").text).toBe("Please fix these:\n\uFFFC note 0\n\uFFFC note 1");
    expect(selecting(root)).toBe(true);
  });

  test("a comment being written is kept: another element, a press outside and an empty Enter change nothing; Esc closes it before selecting ends", () => {
    const page = application();
    page.innerHTML = "<p>A</p><p>B</p>";
    const [first, second] = [...page.querySelectorAll("p")];
    const root = chat("a", controller("draft-written"));
    const key = (name: string, target: Element = document.body): void => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
      );
      flush();
    };
    selectButton(root).click();
    flush();
    first!.click();
    flush();
    choose("comment-element");
    enter(popover()!.querySelector("textarea")!);
    expect(popover()).not.toBeNull();
    write("half");
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    second!.click();
    flush();
    const field = popover()!.querySelector("textarea")!;
    expect(field.value).toBe("half");
    expect(popover()!.querySelector("[role='alert']")?.textContent).toBe(
      "Add or cancel the comment first.",
    );
    key("Escape", field);
    expect([popover(), selecting(root)]).toEqual([null, true]);
    // The written text no longer holds the popover's place.
    second!.click();
    flush();
    expect(actions()).toEqual(["Attach", "Comment"]);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    flush();
    expect([popover(), selecting(root)]).toEqual([null, true]);
    key("Escape");
    expect(selecting(root)).toBe(false);
    expect(chatComposerStore().get("draft-written").picks).toBeUndefined();
  });

  test("Esc elsewhere leaves a written comment; direct picking, another chat's popover, another conversation and unmounting put it in its draft", () => {
    const page = application();
    page.innerHTML = "<p>A</p><p>B</p>";
    const [first, second] = [...page.querySelectorAll("p")];
    const store = chatComposerStore();
    const [key, setKey] = createSignal("draft-k1", { ownedWrite: true });
    const [shown, setShown] = createSignal(true, { ownedWrite: true });
    let model: ReturnType<typeof useChat>["picks"] | undefined;
    const Model = () => {
      model = useChat("test").picks;
      return null;
    };
    const host = mount(() => (
      <Show when={shown()}>
        <section data-chat="">
          <ChatProvider
            controller={controller("a", { draftKey: key, conversationId: () => key() })}
          >
            <ChatComposer />
            <ChatPicks />
            <Model />
          </ChatProvider>
        </section>
      </Show>
    ));
    const other = chat("b", controller("draft-other"));
    const comment = (root: Element, element: Element, text: string): void => {
      if (!selecting(root)) selectButton(root).click();
      flush();
      (element as HTMLElement).click();
      flush();
      choose("comment-element");
      write(text);
    };
    const text = (name: string): string => store.get(name).text;
    comment(host, first!, "one");
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flush();
    expect(popover()!.querySelector("textarea")!.value).toBe("one");
    expect(selecting(host)).toBe(false);
    model!.selectOne();
    flush();
    expect([popover(), text("draft-k1")]).toEqual([null, "\uFFFC one"]);
    selectButton(host).click();
    flush();

    comment(host, second!, "two");
    comment(other, first!, "theirs");
    expect(document.querySelectorAll("[data-conversation-pick-popover]")).toHaveLength(1);
    expect(text("draft-k1")).toBe("\uFFFC one\n\uFFFC two");
    choose("add-comment");
    expect(text("draft-other")).toBe("\uFFFC theirs");

    // The draft moves to its new conversation: the comment stays open and follows it.
    store.update("draft-k1", () => ({ text: "kept", pending: [], failed: [] }));
    flush();
    comment(host, first!, "three");
    store.move("draft-k1", "draft-k2");
    setKey("draft-k2");
    flush();
    expect(popover()!.querySelector("textarea")!.value).toBe("three");
    expect(selecting(host)).toBe(true);
    choose("add-comment");
    expect(text("draft-k2")).toBe("kept\n\uFFFC three");

    comment(host, second!, "four");
    setKey("draft-k3");
    flush();
    expect([popover(), text("draft-k3")]).toEqual([null, ""]);
    expect(text("draft-k2")).toBe("kept\n\uFFFC three\n\uFFFC four");

    comment(host, first!, "five");
    setShown(false);
    flush();
    expect([popover(), text("draft-k3")]).toEqual([null, "\uFFFC five"]);
  });

  test("a comment never attaches an element attached meanwhile, and an element attached after a comment starts its own line", () => {
    const page = application();
    page.innerHTML = "<p>A</p><p>B</p>";
    const [first, second] = [...page.querySelectorAll("p")];
    const store = chatComposerStore();
    const root = chat("a", controller("draft-twice"));
    selectButton(root).click();
    flush();
    first!.click();
    flush();
    choose("comment-element");
    write("note");
    const held = captureElementContext(document, new URL(location.href), true, first!)!;
    store.update("draft-twice", (draft) => withDraftPicks({ ...draft, text: "\uFFFC " }, [held]));
    flush();
    choose("add-comment");
    expect(store.get("draft-twice").picks).toHaveLength(1);
    expect(popover()!.querySelector("textarea")!.value).toBe("note");
    expect(popover()!.querySelector("[role='alert']")?.textContent).toBe(
      "This element is already attached.",
    );
    store.update("draft-twice", () => ({ text: "", pending: [], failed: [] }));
    flush();
    choose("add-comment");
    attach(second!);
    expect(store.get("draft-twice").text).toBe("\uFFFC note\n\uFFFC ");
  });

  test("a comment put in the draft keeps its own line and its text: beside a direct pick, at the limit, attached meanwhile, and before a next Attach", () => {
    const page = application();
    page.innerHTML = Array.from({ length: 10 }, (_, at) => `<p>${String(at)}</p>`).join("");
    const elements = [...page.querySelectorAll("p")];
    const store = chatComposerStore();
    const captured = (at: number) =>
      captureElementContext(document, new URL(location.href), true, elements[at]!)!;
    let model: ReturnType<typeof useChat>["picks"] | undefined;
    const Model = () => {
      model = useChat("test").picks;
      return null;
    };
    const host = mount(() => (
      <section data-chat="">
        <ChatProvider controller={controller("draft-lines")}>
          <ChatComposer />
          <ChatPicks />
          <Model />
        </ChatProvider>
      </section>
    ));
    const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    const text = (): string => store.get("draft-lines").text;
    const start = (draft: string, picks: Parameters<typeof withDraftPicks>[1] = []): void => {
      if (selecting(host)) selectButton(host).click();
      flush();
      store.update("draft-lines", () =>
        withDraftPicks({ text: draft, pending: [], failed: [] }, picks),
      );
      flush();
      input.focus();
      placeCaret(input, draft.length);
      input.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
    };
    const comment = (at: number, value: string): void => {
      selectButton(host).click();
      flush();
      elements[at]!.click();
      flush();
      choose("comment-element");
      write(value);
    };
    for (const [draft, after] of [
      ["see ", "see \uFFFC \n\uFFFC cmt"],
      ["", "\uFFFC \n\uFFFC cmt"],
    ] as const) {
      start(draft);
      comment(0, "cmt");
      model!.selectOne();
      flush();
      elements[1]!.click();
      flush();
      expect(text()).toBe(after);
      expect(store.get("draft-lines").picks?.map((pick) => pick.kind)).toHaveLength(2);
    }
    // Another composer of the draft filled the limit, or attached the element.
    start("");
    comment(8, "eighth");
    const full = Array.from({ length: 8 }, (_, at) => captured(at));
    store.update("draft-lines", (draft) =>
      withDraftPicks({ ...draft, text: full.map(() => "\uFFFC").join(" ") }, full),
    );
    flush();
    model!.selectOne(store.get("draft-lines").picks![0]);
    flush();
    expect(text()).toMatch(/\neighth$/u);
    expect(store.get("draft-lines").picks).toHaveLength(8);
    start("");
    comment(0, "again");
    store.update("draft-lines", (draft) =>
      withDraftPicks({ ...draft, text: "\uFFFC " }, [captured(0)]),
    );
    flush();
    model!.selectOne();
    flush();
    expect(text()).toMatch(/\nagain$/u);
    expect(store.get("draft-lines").picks).toHaveLength(1);
    // Cancelled after the draft changed, the caret keeps its place in the text.
    start("draft one");
    comment(2, "gone");
    store.update("draft-lines", (draft) => ({ ...draft, text: "draft one more" }));
    flush();
    popover()!
      .querySelector("textarea")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flush();
    expect(document.activeElement).toBe(input);
    expect(selectionOffsets(input)?.focus).toBe(9);
  });

  test("Edit shows where the chat can edit: it closes the popover, ends selecting, held too, and hands over the element", () => {
    const page = application();
    const paragraph = page.querySelector("p")!;
    const edited = vi.fn();
    const key = "draft-edit";
    const root = chat("a", controller(key, { editElement: edited }));
    selectButton(root).click();
    flush();
    paragraph.click();
    flush();
    expect(actions()).toEqual(["Attach", "Comment", "Edit"]);
    choose("edit-element");
    expect(popover()).toBeNull();
    expect(selecting(root)).toBe(false);
    expect(edited).toHaveBeenCalledExactlyOnceWith(paragraph);
    expect(chatComposerStore().get(key).picks ?? []).toEqual([]);
    // Ctrl held, over an attached element.
    selectButton(root).click();
    flush();
    attach(paragraph);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Control", bubbles: true }));
    flush();
    expect(selecting(root)).toBe(true);
    paragraph.click();
    flush();
    expect(actions()).toEqual(["Remove", "Edit"]);
    choose("edit-element");
    expect(selecting(root)).toBe(false);
    expect(edited).toHaveBeenCalledTimes(2);
    expect(chatComposerStore().get(key).picks).toHaveLength(1);
  });

  test("two composers of one draft: the other's comment lands before the popover's actions are chosen", () => {
    const page = application();
    const a = chat("a", controller("draft-shared"));
    const b = chat("b", controller("draft-shared"));
    for (const root of [a, b]) {
      selectButton(root).click();
      flush();
      page.querySelector("p")!.click();
      flush();
      if (root === a) {
        choose("comment-element");
        write("mine");
      }
    }
    expect(chatComposerStore().get("draft-shared").text).toBe("\uFFFC mine");
    expect(actions()).toEqual(["Remove"]);
  });

  test("an Attach whose caret stood at the draft's end before a comment landed keeps off the comment's line", () => {
    const page = application();
    page.innerHTML = "<p>A</p><p>B</p><p>C</p>";
    const [first, second, third] = [...page.querySelectorAll("p")];
    for (const [key, draft, comments, after] of [
      ["draft-caret-text", "see ", [first!], "see \uFFFC \n\uFFFC cmt"],
      ["draft-caret-empty", "", [first!], "\uFFFC \n\uFFFC cmt"],
      ["draft-caret-two", "", [first!, third!], "\uFFFC \n\uFFFC cmt\n\uFFFC cmt"],
    ] as const) {
      // Two composers of one draft: one adds the comment, the other's caret stays where it was.
      const a = chat("a", controller(key));
      const b = chat("b", controller(key));
      chatComposerStore().update(key, () => ({ text: draft, pending: [], failed: [] }));
      flush();
      const input = b.querySelector<HTMLElement>("[data-conversation-input]")!;
      input.focus();
      placeCaret(input, draft.length);
      input.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
      selectButton(a).click();
      flush();
      for (const element of comments) {
        element.click();
        flush();
        choose("comment-element");
        write("cmt");
        choose("add-comment");
      }
      selectButton(b).click();
      flush();
      attach(second!);
      expect(chatComposerStore().get(key).text).toBe(after);
    }
  });

  test("releasing Ctrl keeps it open; its presses and focus never reach the application's document listeners", () => {
    const page = application();
    const root = chat("a", controller("draft-release"));
    const seen = vi.fn();
    for (const type of ["pointerdown", "focusin"]) document.addEventListener(type, seen, true);
    cleanup.push(() => {
      for (const type of ["pointerdown", "focusin"]) document.removeEventListener(type, seen, true);
    });
    focusComposer(root);
    seen.mockClear();
    ctrl("keydown");
    page.querySelector("p")!.click();
    flush();
    ctrl("keyup");
    expect(selecting(root)).toBe(false);
    const button = popover()!.querySelector("button")!;
    for (const type of ["pointerdown", "focusin"])
      button.dispatchEvent(new Event(type, { bubbles: true }));
    expect(seen).not.toHaveBeenCalled();
    choose("attach-element");
    expect(chatComposerStore().get("draft-release").picks).toHaveLength(1);
  });

  test("it stands below the element, above it where Helm or the viewport's end is, inside the viewport", () => {
    const size = { width: 100, height: 40 };
    const view = { width: 400, height: 300 };
    const box = (left: number, top: number, right: number, bottom: number) => ({
      left,
      top,
      right,
      bottom,
    });
    expect(popoverPlace(box(20, 50, 80, 70), size, view, [])).toEqual({ left: 20, top: 76 });
    expect(popoverPlace(box(380, 270, 400, 290), size, view, [])).toEqual({ left: 294, top: 224 });
    expect(popoverPlace(box(20, 100, 80, 120), size, view, [box(0, 130, 400, 300)])).toEqual({
      left: 20,
      top: 54,
    });
    expect(popoverPlace(box(0, 0, 400, 300), size, view, [])).toEqual({ left: 6, top: 254 });
  });
});

describe("unavailable page context", () => {
  test("without a running application both parts are disabled with the reason, and a send carries none", async () => {
    const submit = vi.fn<ChatController["submit"]>(async () => ({ ok: true, queued: false }));
    const host = mount(() => (
      <ChatProvider controller={controller("draft-a", { submit })}>
        <ChatComposer />
        <ChatPicks />
        <ChatPageContext />
      </ChatProvider>
    ));
    expect(selectButton(host).disabled).toBe(true);
    expect(host.querySelector("[data-conversation-picks-reason]")?.textContent).toBe(
      NO_APPLICATION_REASON,
    );
    expect(host.querySelector("[data-conversation-page-context-reason]")?.textContent).toBe(
      NO_APPLICATION_REASON,
    );
    expect(
      host.querySelector<HTMLInputElement>("[data-conversation-page-context] input")!.disabled,
    ).toBe(true);
    chatComposerStore().update("draft-a", (draft) => ({ ...draft, text: "hello" }));
    flush();
    host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
    await settled(() => expect(submit).toHaveBeenCalledOnce());
    expect(submit.mock.calls[0]![0]).not.toHaveProperty("pageContext");
  });

  test("a chat whose first send generates its program says it has no conversation yet; a standalone controller offers no pick and says its reason at the switch", () => {
    application();
    const program = mount(() => (
      <ChatProvider controller={controller("draft-a", { conversationId: () => null })}>
        <ChatPicks />
        <ChatPageContext />
      </ChatProvider>
    ));
    expect(program.querySelector("[data-conversation-picks-reason]")?.textContent).toBe(
      NO_CONVERSATION_REASON,
    );
    const standalone = mount(() => (
      <ChatProvider controller={controller("draft-b", { pageUnavailable: "Not on this page" })}>
        <ChatPicks />
        <ChatPageContext />
        <ChatAppUse />
      </ChatProvider>
    ));
    expect(standalone.querySelector("[data-conversation-action='select-element']")).toBeNull();
    expect(standalone.querySelector("[data-conversation-picks-reason]")).toBeNull();
    expect(standalone.querySelector("[data-conversation-page-context-reason]")?.textContent).toBe(
      "Not on this page",
    );
    // No app to use there: the app-use switch shows off and disabled with the same reason.
    const appUse = standalone.querySelector<HTMLInputElement>("[data-conversation-app-use] input")!;
    expect([appUse.checked, appUse.disabled]).toEqual([false, true]);
    expect(standalone.querySelector("[data-conversation-app-use-reason]")?.textContent).toBe(
      "Not on this page",
    );
  });

  test("a host view update that keeps the conversation reads no page again; losing or regaining one does", () => {
    application();
    // Helm's binding: `conversationId` reads a view replaced on every state update (each streamed delta).
    const [view, setView] = createSignal<{ readonly id: string | null; readonly at: number }>({
      id: "c-1",
      at: 0,
    });
    const host = mount(() => (
      <ChatProvider controller={controller("draft-a", { conversationId: () => view().id })}>
        <ChatPicks />
      </ChatProvider>
    ));
    expect(selectButton(host).disabled).toBe(false);
    const query = vi.spyOn(document, "querySelector");
    const pageReads = (): number =>
      query.mock.calls.filter(([selector]) => selector === "[data-project-application]").length;
    setView({ id: "c-1", at: 1 });
    flush();
    expect(pageReads()).toBe(0);
    // Warm = cold: a real change shows what a fresh mount shows.
    setView({ id: null, at: 2 });
    flush();
    expect(host.querySelector("[data-conversation-picks-reason]")?.textContent).toBe(
      NO_CONVERSATION_REASON,
    );
    setView({ id: "c-2", at: 3 });
    flush();
    expect(pageReads()).toBeGreaterThan(0);
    expect(selectButton(host).disabled).toBe(false);
    expect(host.querySelector("[data-conversation-picks-reason]")).toBeNull();
  });

  test("a message says the agent cannot use the app only while a mounted app-use switch is off", async () => {
    const submit = vi.fn<ChatController["submit"]>(async () => ({ ok: true, queued: false }));
    const [shown, setShown] = createSignal(true);
    const host = mount(() => (
      <ChatProvider controller={controller("draft-a", { submit })}>
        <ChatComposer />
        <Show when={shown()}>
          <ChatAppUse />
        </Show>
      </ChatProvider>
    ));
    const store = chatComposerStore();
    const send = async (text: string): Promise<Parameters<ChatController["submit"]>[0]> => {
      const count = submit.mock.calls.length;
      store.update("draft-a", (draft) => ({ ...draft, text }));
      flush();
      host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
      await settled(() => expect(submit).toHaveBeenCalledTimes(count + 1));
      return submit.mock.calls.at(-1)![0];
    };
    expect(await send("on by default")).not.toHaveProperty("appUse");
    host.querySelector<HTMLInputElement>("[data-conversation-app-use] input")!.click();
    flush();
    expect(store.get("draft-a").appUse).toBe(false);
    expect(await send("switched off")).toMatchObject({ text: "switched off", appUse: false });
    // Without the switch the chat has the default, though the draft keeps the setting.
    setShown(false);
    flush();
    expect(await send("no switch")).not.toHaveProperty("appUse");
    expect(store.get("draft-a").appUse).toBe(false);
  });

  test("with runtime tracking off, a pick has its source unavailable and the switch sends the route and title", async () => {
    const tracking = slot[PAGE];
    delete slot[PAGE];
    documentPageObservationOff();
    try {
      const page = application();
      const submit = vi.fn<ChatController["submit"]>(async () => ({ ok: true, queued: false }));
      const host = mount(() => (
        <ChatProvider controller={controller("draft-a", { submit })}>
          <ChatComposer />
          <ChatPicks />
          <ChatPageContext />
        </ChatProvider>
      ));
      expect(selectButton(host).disabled).toBe(false);
      expect(host.querySelector("[data-conversation-picks-reason]")).toBeNull();
      expect(
        host.querySelector<HTMLInputElement>("[data-conversation-page-context] input")!.disabled,
      ).toBe(false);
      expect(host.querySelector("[data-conversation-page-context-reason]")?.textContent).toBe(
        "Tracking is off: route and title only.",
      );
      selectButton(host).click();
      flush();
      attach(page.querySelector("p")!);
      flush();
      await settled(() =>
        expect(host.querySelectorAll("[data-conversation-pick]")).toHaveLength(1),
      );
      expect(host.querySelector("[data-conversation-pick-detail]")?.textContent).toContain(
        "Source unavailable (tracking-off)",
      );
      chatComposerStore().update("draft-a", (draft) => ({ ...draft, text: "hello" }));
      flush();
      host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
      await settled(() => expect(submit).toHaveBeenCalledOnce());
      const sent = submit.mock.calls[0]![0].pageContext!;
      expect(sent).toMatchObject({ tracking: false, elements: [] });
      expect(sent.selections.map((row) => [row.text, row.resolution])).toEqual([
        ["Orders", { kind: "unavailable", reason: "tracking-off" }],
      ]);
    } finally {
      slot[PAGE] = tracking;
      delete slot[PAGE_OFF];
    }
  });

  test("the parts follow the application: enabled once its image installs after the chat mounted, disabled once it stops", async () => {
    const tracking = slot[PAGE];
    delete slot[PAGE];
    try {
      const page = application();
      page.removeAttribute("data-project-version");
      const host = mount(() => (
        <ChatProvider controller={controller("draft-a")}>
          <ChatComposer />
          <ChatPicks />
          <ChatPageContext />
        </ChatProvider>
      ));
      const toggle = (): HTMLInputElement =>
        host.querySelector<HTMLInputElement>("[data-conversation-page-context] input")!;
      expect(selectButton(host).disabled).toBe(true);
      expect(toggle().disabled).toBe(true);
      // The image installs its observation; the shell then marks the mount with the running version.
      slot[PAGE] = tracking;
      page.setAttribute("data-project-version", "version-1");
      await settled(() => expect(selectButton(host).disabled).toBe(false));
      expect(toggle().disabled).toBe(false);
      expect(host.querySelector("[data-conversation-picks-reason]")).toBeNull();
      page.removeAttribute("data-project-version");
      await settled(() => expect(selectButton(host).disabled).toBe(true));
      expect(host.querySelector("[data-conversation-picks-reason]")?.textContent).toBe(
        NO_APPLICATION_REASON,
      );
    } finally {
      slot[PAGE] = tracking;
    }
  });
});

describe("<Chat> page context", () => {
  test("an application chat's send carries the page while its switch is on and none once off; <Chat> shows the picks", async () => {
    const page = application("Open tasks");
    document.title = "Tasks";
    const conversation = await opened(new FakeFeed("chat-1"));
    server.reply((request) => ({
      status: 200,
      body: { id: request.id, ok: true, command: request.command.type, data: { queued: false } },
    }));
    // The chat sits inside the application's mount: it is never captured as page content.
    const host = mountIn(page, () => <Chat conversation={conversation} />);
    await settled(() =>
      expect(host.querySelector("[data-chat] [data-conversation-input]")).not.toBeNull(),
    );
    expect(selectButton(host).disabled).toBe(false);
    const send = async (text: string, count: number): Promise<Record<string, unknown>> => {
      const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
      typeInto(input, text);
      host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
      await settled(() => expect(server.commands).toHaveLength(count));
      await settled(() => expect(chatComposerStore().get("chat-1").pending).toEqual([]));
      return server.commands.at(-1)!.request.command as Record<string, unknown>;
    };
    const first = await send("rename this", 1);
    expect(first).toMatchObject({
      type: "send",
      message: "rename this",
      whileRunning: "steer",
      pageContext: { title: "Tasks", tracking: true },
    });
    const texts = (first.pageContext as { elements: { text: string }[] }).elements.map(
      (row) => row.text,
    );
    expect(texts).toContain("Open tasks");
    expect(
      texts.filter(
        (text) => text.includes("Include page context") || text.includes("Selected elements"),
      ),
    ).toEqual([]);

    const toggle = (await openMessageSettings(host))();
    expect(toggle.checked).toBe(true);
    toggle.click();
    flush();
    await settled(() => expect(chatComposerStore().get("chat-1").includePageContext).toBe(false));
    expect(await send("and this", 2)).toEqual({
      type: "send",
      message: "and this",
      whileRunning: "steer",
    });
  });

  test("a send whose switch showed on refuses once the page became unavailable; the switch then says why and a retry sends without it", async () => {
    const page = application("Open tasks");
    const conversation = await opened(new FakeFeed("chat-1"));
    server.reply((request) => ({
      status: 200,
      body: { id: request.id, ok: true, command: request.command.type, data: { queued: false } },
    }));
    const host = mount(() => <Chat conversation={conversation} />);
    await settled(() => expect(host.querySelector("[data-conversation-input]")).not.toBeNull());
    const toggle = await openMessageSettings(host);
    expect(toggle().checked).toBe(true);
    const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    typeInto(input, "rename this");
    // The application stops as the user sends, before the switch could show it.
    page.removeAttribute("data-project-version");
    host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
    flush();
    expect(host.textContent).toContain(
      `Page context is unavailable (${NO_APPLICATION_REASON}). Retry, or turn off Include page context.`,
    );
    expect(chatComposerStore().get("chat-1").text).toBe("rename this");
    await settled(() => expect(toggle().disabled).toBe(true));
    expect(server.commands).toHaveLength(0);
    host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
    await settled(() => expect(server.commands).toHaveLength(1));
    expect(server.commands[0]!.request.command).toEqual({
      type: "send",
      message: "rename this",
      whileRunning: "steer",
    });
  });
});

describe("<CompactChat> page context", () => {
  test("sends no page context and refuses a draft holding chips another view left, never dropping them", async () => {
    const page = application("Open tasks");
    const conversation = await opened(new FakeFeed("chat-1"));
    server.reply((request) => ({
      status: 200,
      body: { id: request.id, ok: true, command: request.command.type, data: { queued: false } },
    }));
    const pick = captureElementContext(
      document,
      new URL(location.href),
      true,
      page.querySelector("p")!,
    )!;
    const store = chatComposerStore();
    store.update("chat-1", (draft) => withDraftPicks({ ...draft, text: "\uFFFC" }, [pick]));
    const host = mount(() => <CompactChat conversation={conversation} />);
    await settled(() => expect(host.querySelector("[data-conversation-input]")).not.toBeNull());
    const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    await settled(() => expect(input.querySelectorAll("[data-conversation-pick]")).toHaveLength(1));
    typeInto(input, "hello");
    const send = () =>
      host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
    send();
    await settled(() =>
      expect(host.querySelector("[data-conversation-error='send']")?.textContent).toBe(
        "This composer does not send references. Remove them to send, or send from the chat that shows them.",
      ),
    );
    expect(server.commands).toHaveLength(0);
    expect(store.get("chat-1")).toMatchObject({ text: "\uFFFChello", picks: [pick] });
    // The chip's remove button closes up the spaces around it, as removing it from the draft does.
    typeInto(input, " hello ");
    input.prepend(document.createTextNode("say "));
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    expect(store.get("chat-1").text).toBe("say \uFFFC hello ");
    input.querySelector<HTMLButtonElement>("[data-conversation-action='remove-chip']")!.click();
    flush();
    expect(store.get("chat-1")).toMatchObject({ text: "say hello " });
    store.update("chat-1", (draft) => withDraftPicks({ ...draft, text: "\uFFFChello" }, [pick]));
    flush();
    // Removed, the text goes alone and without page context.
    input.querySelector<HTMLButtonElement>("[data-conversation-action='remove-chip']")!.click();
    flush();
    expect(store.get("chat-1").picks).toBeUndefined();
    send();
    await settled(() => expect(server.commands).toHaveLength(1));
    expect(server.commands[0]!.request.command).toEqual({ type: "send", message: "hello" });
  });
});

describe("a chip", () => {
  test("its remove and select-again buttons are not tab stops inside the textbox", () => {
    const page = application();
    const pick = captureElementContext(
      document,
      new URL("http://localhost/"),
      true,
      page.querySelector("p")!,
    )!;
    const actions = { remove: () => undefined, reselect: () => undefined };
    const chip = createChip(document, pick, actions, {
      state: "stale",
      owner: null,
      reselectDisabled: false,
    });
    const buttons = [...chip.querySelectorAll("button")];
    expect(buttons.map((button) => button.getAttribute("data-conversation-action"))).toEqual([
      "remove-chip",
      "reselect-element",
    ]);
    expect(buttons.map((button) => button.tabIndex)).toEqual([-1, -1]);
  });
});

describe("a program chat's picks", () => {
  test("a message with picks sent as the mount resets to no program is refused back with them (KST_PAGE_SELECTION_STALE), never generating", async () => {
    const page = application("Open tasks");
    server.replyCreate((_id, request) => ({
      status: 200,
      body: {
        ok: true,
        conversationId: request.kind === "program" ? `chat-of-${request.programId}` : "chat-1",
      },
    }));
    let programId: string | null = "a";
    const generate = vi.fn(async () => ({ ok: true as const, programId: "b", runId: RUN }));
    const conversation = implementation().programConversation({
      programId: () => programId,
      onProgramChange: () => () => {},
      generate,
    });
    cleanup.push(() => conversation.close());
    const host = mount(() => <Chat conversation={conversation} />);
    await settled(() => expect(server.subscribed()).toContain("chat-of-a"));
    await settled(() => expect(selectButton(host).disabled).toBe(false));
    selectButton(host).click();
    flush();
    attach(page.querySelector("p")!);
    flush();
    await settled(() => expect(host.querySelectorAll("[data-conversation-pick]")).toHaveLength(1));
    const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    typeInto(input, "rename this");
    // The mount was reset; its change is not reported yet, so the send still prepares for program a.
    programId = null;
    host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
    await settled(() => expect(host.textContent).toContain("KST_PAGE_SELECTION_STALE"));
    expect(generate).not.toHaveBeenCalled();
    await settled(() =>
      expect(chatComposerStore().get("chat-of-a")).toMatchObject({
        text: "\uFFFCrename this",
        pending: [],
      }),
    );
    expect(chatComposerStore().get("chat-of-a").picks).toHaveLength(1);
  });
});

describe("application node picks", () => {
  const nodes = [
    { id: "route:/customers", kind: "route", name: "Customers" },
    { id: "decl:routes/customers#CustomerList", kind: "component", name: "CustomerList" },
  ];
  const send = (host: Element): void => {
    host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
  };

  test("a draft takes each node once, up to the cap, and drops a stored node pick that is malformed", () => {
    const draft = withNodePicks(
      withNodePicks(chatComposerStore().get("nodes-draft"), nodes.map(nodePick)).draft,
      [nodePick(nodes[0]!)],
    );
    expect(draft.skipped).toBe(0);
    expect(draft.draft.picks).toEqual([
      { kind: "node", id: "route:/customers", nodeKind: "route", name: "Customers" },
      {
        kind: "node",
        id: "decl:routes/customers#CustomerList",
        nodeKind: "component",
        name: "CustomerList",
      },
    ]);
    const many = Array.from({ length: NODE_PICKS_MAX + 3 }, (_, index) =>
      nodePick({
        id: `collection:c${String(index)}`,
        kind: "collection",
        name: `C${String(index)}`,
      }),
    );
    const full = withNodePicks(draft.draft, many);
    expect(full.draft.picks).toHaveLength(NODE_PICKS_MAX);
    // Two nodes held; room for NODE_PICKS_MAX - 2 of the NODE_PICKS_MAX + 3 offered.
    expect(full.skipped).toBe(5);
    const long = nodePick({ id: "route:/x", kind: "route", name: "n".repeat(1000) });
    expect(long.name).toHaveLength(256);
    const stored = ownChatPicks([
      long,
      { kind: "node", id: "", nodeKind: "route", name: "x" },
      { kind: "node", id: "a", nodeKind: "route" },
      { kind: "node", id: "a", nodeKind: "route", name: "x".repeat(257) },
    ]);
    expect(stored).toEqual([long]);
  });

  test("the application root, an over-long id or kind and nodes past the cap are skipped and counted", () => {
    const base = chatComposerStore().get("skip-draft");
    const odd = [
      nodePick({ id: "app", kind: "area", name: "App" }),
      nodePick({ id: "x".repeat(600), kind: "route", name: "long id" }),
      nodePick({ id: "route:/ok", kind: "k".repeat(65), name: "long kind" }),
      nodePick({ id: "route:/ok", kind: "route", name: "OK" }),
    ];
    const added = withNodePicks(base, odd);
    expect(added.skipped).toBe(3);
    expect(added.draft.picks).toEqual([
      { kind: "node", id: "route:/ok", nodeKind: "route", name: "OK" },
    ]);
  });

  test("a failed send restores its text and nodes after chips added meanwhile, each node once", async () => {
    let fail!: () => void;
    const gate = new Promise<void>((resolve) => {
      fail = resolve;
    });
    const submit = vi.fn<ChatController["submit"]>(async () => {
      await gate;
      throw new Error("down");
    });
    const host = mount(() => (
      <ChatProvider controller={controller("draft-r", { submit })}>
        <ChatComposer />
        <ChatPicks />
      </ChatProvider>
    ));
    const store = chatComposerStore();
    store.update(
      "draft-r",
      (draft) => withNodePicks({ ...draft, text: "rename these" }, nodes.map(nodePick)).draft,
    );
    flush();
    send(host);
    await settled(() => expect(submit).toHaveBeenCalledOnce());
    // While it is in flight the person picks the first node again and another one.
    const extra = nodePick({ id: "collection:orders", kind: "collection", name: "orders" });
    store.update("draft-r", (draft) => withNodePicks(draft, [nodePick(nodes[0]!), extra]).draft);
    fail();
    // The draft holds chips but no typed text: the refused message returns to the input after them.
    await settled(() => expect(store.get("draft-r").pending).toEqual([]));
    expect(store.get("draft-r").failed).toEqual([]);
    const restored = store.get("draft-r");
    const ids = (restored.picks ?? []).flatMap((pick) => (pick.kind === "node" ? [pick.id] : []));
    expect(restored.text).toBe("\uFFFC \uFFFC \nrename these \uFFFC ");
    expect(ids).toEqual([
      "route:/customers",
      "collection:orders",
      "decl:routes/customers#CustomerList",
    ]);
    expect(ids).toHaveLength(3);
    expect(new Set(ids)).toEqual(
      new Set(["route:/customers", "collection:orders", "decl:routes/customers#CustomerList"]),
    );
  });

  test("a chat that carries them shows a chip by name and sends {id, kind, name} and a reference each, without a page or the space after the final chip; the picks leave the draft", async () => {
    const submit = vi.fn<ChatController["submit"]>(async () => ({ ok: true, queued: false }));
    const host = mount(() => (
      <ChatProvider controller={controller("draft-n", { submit })}>
        <ChatComposer />
        <ChatPicks />
      </ChatProvider>
    ));
    const store = chatComposerStore();
    store.update(
      "draft-n",
      (draft) => withNodePicks({ ...draft, text: "rename these" }, nodes.map(nodePick)).draft,
    );
    flush();
    const chips = [...host.querySelectorAll("[data-conversation-pick]")];
    expect(chips.map((chip) => chip.getAttribute("data-conversation-pick-node"))).toEqual(
      nodes.map((node) => node.id),
    );
    // A chip reads as its kind and name, in its text (a role-less element takes no label): a
    // route chip names its path, another node its name.
    const read = (chip: Element): string => {
      const copy = chip.cloneNode(true) as Element;
      for (const hidden of copy.querySelectorAll("[role='tooltip'], [aria-hidden='true']"))
        hidden.remove();
      return copy.textContent ?? "";
    };
    expect(chips.map(read)).toEqual(["Route /customers", "Application node CustomerList"]);
    expect(chips.some((chip) => chip.hasAttribute("aria-label"))).toBe(false);
    expect(chips[1]!.querySelector("[data-conversation-pick-detail]")!.textContent).toContain(
      "decl:routes/customers#CustomerList",
    );
    send(host);
    await settled(() => expect(submit).toHaveBeenCalledOnce());
    expect(submit.mock.calls[0]![0]).toMatchObject({
      text: "rename these @customers @CustomerList",
      applicationNodes: nodes,
      references: [
        { kind: "node", spelling: "@customers", node: 0 },
        { kind: "node", spelling: "@CustomerList", node: 1 },
      ],
    });
    expect(submit.mock.calls[0]![0]).not.toHaveProperty("pageContext");
    expect(store.get("draft-n").picks).toBeUndefined();
  });

  test("an application chat's <Chat> sends the node picks in its draft with the message", async () => {
    const conversation = await opened(new FakeFeed("chat-1"));
    server.reply((request) => ({
      status: 200,
      body: { id: request.id, ok: true, command: request.command.type, data: { queued: false } },
    }));
    const store = chatComposerStore();
    store.update(
      "chat-1",
      (draft) => withNodePicks({ ...draft, text: "rename these" }, nodes.map(nodePick)).draft,
    );
    const host = mount(() => <Chat conversation={conversation} />);
    await settled(() =>
      expect(host.querySelectorAll("[data-conversation-pick-node]")).toHaveLength(2),
    );
    send(host);
    await settled(() => expect(server.commands).toHaveLength(1));
    expect(server.commands[0]!.request.command).toMatchObject({
      type: "send",
      message: "rename these @customers @CustomerList",
      applicationNodes: nodes,
      references: [
        { kind: "node", spelling: "@customers", node: 0 },
        { kind: "node", spelling: "@CustomerList", node: 1 },
      ],
    });
    await settled(() => expect(store.get("chat-1").pending).toEqual([]));
    expect(store.get("chat-1").picks).toBeUndefined();
  });

  test("with an element pick, the page context holds the element only and the nodes ride beside it", async () => {
    const page = application("Orders");
    const submit = vi.fn<ChatController["submit"]>(async () => ({ ok: true, queued: false }));
    const host = mount(() => (
      <ChatProvider controller={controller("draft-m", { submit })}>
        <ChatComposer />
        <ChatPicks />
      </ChatProvider>
    ));
    const element = captureElementContext(
      document,
      new URL(location.href),
      true,
      page.querySelector("p")!,
    )!;
    chatComposerStore().update("draft-m", (draft) => {
      const held = withNodePicks({ ...draft, text: "rename" }, nodes.map(nodePick)).draft;
      return { ...withDraftPicks(held, [...held.picks!, element]), text: `${held.text}\uFFFC` };
    });
    flush();
    send(host);
    await settled(() => expect(submit).toHaveBeenCalledOnce());
    const sent = submit.mock.calls[0]![0];
    expect(sent.pageContext!.selections).toHaveLength(1);
    expect(sent.applicationNodes).toEqual(nodes);
    // Each chip's reference indexes its own list: the element the selections, a node the nodes.
    expect(sent.text).toBe("rename @customers @CustomerList @text");
    expect(sent.references).toEqual([
      { kind: "node", spelling: "@customers", node: 0 },
      { kind: "node", spelling: "@CustomerList", node: 1 },
      { kind: "element", spelling: "@text", selection: 0 },
    ]);
  });

  test("a chat with no conversation yet refuses Send and keeps them in the draft", async () => {
    const submit = vi.fn<ChatController["submit"]>(async () => ({ ok: true, queued: false }));
    const host = mount(() => (
      <ChatProvider controller={controller("draft-x", { submit, conversationId: () => null })}>
        <ChatComposer />
        <ChatPicks />
      </ChatProvider>
    ));
    chatComposerStore().update(
      "draft-x",
      (draft) => withNodePicks({ ...draft, text: "rename these" }, nodes.map(nodePick)).draft,
    );
    flush();
    send(host);
    await settled(() => expect(host.textContent).toContain(NO_CONVERSATION_REASON));
    expect(submit).not.toHaveBeenCalled();
    expect(chatComposerStore().get("draft-x").picks).toHaveLength(2);
  });
});

test("picking an item of an open catalog menu neither runs the item nor closes the menu", async () => {
  const ran = vi.fn();
  mount(() => (
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem onSelect={ran}>Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ));
  const item = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>('[role="menuitem"]');
    expect(found).not.toBeNull();
    return found!;
  });
  const press = (): void => {
    for (const type of ["pointerdown", "pointerup"])
      item.dispatchEvent(
        new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0 }),
      );
    item.click();
    flush();
  };
  const select = vi.fn();
  const stop = startElementPicker(document, { select, cancel: vi.fn(), selectable: () => true });
  try {
    press();
    // The menu closes on a timer after an item runs.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(select).toHaveBeenCalledWith(item);
    expect(ran).not.toHaveBeenCalled();
    expect(item.isConnected).toBe(true);
  } finally {
    stop();
  }
  press();
  expect(ran).toHaveBeenCalledOnce();
});
