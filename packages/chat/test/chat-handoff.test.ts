// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  APPLICATION_CHANGE_EVENT,
  createChatHandoff,
  HELM_SHOW_CONVERSATION_EVENT,
  type ApplicationChangeDetail,
} from "../src/chat-handoff";

const change = (detail: ApplicationChangeDetail): void => {
  document.dispatchEvent(new CustomEvent(APPLICATION_CHANGE_EVENT, { detail }));
};

/** A transcript root jsdom lays out at a visible box. */
function transcript(): HTMLElement {
  const element = document.createElement("section");
  element.textContent = "hello";
  element.getBoundingClientRect = () => new DOMRect(10, 10, 300, 200);
  document.body.append(element);
  return element;
}

/** Long enough for the decision's frames; a waited-for open is resolved first. */
const settled = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 150);
  });

describe("chat handoff", () => {
  let shown: string[];
  const record = (event: Event): void => {
    shown.push((event as CustomEvent<{ conversationId: string }>).detail.conversationId);
  };

  beforeEach(() => {
    shown = [];
    document.addEventListener(HELM_SHOW_CONVERSATION_EVENT, record);
    HTMLElement.prototype.animate = vi.fn(
      () => ({ finished: Promise.resolve() }) as unknown as Animation,
    );
  });
  afterEach(() => {
    document.removeEventListener(HELM_SHOW_CONVERSATION_EVENT, record);
    document.body.replaceChildren();
  });

  it("shows a chat a committed change removed in Helm, after holding its clone in place", async () => {
    const handoff = createChatHandoff(document);
    const element = transcript();
    const dispose = handoff.track(element, () => "chat-1");
    change({ phase: "begin" });
    element.remove();
    dispose();
    // The clone covers the old box in the same task.
    expect(document.querySelector('[data-chat-handoff="chat-1"]')?.textContent).toBe("hello");
    change({ phase: "end", committed: true });
    await settled();
    expect(shown).toEqual(["chat-1"]);
    expect(document.querySelector("[data-chat-handoff]")).toBeNull();
  });

  it("scrolls the clone's chat log where the transcript's was, not to its padded top", async () => {
    const handoff = createChatHandoff(document);
    const element = transcript();
    const log = document.createElement("div");
    log.setAttribute("data-chat-log", "");
    element.append(log);
    log.scrollTop = 4_200;
    const dispose = handoff.track(element, () => "chat-5");
    change({ phase: "begin" });
    element.remove();
    dispose();
    const ghost = document.querySelector('[data-chat-handoff="chat-5"]');
    expect(ghost?.querySelector<HTMLElement>("[data-chat-log]")?.scrollTop).toBe(4_200);
    change({ phase: "end", committed: true });
    await settled();
  });

  it("keeps a chat its successor mounted again, also after a pending open", async () => {
    const handoff = createChatHandoff(document);
    const first = transcript();
    const dispose = handoff.track(first, () => "chat-2");
    change({ phase: "begin" });
    first.remove();
    dispose();
    change({ phase: "end", committed: true });
    // The successor re-opens its chat and mounts a transcript once the open resolved.
    let resolve!: () => void;
    handoff.opening(
      new Promise<void>((done) => {
        resolve = done;
      }),
    );
    await new Promise((done) => {
      setTimeout(done, 60);
    });
    handoff.track(transcript(), () => "chat-2");
    resolve();
    await settled();
    expect(shown).toEqual([]);
    expect(document.querySelector("[data-chat-handoff]")).toBeNull();
  });

  it("ignores removals outside a change and fades the clone of a failed one", async () => {
    const handoff = createChatHandoff(document);
    const hidden = transcript();
    handoff.track(hidden, () => "chat-3")();
    expect(document.querySelector("[data-chat-handoff]")).toBeNull();

    const failed = transcript();
    const dispose = handoff.track(failed, () => "chat-4");
    change({ phase: "begin" });
    failed.remove();
    dispose();
    change({ phase: "end", committed: false });
    await settled();
    expect(shown).toEqual([]);
    expect(document.querySelector("[data-chat-handoff]")).toBeNull();
  });
});
