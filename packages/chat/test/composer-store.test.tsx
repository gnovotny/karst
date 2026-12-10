// @vitest-environment jsdom
// Composer state per conversation: one page store keyed by draft key,
// any number of composers on a page, persisted per tab; the app-use setting a message reads.
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { describe, expect, test, vi } from "vitest";

import { Chat, CompactChat } from "../src/chat";
import { createConversationsChannel } from "../src/binding";
import {
  CHAT_COMPOSER_STORAGE_KEY,
  NEW_CHAT_DRAFT,
  chatComposerStore,
} from "../src/composer-store";
import type { PreparedFile, PreparedImage } from "../src/chat-attachments";
import { FakeFeed } from "./helpers/fake-helm-server";
import {
  CLIENT,
  channel,
  cleanup,
  opened,
  server,
  setChannel,
  settled,
  useApplicationConversations,
} from "./helpers/application-conversations";
import { inputValue, typeInto } from "./helpers/composer-input";

useApplicationConversations();

const PAGE_STORE = Symbol.for("karst.chat.composer-store.v1");

/** A new page lifetime in the same tab: the page store is rebuilt from tab storage. */
function reloadPage(): void {
  delete (globalThis as Record<PropertyKey, unknown>)[PAGE_STORE];
}

function mountChat(element: () => unknown): {
  readonly host: HTMLElement;
  readonly dispose: () => void;
} {
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(element as never, host);
  flush();
  return {
    host,
    dispose: () => {
      dispose();
      host.remove();
    },
  };
}

