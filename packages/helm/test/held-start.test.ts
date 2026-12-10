// The held-start notice (design held-start-repair D8): what Helm shows while a start is held, from
// the hold rows the shell publishes, and the repair button's handler below the DOM: which chat it
// sends in, what it sends, and that a later press of the same hold sends nothing more.
import { describe, expect, test } from "vitest";

import { NEW_CHAT_DRAFT, type ChatDraftKey } from "@karst/chat/composer-store";
import {
  HELD_START_REPAIR_MESSAGE,
  HELD_START_ROWS_MAX,
  heldRepairChat,
  heldRepairChatExists,
  heldStartNotice,
  startHeldRepair,
  type HeldRepairLatch,
  type HeldStartRow,
} from "../src/held-start";

const hold = (sourceMode: "history" | "folder"): HeldStartRow => ({
  code: "KST_STARTUP_UPGRADE_HELD",
  fault: "user",
  message: "A start is held.",
  repair: {
    id: "repair-held-source",
    params: { reason: "installed-dependencies", sourceMode },
  },
});
const refusal = (index: number): HeldStartRow => ({
  code: "KST_TYPE_ERROR",
  fault: "user",
  message: `Type error ${String(index)}.`,
  repair: { id: "fix-type-error", params: { tsCode: 2305 } },
});

describe("the held-start notice", () => {
  test("shows the hold row and the refusal rows beneath it, and offers the repair for a history-sourced hold", () => {
    const notice = heldStartNotice([hold("history"), refusal(1)]);
    expect(notice).toMatchObject({ rows: [hold("history"), refusal(1)], repair: true });
    expect(notice?.text).toBe("The app is held: nothing is served until its source is repaired.");
  });

  test("a folder hold shows its rows with no repair button: the person repairs the folder", () => {
    expect(heldStartNotice([hold("folder"), refusal(1)])).toMatchObject({
      rows: [hold("folder"), refusal(1)],
      repair: false,
    });
  });

  test("lists at most eight rows, as the agent's held block does", () => {
    const rows = [hold("history"), ...Array.from({ length: 10 }, (_, index) => refusal(index))];
    const notice = heldStartNotice(rows);
    expect(HELD_START_ROWS_MAX).toBe(8);
    expect(notice?.rows).toEqual(rows.slice(0, 8));
  });

  test("no hold, a lifted hold or another boot hold shows nothing", () => {
    expect(heldStartNotice(null)).toBeNull();
    expect(heldStartNotice([])).toBeNull();
    expect(
      heldStartNotice([
        {
          code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
          fault: "system",
          message: "injected lifecycle hold",
        },
      ]),
    ).toBeNull();
  });
});

