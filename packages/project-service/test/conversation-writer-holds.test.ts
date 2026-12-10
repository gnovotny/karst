import { expect, it } from "vitest";

import { createConversationWriterHolds } from "../src/conversation-writer-holds.js";

/** `entering`: each enter waits for it, so a test can call more while a hold is still being entered. */
function fixture(options: { terminal?: number; refuse?: boolean; entering?: Promise<void> } = {}) {
  const events: string[] = [];
  let changes = 0;
  let terminal = options.terminal ?? 0;
  /** Tool calls in flight per conversation: an end waits until its conversation's calls drained. */
  const inFlight = new Map<string, { count: number; waiters: (() => void)[] }>();
  let writer = terminal > 0;
  const holds = createConversationWriterHolds({
    enter: async () => {
      await Promise.resolve();
      await options.entering;
      if (options.refuse === true) throw new Error("held");
      events.push("enter");
      writer = true;
    },
    leave: async (shouldLeave) => {
      await Promise.resolve();
      if (!shouldLeave()) {
        events.push("stay");
        return;
      }
      events.push("leave");
      writer = false;
    },
    terminalCount: () => terminal,
    drained: (conversationId) => {
      const calls = inFlight.get(conversationId);
      return calls === undefined || calls.count === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            calls.waiters.push(resolve);
          });
    },
    changed: () => {
      changes += 1;
    },
  });
  const call = (conversationId: string) => {
    const calls = inFlight.get(conversationId) ?? { count: 0, waiters: [] };
    inFlight.set(conversationId, calls);
    calls.count += 1;
    return () => {
      calls.count -= 1;
      if (calls.count === 0) for (const wake of calls.waiters.splice(0)) wake();
    };
  };
  return {
    holds,
    events,
    call,
    writer: () => writer,
    changes: () => changes,
    setTerminal: (count: number) => {
      terminal = count;
    },
  };
}

it("a conversation's turn holds the writer until it ends; overlapping turns share one hold in order; saves are human between turns", async () => {
  const { holds, events, writer } = fixture();
  await holds.begin("chat-a");
  expect([writer(), holds.held()]).toEqual([true, true]);
  await holds.end("chat-a");
  expect([writer(), holds.held()]).toEqual([false, false]);
  // Two conversations' turns overlap; a repeated begin or a stray end changes nothing.
  await Promise.all([holds.begin("chat-a"), holds.begin("chat-b"), holds.begin("chat-a")]);
  await holds.end("chat-a");
  expect(writer()).toBe(true);
  await holds.end("unknown");
  await holds.end("chat-b");
  expect([writer(), holds.held()]).toEqual([false, false]);
  expect(events).toEqual(["enter", "leave", "enter", "leave"]);
});

it("a terminal attachment already holds the writer: conversation turns neither enter nor leave it", async () => {
  const { holds, events, writer, setTerminal } = fixture({ terminal: 1 });
  await holds.begin("chat-a");
  await holds.end("chat-a");
  expect([writer(), events]).toEqual([true, []]);
  // A terminal agent detaching during a turn keeps the writer for it; the turn's end leaves.
  await holds.begin("chat-a");
  setTerminal(0);
  await holds.end("chat-a");
  expect([writer(), events]).toEqual([false, ["leave"]]);
});

it("a refused hand-over refuses the turn and records no hold", async () => {
  const { holds, events } = fixture({ refuse: true });
  await expect(holds.begin("chat-a")).rejects.toThrow("held");
  expect(holds.held()).toBe(false);
  await holds.end("chat-a");
  expect(events).toEqual([]);
});

it("a turn's hold ends only after its conversation's in-flight tool calls drained; a turn begun meanwhile keeps it", async () => {
  const { holds, events, call, writer } = fixture();
  await holds.begin("chat-a");
  // Aborted turn: Pi settled, but a mutation of chat-a is still running on the host.
  const finish = call("chat-a");
  const ended = holds.end("chat-a");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect([writer(), holds.held()]).toEqual([true, true]);
  finish();
  await ended;
  expect([writer(), holds.held()]).toEqual([false, false]);

  // The next turn begins while the previous turn's end still waits for its call: the hold stays for it.
  await holds.begin("chat-a");
  const late = call("chat-a");
  const stale = holds.end("chat-a");
  await holds.begin("chat-a");
  late();
  await stale;
  expect([writer(), holds.held()]).toEqual([true, true]);
  await holds.end("chat-a");
  expect([writer(), holds.held()]).toEqual([false, false]);
  expect(events).toEqual(["enter", "leave", "enter", "leave"]);
});

it("a Helm write enters only while no other conversation holds; a turn begun after it is not blocked; each hold change is reported", async () => {
  const { holds, events, writer, changes } = fixture();
  await holds.begin("chat-a");
  expect(await holds.beginUnlessOthersHold("helm")).toBe(false);
  expect([holds.heldByOthers("helm"), holds.heldByOthers("chat-a"), changes()]).toEqual([
    true,
    false,
    1,
  ]);
  await holds.end("chat-a");
  expect(await holds.beginUnlessOthersHold("helm")).toBe(true);
  expect([writer(), holds.heldByOthers("helm"), holds.heldByOthers("chat-a")]).toEqual([
    true,
    false,
    true,
  ]);
  // A turn that starts while the write saves shares the writer; the write's end leaves it held for the turn.
  await holds.begin("chat-a");
  await holds.end("helm");
  expect([writer(), holds.heldByOthers("helm")]).toEqual([true, true]);
  await holds.end("chat-a");
  expect([writer(), holds.held(), changes()]).toEqual([false, false, 6]);
  expect(events).toEqual(["enter", "leave", "enter", "leave"]);
});

it("a turn begun before the Helm write's check is seen while its hold is still being entered", async () => {
  let enter!: () => void;
  const { holds, writer } = fixture({
    entering: new Promise<void>((resolve) => {
      enter = resolve;
    }),
  });
  const turn = holds.begin("chat-a");
  const helm = holds.beginUnlessOthersHold("helm");
  await new Promise((resolve) => setTimeout(resolve, 10));
  // The turn is still entering the writer and holds nothing yet; the write's check waits behind it.
  expect(holds.held()).toBe(false);
  enter();
  await turn;
  expect([await helm, writer(), holds.heldByOthers("helm")]).toEqual([false, true, true]);
});

it("a terminal attachment does not lock a Helm write", async () => {
  const { holds, events } = fixture({ terminal: 1 });
  expect(await holds.beginUnlessOthersHold("helm")).toBe(true);
  await holds.end("helm");
  expect(events).toEqual([]);
});