describe("two composers on one page", () => {
  test("keep separate drafts, pending and failed submissions, and both survive a remount", async () => {
    reloadPage();
    // Sends wait until the test answers them: chat-1's is accepted, chat-2's refused.
    const gates = new Map<string, () => void>();
    const fetch = server.fetch;
    channel.close();
    setChannel(
      createConversationsChannel({
        clientId: () => CLIENT,
        retry: { initialMs: 1, maxMs: 4 },
        fetch: async (input, init) => {
          if (
            input.startsWith("/__karst/conversations/") &&
            init.method === "POST" &&
            (init.body as string).includes('"send"')
          ) {
            const message = (JSON.parse(init.body as string) as { command: { message: string } })
              .command.message;
            await new Promise<void>((resolve) => {
              gates.set(message, resolve);
            });
          }
          return fetch(input, init);
        },
      }),
    );
    const ended = {
      code: "KST_PROGRAM_ENDED",
      fault: "user",
      message: "KST_PROGRAM_ENDED: ended",
      repair: { id: "generate-fresh-program", params: { reason: "restart" } },
    };
    server.reply((request, conversationId) =>
      conversationId === "chat-2"
        ? {
            status: 409,
            body: { id: request.id, ok: false, failure: { kind: "diagnostic", diagnostic: ended } },
          }
        : {
            status: 200,
            body: {
              id: request.id,
              ok: true,
              command: request.command.type,
              data: { queued: false },
            },
          },
    );
    const first = await opened(new FakeFeed("chat-1"), "first");
    const second = await opened(new FakeFeed("chat-2"), "second");
    const mountBoth = () =>
      [
        mountChat(() => <CompactChat conversation={first} />),
        mountChat(() => <CompactChat conversation={second} />),
      ] as const;
    let [one, two] = mountBoth();
    const input = (view: { readonly host: HTMLElement }) =>
      view.host.querySelector<HTMLElement>("[data-conversation-input]")!;
    const sendButton = (view: { readonly host: HTMLElement }) =>
      view.host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!;
    const submissions = (view: { readonly host: HTMLElement }) =>
      [...view.host.querySelectorAll("[data-conversation-submission]")].map((row) => [
        row.getAttribute("data-conversation-submission"),
        row.querySelector("p")?.textContent,
      ]);
    await settled(() => expect(input(one)).not.toBeNull());
    await settled(() => expect(input(two)).not.toBeNull());

    typeInto(input(one), "one draft");
    typeInto(input(two), "two draft");
    expect([inputValue(input(one)), inputValue(input(two))]).toEqual(["one draft", "two draft"]);
    const stored = JSON.parse(sessionStorage.getItem(CHAT_COMPOSER_STORAGE_KEY)!) as {
      conversations: [string, { text: string }][];
    };
    expect(stored.conversations.map(([id, draft]) => [id, draft.text])).toEqual([
      ["chat-1", "one draft"],
      ["chat-2", "two draft"],
    ]);

    // Both send; text typed in the second while its send is in flight stays there.
    sendButton(one).click();
    sendButton(two).click();
    flush();
    expect([sendButton(one).disabled, sendButton(two).disabled]).toEqual([true, true]);
    expect([inputValue(input(one)), inputValue(input(two))]).toEqual(["", ""]);
    typeInto(input(two), "two more");
    await settled(() => expect(gates.has("two draft")).toBe(true));
    gates.get("two draft")!();
    await settled(() =>
      expect(two.host.querySelector("[data-conversation-error='send']")?.textContent).toBe(
        "KST_PROGRAM_ENDED: ended",
      ),
    );
    expect(submissions(two)).toEqual([["failed", "two draft"]]);
    expect(inputValue(input(two))).toBe("two more");
    expect(sendButton(two).disabled).toBe(false);
    // The first is still sending: its composer alone waits, and shows the send as the person's
    // bubble in the transcript, with no submission row to restore.
    expect(sendButton(one).disabled).toBe(true);
    expect(submissions(one)).toEqual([]);
    expect(one.host.querySelector("[data-chat-outgoing]")?.textContent).toBe("one draft");
    expect(one.host.querySelector("[data-conversation-action='restore']")).toBeNull();

    // Remounted while the first send is in flight: each draft comes back to its own composer.
    one.dispose();
    two.dispose();
    [one, two] = mountBoth();
    await settled(() => expect(inputValue(input(two))).toBe("two more"));
    expect(submissions(two)).toEqual([["failed", "two draft"]]);
    expect(inputValue(input(one))).toBe("");
    expect(sendButton(one).disabled).toBe(true);
    expect(submissions(one)).toEqual([]);
    expect(one.host.querySelector("[data-chat-outgoing]")?.textContent).toBe("one draft");
    await settled(() => expect(gates.has("one draft")).toBe(true));
    gates.get("one draft")!();
    await settled(() => expect(submissions(one)).toEqual([]));
    expect(
      server.commands.map((command) => [command.conversationId, command.request.command]),
    ).toEqual([
      ["chat-2", { type: "send", message: "two draft" }],
      ["chat-1", { type: "send", message: "one draft" }],
    ]);
    expect(submissions(one)).toEqual([]);

    two.host.querySelector<HTMLButtonElement>("[data-conversation-action='restore']")!.click();
    flush();
    expect(inputValue(input(two))).toBe("two more\ntwo draft");
    expect(submissions(two)).toEqual([]);
    one.dispose();
    two.dispose();
  });

  test("a reload keeps the tab's drafts; a submission pending in the earlier page is unconfirmed and restorable", async () => {
    reloadPage();
    const conversation = await opened(new FakeFeed("chat-1"));
    const store = chatComposerStore();
    store.update("chat-1", () => ({
      text: "kept",
      pending: [{ id: "s1", text: "sent before the reload" }],
      failed: [],
    }));
    store.sending("chat-1", "s1");
    reloadPage();
    const view = mountChat(() => <CompactChat conversation={conversation} />);
    cleanup.push(view.dispose);
    await settled(() =>
      expect(inputValue(view.host.querySelector<HTMLElement>("[data-conversation-input]")!)).toBe(
        "kept",
      ),
    );
    const row = view.host.querySelector("[data-conversation-submission]")!;
    expect(row.getAttribute("data-conversation-submission")).toBe("unconfirmed");
    expect(row.textContent).toContain("Submission unconfirmed");
    // Not in flight in this page: sending is possible.
    expect(
      view.host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.disabled,
    ).toBe(false);
    row.querySelector<HTMLButtonElement>("[data-conversation-action='restore']")!.click();
    flush();
    expect(inputValue(view.host.querySelector<HTMLElement>("[data-conversation-input]")!)).toBe(
      "kept\nsent before the reload",
    );
    expect(view.host.querySelector("[data-conversation-submission]")).toBeNull();
  });
});

