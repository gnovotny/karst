// @vitest-environment jsdom
// `ChatCardComposer`'s `rest`: the card's wiring of `createCardRest` (whose contract
// `card-rest.test.ts` pins). jsdom has no layout, so the geometry is zero; the cases check that
// `mayRest` follows what the card holds, that a folded card takes no rest, and that the notices
// under the input clear on their Dismiss and on the person's next change of the draft, and that an
// accepted send leaves the focus to a host that rests the card.
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { documentPageObservation } from "@karst/client-runtime/page-observation";

import type { PreparedAttachment } from "../src/chat-attachments";
import type { ChatCardRest, ChatCardRestReport, ChatCardRestState } from "../src/card-rest";
import { ChatCardComposer } from "../src/chat";
import { ChatProvider, useChat, type ChatController } from "../src/chat-controller";
import { createClassifierFormInput } from "../src/classifier-question-form";
import { chatComposerStore, type ChatDraftKey } from "../src/composer-store";
import type { ChatPicksModel } from "../src/picks-model";
import { initialHelmState } from "../src/state";
import { mount, slot, useApplicationConversations } from "./helpers/application-conversations";
import { typeInto } from "./helpers/composer-input";

useApplicationConversations();

// The observers the card starts, which the test fires: jsdom has no ResizeObserver.
const observers: { callback: () => void; live: boolean }[] = [];
// The host's box, which the rest measures from, and every box in it have a layout (jsdom gives none).
beforeEach(() => {
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    new DOMRect(),
  ] as unknown as DOMRectList);
});
afterEach(() => {
  observers.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubResizeObserver(): void {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly entry: { callback: () => void; live: boolean };
      constructor(callback: () => void) {
        this.entry = { callback, live: true };
        observers.push(this.entry);
      }
      observe() {}
      disconnect() {
        this.entry.live = false;
      }
    },
  );
}

/** Fires every live observer, then waits for the card's measuring frame. */
async function resized(): Promise<void> {
  for (const observer of observers) if (observer.live) observer.callback();
  await new Promise((resolve) => requestAnimationFrame(resolve));
  flush();
}

function controller(key: ChatDraftKey, extra: Partial<ChatController> = {}): ChatController {
  return {
    log: () => undefined,
    conversationId: () => null,
    connected: () => false,
    unresolved: () => null,
    state: () => initialHelmState,
    queue: () => initialHelmState.queue,
    closed: () => false,
    draftKey: () => key,
    stoppable: () => false,
    stop: async () => ({ ok: true }),
    command: async (command) => ({
      ok: false,
      failure: { kind: "transport", requestId: null, command: command.type, message: "none" },
    }),
    submit: async () => ({ ok: true, queued: false }),
    classifierInput: createClassifierFormInput(),
    ...extra,
  };
}

const image: PreparedAttachment = {
  kind: "image",
  name: "shot.png",
  image: { type: "image", mimeType: "image/png", data: "" },
  width: 1,
  height: 1,
};

/**
 * A host's rest that records the card's reports, in a state the test sets; its box is the element
 * the test hands `box`.
 */
function host(initial: ChatCardRestState) {
  const [state, setState] = createSignal(initial, { ownedWrite: true });
  const [shown, setShown] = createSignal<HTMLElement | undefined>(undefined, {
    ownedWrite: true,
  });
  const reports: (ChatCardRestReport | null)[] = [];
  const rest: ChatCardRest = { state, box: shown, report: (report) => reports.push(report) };
  const box = (element: HTMLElement): void => {
    setShown(element);
  };
  return { rest, reports, setState, box };
}

/** The card's control row: the row Send sits in. */
const controlRow = (page: HTMLElement): HTMLElement =>
  page
    .querySelector<HTMLElement>("[data-conversation-action='send']")!
    .closest("[class*='z-[1]']")!;