describe("the repair button", () => {
  test("sends in the open chat while it has no messages, else in a new chat; it waits while the open chat loads", () => {
    expect(heldRepairChat({ conversationId: "chat-1", loading: false, messageCount: 0 })).toEqual({
      kind: "open",
      conversationId: "chat-1",
    });
    expect(heldRepairChat({ conversationId: "chat-1", loading: false, messageCount: 2 })).toEqual({
      kind: "new",
    });
    expect(heldRepairChat({ conversationId: null, loading: false, messageCount: 0 })).toEqual({
      kind: "new",
    });
    expect(heldRepairChat({ conversationId: "chat-1", loading: true, messageCount: 0 })).toBe(
      "wait",
    );
  });

  /** A press on a panel showing `view`, with the chats `existing` listed; `latch` carries across presses. */
  function pressed(
    view: {
      readonly conversationId: string | null;
      readonly loading: boolean;
      readonly messageCount: number;
      /** Pending sends and shown sent bubbles of the open chat's draft. */
      readonly unsent?: number;
    },
    latch: HeldRepairLatch = { value: undefined },
    existing: readonly string[] = ["chat-1", "chat-2"],
    /** The chats with a turn running or a send pending. */
    busy: readonly string[] = ["chat-1", "created-1"],
  ) {
    const selected: (string | null)[] = [];
    const sent: (readonly [ChatDraftKey, string])[] = [];
    const landings: ((conversationId: string | null) => void)[] = [];
    const started = startHeldRepair(
      {
        view: () => ({
          conversationId: view.conversationId,
          loading: view.loading,
          state: { messages: Array.from({ length: view.messageCount }) },
        }),
        select: (conversationId) => selected.push(conversationId),
        exists: (conversationId) => existing.includes(conversationId),
        busy: (conversationId) => busy.includes(conversationId),
        unsent: () => view.unsent ?? 0,
      },
      (key, text, landed) => {
        sent.push([key, text]);
        landings.push(landed);
      },
      latch,
    );
    return { started, selected, sent, landings, latch };
  }

  test("a press on an empty open chat sends the repair message there, as the person's message", () => {
    expect(pressed({ conversationId: "chat-1", loading: false, messageCount: 0 })).toMatchObject({
      started: true,
      selected: [],
      sent: [["chat-1", HELD_START_REPAIR_MESSAGE]],
    });
  });

  test("a press while the open chat has messages shows a new chat and sends the message in it", () => {
    expect(pressed({ conversationId: "chat-1", loading: false, messageCount: 3 })).toMatchObject({
      started: true,
      selected: [null],
      sent: [[NEW_CHAT_DRAFT, HELD_START_REPAIR_MESSAGE]],
    });
  });

  test("a pending or shown sent message of the open chat counts as a message", () => {
    expect(
      pressed({ conversationId: "chat-1", loading: false, messageCount: 0, unsent: 1 }),
    ).toMatchObject({ selected: [null], sent: [[NEW_CHAT_DRAFT, HELD_START_REPAIR_MESSAGE]] });
  });

  test("a press while the open chat loads sends nothing", () => {
    expect(pressed({ conversationId: "chat-1", loading: true, messageCount: 0 })).toMatchObject({
      started: false,
      selected: [],
      sent: [],
    });
  });

  test("a later press shows the chat the first one sent in and sends nothing, while that chat exists and its turn runs", () => {
    const first = pressed({ conversationId: "chat-1", loading: false, messageCount: 0 });
    expect(first.latch.value).toEqual({ kind: "sent", conversationId: "chat-1" });
    // The repair message is still on its way: chat-1 shows nothing yet.
    expect(
      pressed({ conversationId: "chat-1", loading: false, messageCount: 0 }, first.latch),
    ).toMatchObject({ started: true, selected: [], sent: [] });
    expect(
      pressed({ conversationId: "chat-2", loading: false, messageCount: 4 }, first.latch),
    ).toMatchObject({ started: true, selected: ["chat-1"], sent: [] });
    // Deleted: a press sends again.
    expect(
      pressed({ conversationId: "chat-2", loading: false, messageCount: 0 }, first.latch, [
        "chat-2",
      ]),
    ).toMatchObject({ sent: [["chat-2", HELD_START_REPAIR_MESSAGE]] });
  });

  test("once the latched chat's turn ended, a press while the hold stands is a fresh press", () => {
    const first = pressed({ conversationId: "chat-1", loading: false, messageCount: 0 });
    // chat-1's turn ended (nothing busy): the open chat, empty, takes the message.
    expect(
      pressed(
        { conversationId: "chat-2", loading: false, messageCount: 0 },
        first.latch,
        undefined,
        [],
      ),
    ).toMatchObject({ started: true, selected: [], sent: [["chat-2", HELD_START_REPAIR_MESSAGE]] });
    expect(first.latch.value).toEqual({ kind: "sent", conversationId: "chat-2" });
    // chat-2's turn ended too, and the open chat has messages: a new chat.
    expect(
      pressed(
        { conversationId: "chat-2", loading: false, messageCount: 2 },
        first.latch,
        undefined,
        [],
      ),
    ).toMatchObject({ selected: [null], sent: [[NEW_CHAT_DRAFT, HELD_START_REPAIR_MESSAGE]] });
  });

  test("a latched chat exists while it is selected or listed, and while the list has not loaded", () => {
    const listed = (rowIds: readonly string[], loaded = true) => ({ loaded, rowIds });
    expect(heldRepairChatExists("chat-1", { selected: "chat-1", ...listed([]) })).toBe(true);
    expect(heldRepairChatExists("chat-1", { selected: null, ...listed(["chat-1"]) })).toBe(true);
    expect(heldRepairChatExists("chat-1", { selected: null, ...listed([], false) })).toBe(true);
    // Listed without it: deleted.
    expect(heldRepairChatExists("chat-1", { selected: "chat-2", ...listed(["chat-2"]) })).toBe(
      false,
    );
  });

  test("a new chat's press waits for the create, then latches the created chat; a failed create releases it", () => {
    const first = pressed({ conversationId: "chat-1", loading: false, messageCount: 3 });
    expect(first.latch.value).toEqual({ kind: "creating" });
    expect(
      pressed({ conversationId: null, loading: false, messageCount: 0 }, first.latch),
    ).toMatchObject({ started: false, selected: [], sent: [] });
    first.landings[0]!("created-1");
    expect(first.latch.value).toEqual({ kind: "sent", conversationId: "created-1" });
    expect(
      pressed({ conversationId: "chat-1", loading: false, messageCount: 3 }, first.latch, [
        "chat-1",
        "created-1",
      ]),
    ).toMatchObject({ selected: ["created-1"], sent: [] });

    const failed = pressed({ conversationId: "chat-1", loading: false, messageCount: 3 });
    failed.landings[0]!(null);
    expect(failed.latch.value).toBeUndefined();
  });

  test("the message asks the agent to repair the held start from its diagnostics, in two sentences", () => {
    expect(HELD_START_REPAIR_MESSAGE).toBe(
      "The app does not start: its saved source fails under the changed dependencies, type checker or project settings. Repair it with the Held start diagnostics in your project facts until an edit answers saved.",
    );
  });
});