describe("the page store", () => {
  test("object keys stay in the page; the new-chat key and conversation ids persist; move joins drafts and re-points flights", () => {
    reloadPage();
    const store = chatComposerStore();
    const local = {};
    const seen: string[] = [];
    const stop = store.subscribe("chat-1", () => seen.push(store.get("chat-1").text));
    store.update(local, (draft) => ({
      ...draft,
      text: "before the program",
      pending: [{ id: "p1", text: "make it" }],
    }));
    store.sending(local, "p1");
    store.update(NEW_CHAT_DRAFT, (draft) => ({
      ...draft,
      text: "new chat",
      extra: { includePageContext: false },
    }));
    store.update("chat-1", (draft) => ({ ...draft, text: "existing" }));
    expect(JSON.parse(sessionStorage.getItem(CHAT_COMPOSER_STORAGE_KEY)!)).toEqual({
      newChat: { text: "new chat", pending: [], failed: [], extra: { includePageContext: false } },
      conversations: [["chat-1", { text: "existing", pending: [], failed: [] }]],
    });
    store.move(local, "chat-1");
    expect(store.get(local).text).toBe("");
    expect(store.get("chat-1")).toEqual({
      text: "existing\nbefore the program",
      pending: [{ id: "p1", text: "make it" }],
      failed: [],
    });
    expect(store.answered("p1")).toBe("chat-1");
    expect(seen).toEqual(["existing", "existing\nbefore the program"]);
    stop();

    // Another page lifetime reads the persisted drafts only.
    reloadPage();
    const next = chatComposerStore();
    expect(next.get(NEW_CHAT_DRAFT).text).toBe("new chat");
    expect(next.get("chat-1").pending).toEqual([{ id: "p1", text: "make it" }]);
    expect(next.get(local).text).toBe("");
    expect(next.inFlight("p1")).toBe(false);
  });

  test("a sent message shows until the log holds more messages than when it was sent, or a classifier turn; it moves with its draft and is page memory", () => {
    reloadPage();
    const store = chatComposerStore();
    const changes: string[] = [];
    store.subscribe("chat-a", () => changes.push("a"));
    store.sent(NEW_CHAT_DRAFT, { id: "s1", text: "first", after: 0 });
    store.move(NEW_CHAT_DRAFT, "chat-a");
    store.sent("chat-a", { id: "s2", text: "second", after: 2 });
    const texts = () => store.sentIn("chat-a").map((message) => message.text);
    expect(texts()).toEqual(["first", "second"]);
    expect(store.sentIn(NEW_CHAT_DRAFT)).toEqual([]);
    const before = store.sentIn("chat-a");
    store.logShows("chat-a", 0, false);
    expect(store.sentIn("chat-a")).toBe(before);
    store.logShows("chat-a", 1, false);
    expect(texts()).toEqual(["second"]);
    store.unsent("s2");
    expect(texts()).toEqual([]);
    store.sent("chat-a", { id: "s3", text: "third", after: 5 });
    store.logShows("chat-a", 5, true);
    expect(texts()).toEqual([]);
    expect(changes.length).toBeGreaterThanOrEqual(4);
    store.sent("chat-a", { id: "s4", text: "kept in the page", after: 0 });
    expect(sessionStorage.getItem(CHAT_COMPOSER_STORAGE_KEY) ?? "").not.toContain(
      "kept in the page",
    );
    reloadPage();
    expect(chatComposerStore().sentIn("chat-a")).toEqual([]);
  });

  test("a malformed value or row is dropped, a malformed held model alone; a cleared readable store is read again; a refused write keeps the stored value and the page's newer drafts", () => {
    reloadPage();
    sessionStorage.setItem(CHAT_COMPOSER_STORAGE_KEY, "{not json");
    expect(chatComposerStore().get("chat-1").text).toBe("");
    reloadPage();
    sessionStorage.setItem(CHAT_COMPOSER_STORAGE_KEY, JSON.stringify({ text: "an older format" }));
    expect(chatComposerStore().get(NEW_CHAT_DRAFT).text).toBe("");
    reloadPage();
    sessionStorage.setItem(
      CHAT_COMPOSER_STORAGE_KEY,
      JSON.stringify({
        conversations: [
          ["chat-1", { text: "good", pending: [], failed: [] }],
          ["chat-2", { text: "bad", pending: [{ id: 1 }], failed: [] }],
          ["chat-3"],
          [
            "chat-4",
            {
              text: "kept",
              pending: [{ id: "p4", text: "sent" }],
              failed: [],
              model: { provider: "p", modelId: "m", thinkingLevel: "loud" },
            },
          ],
        ],
      }),
    );
    const store = chatComposerStore();
    expect([store.get("chat-1").text, store.get("chat-2").text, store.get("chat-3").text]).toEqual([
      "good",
      "",
      "",
    ]);
    expect(store.get("chat-4")).toEqual({
      text: "kept",
      pending: [{ id: "p4", text: "sent" }],
      failed: [],
    });

    sessionStorage.clear();
    store.sync();
    expect(store.get("chat-1").text).toBe("");

    store.update("chat-1", () => ({ text: "stored", pending: [], failed: [] }));
    store.update("chat-2", () => ({ text: "other chat", pending: [], failed: [] }));
    const quota = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    store.update("chat-1", () => ({ text: "newer than storage", pending: [], failed: [] }));
    expect(store.persist()).toBe(false);
    quota.mockRestore();
    // This page keeps its newer draft; storage keeps every draft it held, for a reload.
    store.sync();
    expect(store.get("chat-1").text).toBe("newer than storage");
    reloadPage();
    const reloaded = chatComposerStore();
    expect([reloaded.get("chat-1").text, reloaded.get("chat-2").text]).toEqual([
      "stored",
      "other chat",
    ]);
  });

  test("while a draft shows a recalled message, storage holds the person's own text, until it is typed in", () => {
    reloadPage();
    sessionStorage.clear();
    const store = chatComposerStore();
    const stored = () =>
      (
        JSON.parse(sessionStorage.getItem(CHAT_COMPOSER_STORAGE_KEY) ?? '{"conversations":[]}') as {
          conversations: [string, { text: string }][];
        }
      ).conversations.map(([key, draft]) => [key, draft.text]);
    const own = {
      recalled: ["an earlier message", "older"],
      stored: { text: "my draft", picks: [] },
    };
    store.update("chat-1", (draft) => ({ ...draft, text: "my draft" }));
    store.update("chat-1", (draft) => ({ ...draft, text: "an earlier message" }), own);
    expect(store.get("chat-1").text).toBe("an earlier message");
    expect(stored()).toEqual([["chat-1", "my draft"]]);
    // Another recall step, and a write that leaves the text (a send's record settling), keep it.
    store.update("chat-1", (draft) => ({ ...draft, text: "older" }), own);
    store.update("chat-1", (draft) => ({ ...draft, failed: [{ id: "f1", text: "x" }] }));
    expect(stored()).toEqual([["chat-1", "my draft"]]);
    // Undo (the editor's own change, no stand-in) back to the first recalled message, to the
    // person's draft, and redo into the round again: storage keeps the person's draft throughout.
    for (const text of ["an earlier message", "my draft", "an earlier message"]) {
      store.update("chat-1", (draft) => ({ ...draft, text }));
      expect(stored()).toEqual([["chat-1", "my draft"]]);
    }
    expect(store.persist()).toBe(true);
    // A reload (or a History switch's `persist`, or a crash) brings back the person's own draft.
    reloadPage();
    expect(chatComposerStore().get("chat-1").text).toBe("my draft");
    // A recalled message into an empty draft stores nothing; typing in one makes it the draft.
    const next = chatComposerStore();
    next.update("chat-2", (draft) => ({ ...draft, text: "recalled" }), {
      recalled: ["recalled"],
      stored: { text: "", picks: [] },
    });
    expect(stored()).toEqual([["chat-1", "my draft"]]);
    next.update("chat-2", (draft) => ({ ...draft, text: "recalled, edited" }));
    next.update("chat-2", (draft) => ({ ...draft, text: "recalled" }));
    expect(stored()).toEqual([
      ["chat-1", "my draft"],
      ["chat-2", "recalled"],
    ]);
  });

  test("an ended stand-in leaves storage holding the recalled message the draft shows", () => {
    reloadPage();
    sessionStorage.clear();
    const store = chatComposerStore();
    store.update("chat-1", (draft) => ({ ...draft, text: "my draft" }));
    store.update("chat-1", (draft) => ({ ...draft, text: "an earlier message" }), {
      recalled: ["an earlier message"],
      stored: { text: "my draft", picks: [] },
    });
    store.endStandIn("chat-1");
    reloadPage();
    expect(chatComposerStore().get("chat-1").text).toBe("an earlier message");
  });

  test("a malformed stored pick is dropped alone with its chip mark, in a draft and in a sent record; surplus picks get chips; the page-context setting stays", () => {
    reloadPage();
    const pick = {
      kind: "element",
      route: "/",
      versionId: "v1",
      description: "<p>",
      truncated: false,
      label: "p",
      selection: {
        resolution: { kind: "unavailable", reason: "unregistered-node" },
        text: "Orders",
        part: null,
      },
      links: [],
    };
    const malformed = {
      ...pick,
      links: [{ role: "element", label: "x", owner: { kind: "elsewhere" } }],
    };
    sessionStorage.setItem(
      CHAT_COMPOSER_STORAGE_KEY,
      JSON.stringify({
        conversations: [
          [
            "chat-5",
            {
              text: "\uFFFCpi\uFFFCck\uFFFCed",
              pending: [],
              failed: [{ id: "f5", text: "fa\uFFFCil\uFFFCed", picks: [malformed, pick] }],
              picks: [pick, { kind: "element" }, malformed],
              includePageContext: false,
            },
          ],
          // A pick without its mark gets a chip at the end; a mark without a pick drops.
          ["chat-6", { text: "one", pending: [], failed: [], picks: [pick] }],
          ["chat-7", { text: "a\uFFFCb\uFFFC", pending: [], failed: [] }],
        ],
      }),
    );
    expect(chatComposerStore().get("chat-5")).toEqual({
      text: "\uFFFCpicked",
      pending: [],
      failed: [{ id: "f5", text: "fail\uFFFCed", picks: [pick] }],
      picks: [pick],
      includePageContext: false,
    });
    expect(chatComposerStore().get("chat-6")).toMatchObject({ text: "one \uFFFC", picks: [pick] });
    expect(chatComposerStore().get("chat-7")).toEqual({ text: "ab", pending: [], failed: [] });
  });
});