test("a card holding text and an attachment may rest; one showing an error may not", async () => {
  stubResizeObserver();
  const store = chatComposerStore();
  store.update("rest-a", (draft) => ({ ...draft, text: "add a chart", attachments: [image] }));
  const { rest, reports, box } = host("open");
  const [error, setError] = createSignal<string | null>(null, { ownedWrite: true });
  mount(() => (
    <div ref={box}>
      <ChatProvider controller={controller("rest-a")}>
        <ChatCardComposer attachments rest={rest} error={error()} />
      </ChatProvider>
    </div>
  ));
  await resized();
  expect(reports.at(-1)).toEqual({ mayRest: true, shift: 0, band: 0, width: 0 });

  // An error under the input holds it while it shows; once it clears the card may rest again.
  setError("Select element needs a message.");
  flush();
  expect(reports.at(-1)).toEqual({ mayRest: false, shift: 0, band: 0, width: 0 });
  setError(null);
  flush();
  expect(reports.at(-1)).toEqual({ mayRest: true, shift: 0, band: 0, width: 0 });
});

test("a send on its way does not hold the card; one left unconfirmed holds it until it is gone", async () => {
  stubResizeObserver();
  const store = chatComposerStore();
  const record = { id: "rest-b-1", text: "add a chart" };
  store.update("rest-b", (draft) => ({ ...draft, pending: [record] }));
  const { rest, reports, box } = host("open");
  mount(() => (
    <div ref={box}>
      <ChatProvider controller={controller("rest-b")}>
        <ChatCardComposer rest={rest} />
      </ChatProvider>
    </div>
  ));
  await resized();
  // Not on its way from this page: unconfirmed.
  expect(reports.at(-1)).toEqual({ mayRest: false, shift: 0, band: 0, width: 0 });
  store.update("rest-b", (draft) => ({ ...draft, pending: [] }));
  flush();
  expect(reports.at(-1)).toEqual({ mayRest: true, shift: 0, band: 0, width: 0 });
});

test("a dictation's failure notice holds the card", async () => {
  stubResizeObserver();
  // A recognizer that cannot start: the dictation stops at once with its notice.
  class Refusing {
    lang = "";
    continuous = false;
    interimResults = false;
    onstart = null;
    onresult = null;
    onerror = null;
    onend = null;
    start(): void {
      throw new Error("no microphone");
    }
    stop(): void {}
    abort(): void {}
  }
  const { rest, reports, box } = host("open");
  const page = mount(() => (
    <div ref={box}>
      <ChatProvider controller={controller("rest-d")}>
        <ChatCardComposer
          rest={rest}
          dictation={{
            recognition: Refusing,
            intro: { seen: () => true, markSeen: () => undefined },
            onDevice: { on: () => false, set: () => undefined },
          }}
        />
      </ChatProvider>
    </div>
  ));
  await resized();
  expect(reports.at(-1)).toEqual({ mayRest: true, shift: 0, band: 0, width: 0 });
  const fail = async (): Promise<void> => {
    page.querySelector<HTMLElement>("[data-conversation-action='dictate']")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  };
  const notice = (): Element | null => page.querySelector("[data-conversation-dictation-message]");
  await fail();
  expect(notice()).not.toBeNull();
  expect(reports.at(-1)).toEqual({ mayRest: false, shift: 0, band: 0, width: 0 });

  // Its Dismiss clears it, and the card may rest again.
  page
    .querySelector<HTMLElement>("[data-conversation-action='dismiss-dictation-message']")!
    .click();
  flush();
  expect(notice()).toBeNull();
  expect(reports.at(-1)).toEqual({ mayRest: true, shift: 0, band: 0, width: 0 });

  // So does the person's next change of the draft.
  await fail();
  expect(notice()).not.toBeNull();
  typeInto(page.querySelector("[data-conversation-input]")!, "add a chart");
  flush();
  expect(notice()).toBeNull();
  expect(reports.at(-1)).toEqual({ mayRest: true, shift: 0, band: 0, width: 0 });
});

