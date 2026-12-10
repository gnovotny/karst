// The composer's primary button and its "Message queued" acknowledgement (EmDash Build
// `chat-hierarchy-ui.test.tsx` cases, with Karst's queue: Stop is its own button and keeps the
// queue's messages, and the acknowledgement follows the send's answer).
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { ChatSendResult } from "../src/chat-controller";
import {
  composerHint,
  composerPlaceholder,
  primaryAction,
  QUEUED_ACKNOWLEDGEMENT_MS,
  queuedAcknowledgement,
} from "../src/composer-acknowledgement";

const QUEUED: ChatSendResult = { ok: true, queued: true };
const STARTED: ChatSendResult = { ok: true, queued: false };
const REFUSED = {
  ok: false,
  code: "KST_CLASSIFIER_TURN_BUSY",
  message: "KST_CLASSIFIER_TURN_BUSY: a classifier turn is running",
} as unknown as ChatSendResult;

function tracked() {
  const states: boolean[] = [];
  const acknowledgement = queuedAcknowledgement((on) => states.push(on));
  const shown = (): boolean => states.at(-1) === true;
  return { acknowledgement, states, shown };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the queued acknowledgement", () => {
  test("a queued send acknowledges for 500 ms", () => {
    const { acknowledgement, shown } = tracked();
    acknowledgement.sent(QUEUED);
    expect(shown()).toBe(true);
    vi.advanceTimersByTime(QUEUED_ACKNOWLEDGEMENT_MS - 1);
    expect(shown()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(shown()).toBe(false);
  });

  test("a refused send shows no acknowledgement", () => {
    const { acknowledgement, states } = tracked();
    acknowledgement.sent(REFUSED);
    expect(states).toEqual([]);
  });

  test("a send that started its own turn is not queued and shows none", () => {
    const { acknowledgement, states } = tracked();
    acknowledgement.sent(STARTED);
    expect(states).toEqual([]);
  });

  test("Stop clears it at once", () => {
    const { acknowledgement, states, shown } = tracked();
    acknowledgement.sent(QUEUED);
    acknowledgement.clear();
    expect(shown()).toBe(false);
    vi.advanceTimersByTime(QUEUED_ACKNOWLEDGEMENT_MS);
    expect(states).toEqual([true, false]);
  });

  test("a second queued send restarts the 500 ms", () => {
    const { acknowledgement, shown } = tracked();
    acknowledgement.sent(QUEUED);
    vi.advanceTimersByTime(400);
    acknowledgement.sent(QUEUED);
    vi.advanceTimersByTime(400);
    expect(shown()).toBe(true);
    vi.advanceTimersByTime(100);
    expect(shown()).toBe(false);
  });

  test("disposing stops the timer and writes nothing", () => {
    const { acknowledgement, states } = tracked();
    acknowledgement.sent(QUEUED);
    acknowledgement.dispose();
    vi.advanceTimersByTime(QUEUED_ACKNOWLEDGEMENT_MS);
    expect(states).toEqual([true]);
  });

  test("a send answered after disposal writes nothing and arms no timer", () => {
    const { acknowledgement, states } = tracked();
    acknowledgement.dispose();
    acknowledgement.sent(QUEUED);
    acknowledgement.clear();
    expect(vi.getTimerCount()).toBe(0);
    expect(states).toEqual([]);
  });
});

describe("the primary button", () => {
  const idle = { acknowledged: false, text: "", creating: false, steers: false };

  test("says Send while idle, Steer while Pi runs a turn, and Starting… while a blank chat is created", () => {
    expect(primaryAction(idle)).toEqual({ kind: "send", label: "Send" });
    expect(primaryAction({ ...idle, steers: true })).toEqual({ kind: "send", label: "Steer" });
    expect(primaryAction({ ...idle, creating: true })).toEqual({
      kind: "send",
      label: "Starting…",
    });
  });

  test("reads Message queued while acknowledged, also when the turn ends meanwhile", () => {
    expect(primaryAction({ ...idle, acknowledged: true, steers: true }).label).toBe(
      "Message queued",
    );
    expect(primaryAction({ ...idle, acknowledged: true }).label).toBe("Message queued");
  });

  test("typing ends the acknowledgement; whitespace does not", () => {
    expect(primaryAction({ ...idle, acknowledged: true, steers: true, text: "and" })).toEqual({
      kind: "send",
      label: "Steer",
    });
    expect(primaryAction({ ...idle, acknowledged: true, text: "   " }).kind).toBe("queued");
  });
});

describe("the input's placeholder and hint", () => {
  test("follow what Enter does now", () => {
    expect(composerPlaceholder(false, "Message")).toBe("Message");
    expect(composerPlaceholder(true, "Message")).toBe("Steer…");
    expect(composerHint(false)).toBe("Enter to send. Shift + Enter for a new line.");
    expect(composerHint(true)).toContain("Alt + Enter to send it as a follow-up");
  });
});