describe("the app-use setting", () => {
  test("is on by default and stored off per draft; a full chat's message carries appUse: false while its switch is off, and a chat without the switch sends the default", async () => {
    reloadPage();
    const conversation = await opened(new FakeFeed("chat-1"));
    server.reply((request) => ({
      status: 200,
      body: { id: request.id, ok: true, command: request.command.type, data: { queued: false } },
    }));
    const full = mountChat(() => <Chat conversation={conversation} />);
    cleanup.push(full.dispose);
    const compact = mountChat(() => <CompactChat conversation={conversation} />);
    cleanup.push(compact.dispose);
    await settled(() =>
      expect(full.host.querySelector("[data-conversation-input]")).not.toBeNull(),
    );
    await settled(() =>
      expect(compact.host.querySelector("[data-conversation-input]")).not.toBeNull(),
    );
    const send = async (host: HTMLElement, text: string): Promise<unknown> => {
      const count = server.commands.length;
      typeInto(host.querySelector<HTMLElement>("[data-conversation-input]")!, text);
      host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
      await settled(() => expect(server.commands).toHaveLength(count + 1));
      await settled(() => expect(chatComposerStore().get("chat-1").pending).toEqual([]));
      return server.commands.at(-1)!.request.command;
    };
    const store = chatComposerStore();
    expect(store.get("chat-1").appUse).toBeUndefined();
    expect(await send(full.host, "check it")).toEqual({
      type: "send",
      message: "check it",
      whileRunning: "steer",
    });

    full.host
      .querySelector<HTMLButtonElement>("[data-conversation-action='message-settings']")!
      .click();
    flush();
    const toggle = (): HTMLInputElement =>
      document.querySelector<HTMLInputElement>("[data-conversation-app-use] input")!;
    await settled(() => expect(toggle()).not.toBeNull());
    expect([toggle().checked, toggle().disabled]).toEqual([true, false]);
    toggle().click();
    flush();
    await settled(() => expect(store.get("chat-1").appUse).toBe(false));
    expect(JSON.parse(sessionStorage.getItem(CHAT_COMPOSER_STORAGE_KEY)!)).toEqual({
      conversations: [["chat-1", { text: "", pending: [], failed: [], appUse: false }]],
    });
    expect(await send(full.host, "only look")).toEqual({
      type: "send",
      message: "only look",
      whileRunning: "steer",
      appUse: false,
    });
    // `<CompactChat>` offers no switch: its message has the default, whatever the draft holds.
    expect(await send(compact.host, "from the compact chat")).toEqual({
      type: "send",
      message: "from the compact chat",
    });

    // The setting survives a reload and moves with a draft (Helm's new chat to its conversation).
    reloadPage();
    const next = chatComposerStore();
    expect(next.get("chat-1").appUse).toBe(false);
    next.update(NEW_CHAT_DRAFT, (draft) => ({ ...draft, text: "new", appUse: false }));
    next.move(NEW_CHAT_DRAFT, "chat-2");
    expect(next.get("chat-2")).toEqual({ text: "new", pending: [], failed: [], appUse: false });
    // Only `false` is stored; any other value reads as the default.
    reloadPage();
    sessionStorage.setItem(
      CHAT_COMPOSER_STORAGE_KEY,
      JSON.stringify({
        conversations: [["chat-3", { text: "x", pending: [], failed: [], appUse: true }]],
      }),
    );
    expect(chatComposerStore().get("chat-3")).toEqual({ text: "x", pending: [], failed: [] });
  });
});