test("the host's error clears through the host on its Dismiss and on the person's next change of the draft", async () => {
  stubResizeObserver();
  const store = chatComposerStore();
  const { rest, reports, box } = host("open");
  const [error, setError] = createSignal<string | null>(null, { ownedWrite: true });
  const dismissed = vi.fn((_by: "dismiss" | "edit") => setError(null));
  const [key, setKey] = createSignal<ChatDraftKey>("rest-h", { ownedWrite: true });
  const page = mount(() => (
    <div ref={box}>
      <ChatProvider controller={{ ...controller("rest-h"), draftKey: key }}>
        <ChatCardComposer attachments rest={rest} error={error()} onDismissError={dismissed} />
      </ChatProvider>
    </div>
  ));
  await resized();
  const shown = (): Element | null => page.querySelector("[data-conversation-error='composer']");
  setError("Not sent: the chat is offline.");
  flush();
  expect(reports.at(-1)).toEqual({ mayRest: false, shift: 0, band: 0, width: 0 });

  // Its Dismiss: the host clears it, and the card may rest again.
  shown()!.querySelector<HTMLElement>("[data-conversation-action='dismiss-error']")!.click();
  flush();
  expect([dismissed.mock.calls.length, shown()]).toEqual([1, null]);
  expect(reports.at(-1)).toEqual({ mayRest: true, shift: 0, band: 0, width: 0 });

  // No edit of the person's: a refused send's message back in the input in the update its error
  // shows in, another chat's draft showing, and this one showing again.
  setError("Not sent: the chat is offline.");
  store.update("rest-h", (draft) => ({ ...draft, text: "add a chart" }));
  flush();
  setKey("rest-i");
  flush();
  setKey("rest-h");
  flush();
  expect(dismissed).toHaveBeenCalledTimes(1);
  expect(shown()).not.toBeNull();

  // Typing clears it.
  typeInto(page.querySelector("[data-conversation-input]")!, "add a chart please");
  flush();
  expect([dismissed.mock.calls.length, shown()]).toEqual([2, null]);
  expect(reports.at(-1)).toEqual({ mayRest: true, shift: 0, band: 0, width: 0 });

  // An attachment added, then removed, clears it each time.
  setError("Not sent: the chat is offline.");
  flush();
  store.update("rest-h", (draft) => ({ ...draft, attachments: [image] }));
  flush();
  expect(dismissed).toHaveBeenCalledTimes(3);
  setError("Not sent: the chat is offline.");
  flush();
  page.querySelector<HTMLElement>("[data-conversation-action='remove-attachment']")!.click();
  flush();
  expect(dismissed).toHaveBeenCalledTimes(4);
  // Dismiss clears the error shown; an edit, every error the line could show.
  expect(dismissed.mock.calls.map(([by]) => by)).toEqual(["dismiss", "edit", "edit", "edit"]);
  expect(shown()).toBeNull();
});