describe("attachments in the page store", () => {
  const photo: PreparedImage = {
    kind: "image",
    name: "shot.png",
    image: { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
    width: 1,
    height: 1,
  };
  const notes: PreparedFile = {
    kind: "file",
    file: { name: "notes.md", text: "# Notes" },
    size: 7,
    budget: 9,
  };

  test("stay in page memory: storage holds none of them, and a reload drops them", () => {
    reloadPage();
    sessionStorage.removeItem(CHAT_COMPOSER_STORAGE_KEY);
    const store = chatComposerStore();
    store.update("chat-1", (draft) => ({
      ...draft,
      text: "fix this",
      attachments: [photo, notes],
    }));
    store.update("chat-2", (draft) => ({
      ...draft,
      failed: [{ id: "s1", text: "sent", attachments: [photo] }],
    }));
    expect(store.get("chat-1").attachments).toEqual([photo, notes]);
    const raw = sessionStorage.getItem(CHAT_COMPOSER_STORAGE_KEY)!;
    expect(raw).not.toContain(photo.image.data);
    expect(raw).not.toContain("# Notes");
    expect(JSON.parse(raw)).toEqual({
      conversations: [
        ["chat-1", { text: "fix this", pending: [], failed: [] }],
        ["chat-2", { text: "", pending: [], failed: [{ id: "s1", text: "sent" }] }],
      ],
    });

    reloadPage();
    const next = chatComposerStore();
    expect(next.get("chat-1")).toEqual({ text: "fix this", pending: [], failed: [] });
    expect(next.get("chat-2").failed).toEqual([{ id: "s1", text: "sent" }]);
  });

  test("a draft holding only attachments is kept; a move carries them and an add still preparing", () => {
    reloadPage();
    sessionStorage.removeItem(CHAT_COMPOSER_STORAGE_KEY);
    const store = chatComposerStore();
    store.update(NEW_CHAT_DRAFT, (draft) => ({ ...draft, attachments: [photo] }));
    expect(store.get(NEW_CHAT_DRAFT).attachments).toEqual([photo]);
    store.update("chat-4", (draft) => ({ ...draft, text: "there", attachments: [notes] }));
    const add = store.startAdd(NEW_CHAT_DRAFT);
    expect(store.adding(NEW_CHAT_DRAFT)).toBe(true);
    store.move(NEW_CHAT_DRAFT, "chat-4");
    expect(store.get("chat-4")).toMatchObject({ text: "there", attachments: [notes, photo] });
    expect(store.get(NEW_CHAT_DRAFT).attachments).toBeUndefined();
    // The add lands where its draft moved, and Send there waits for it.
    expect([store.adding(NEW_CHAT_DRAFT), store.adding("chat-4"), add.key()]).toEqual([
      false,
      true,
      "chat-4",
    ]);
    add.done();
    expect(store.adding("chat-4")).toBe(false);
  });
});