test("a selection the person started holds the card until the pick lands or Escape cancels it; Ctrl held does not", async () => {
  stubResizeObserver();
  // A running application: the page offers elements to pick.
  documentPageObservation(true);
  const main = document.createElement("main");
  main.setAttribute("data-project-application", "");
  main.setAttribute("data-project-version", "version-1");
  main.innerHTML = "<p>Orders</p>";
  document.body.prepend(main);
  try {
    const { rest, reports, box } = host("open");
    let picks: ChatPicksModel | undefined;
    const Probe = () => {
      picks = useChat("Probe").picks;
      return null;
    };
    const page = mount(() => (
      <div ref={box}>
        <ChatProvider controller={controller("rest-s", { conversationId: () => "rest-s" })}>
          <ChatCardComposer rest={rest} />
          <Probe />
        </ChatProvider>
      </div>
    ));
    await resized();
    expect(reports.at(-1)).toEqual({ mayRest: true, shift: 0, band: 0, width: 0 });
    const select = page.querySelector<HTMLElement>("[data-conversation-action='select-element']")!;

    // The button starts it; Escape cancels it.
    select.click();
    flush();
    expect(select.getAttribute("aria-pressed")).toBe("true");
    expect(reports.at(-1)).toEqual({ mayRest: false, shift: 0, band: 0, width: 0 });
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flush();
    expect(select.getAttribute("aria-pressed")).toBe("false");
    expect(reports.at(-1)).toEqual({ mayRest: true, shift: 0, band: 0, width: 0 });

    // Ctrl held alone selects too, but the next key of a shortcut ends that: it holds nothing.
    const ctrl = (type: "keydown" | "keyup"): void => {
      document.dispatchEvent(
        new KeyboardEvent(type, { key: "Control", ctrlKey: type === "keydown", bubbles: true }),
      );
      flush();
    };
    ctrl("keydown");
    expect(select.getAttribute("aria-pressed")).toBe("true");
    expect(reports.at(-1)).toEqual({ mayRest: true, shift: 0, band: 0, width: 0 });
    ctrl("keyup");
    expect(select.getAttribute("aria-pressed")).toBe("false");

    // A direct pick (the `@` list's element row) holds it until the pick lands as a chip.
    picks!.selectOne();
    flush();
    expect(reports.at(-1)).toEqual({ mayRest: false, shift: 0, band: 0, width: 0 });
    main.querySelector("p")!.click();
    flush();
    expect(chatComposerStore().get("rest-s").picks).toHaveLength(1);
    expect(reports.at(-1)).toEqual({ mayRest: true, shift: 0, band: 0, width: 0 });
  } finally {
    main.remove();
    delete slot[Symbol.for("karst.runtime-observation.page")];
  }
});

test("a folded card reports nothing while its host offers a rest", async () => {
  stubResizeObserver();
  const { rest, reports, box } = host("open");
  mount(() => (
    <div ref={box}>
      <ChatProvider controller={controller("rest-e")}>
        <ChatCardComposer rest={rest} folded />
      </ChatProvider>
    </div>
  ));
  await resized();
  expect(reports).toEqual([]);
});

test("the control row keeps its own layout while no rest applies", () => {
  const { rest, setState, box } = host("off");
  const page = mount(() => (
    <div ref={box}>
      <ChatProvider controller={controller("rest-f")}>
        <ChatCardComposer rest={rest} />
      </ChatProvider>
    </div>
  ));
  expect(controlRow(page).className).toContain("flex-wrap");
  expect(controlRow(page).className).not.toContain("pt-2");
  setState("open");
  flush();
  expect(controlRow(page).className).toContain("flex-nowrap items-center gap-1.5 pt-2");
  const alone = mount(() => (
    <ChatProvider controller={controller("rest-g")}>
      <ChatCardComposer />
    </ChatProvider>
  ));
  expect(controlRow(alone).className).toBe("relative z-[1] flex flex-wrap items-center gap-1.5");
});

test("an answered send returns the focus to the input, except an accepted one where the host rests the card", async () => {
  const refusal = {
    ok: false as const,
    code: "KST_PROGRAM_ENDED",
    reason: "restart",
    message: "KST_PROGRAM_ENDED: ended",
  };
  const send = async (
    rest: ChatCardRest | undefined,
    key: ChatDraftKey,
    refused = false,
  ): Promise<boolean> => {
    const store = chatComposerStore();
    store.update(key, (draft) => ({ ...draft, text: "add a chart" }));
    const sent = vi.fn();
    const submit = async () => (refused ? refusal : { ok: true as const, queued: false });
    const page = mount(() => (
      <ChatProvider controller={controller(key, { submit })}>
        <ChatCardComposer rest={rest} onSent={sent} />
      </ChatProvider>
    ));
    const input = page.querySelector<HTMLElement>("[data-conversation-input]")!;
    (input.ownerDocument.activeElement as HTMLElement | null)?.blur();
    page.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
    await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
    flush();
    return input.contains(input.ownerDocument.activeElement);
  };
  expect(await send(undefined, "rest-focus-a")).toBe(true);
  expect(await send(host("open").rest, "rest-focus-b")).toBe(false);
  // A refused send puts its text back in the input and the focus with it, so its error shows there.
  expect(await send(host("open").rest, "rest-focus-c", true)).toBe(true);
});
