// The composer's primary button and its "Message queued" acknowledgement, ported from EmDash
// Build's `ChatPanel.tsx` (`queueAcknowledged`, `showQueueFeedback`, `actionLabel`).
//
// Example: while a turn runs, Steer sends "use bars". The service answers that the message waits in
// Pi's steering queue, so the button reads "Message queued" for 500 ms, unless the person starts
// typing or presses Stop first. A refused send acknowledges nothing: the text is back in the input
// with its reason. Unlike theirs, the acknowledgement follows the send's answer, since Karst's send
// can refuse.

import type { ChatSendResult } from "./chat-controller";

/** How long "Message queued" shows (`ChatPanel.tsx:563`). */
export const QUEUED_ACKNOWLEDGEMENT_MS = 500;

export interface QueuedAcknowledgementTimers {
  readonly setTimeout: (callback: () => void, ms: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
}

export interface QueuedAcknowledgement {
  /** A send was answered: an ok answer whose message waits in a queue acknowledges it. */
  sent(result: ChatSendResult): void;
  /** Stop: the acknowledgement ends now. */
  clear(): void;
  /** The owner ended: the timer stops, and later calls write nothing. */
  dispose(): void;
}

/** Drives `set` with whether "Message queued" is acknowledged. */
export function queuedAcknowledgement(
  set: (acknowledged: boolean) => void,
  timers: QueuedAcknowledgementTimers = {
    setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
    clearTimeout: (timer) => globalThis.clearTimeout(timer as ReturnType<typeof setTimeout>),
  },
): QueuedAcknowledgement {
  let timer: unknown;
  let disposed = false;
  const stop = (): void => {
    if (timer !== undefined) timers.clearTimeout(timer);
    timer = undefined;
  };
  return {
    sent(result) {
      if (disposed || !result.ok || !result.queued) return;
      stop();
      set(true);
      timer = timers.setTimeout(() => {
        timer = undefined;
        set(false);
      }, QUEUED_ACKNOWLEDGEMENT_MS);
    },
    clear() {
      if (disposed) return;
      stop();
      set(false);
    },
    dispose() {
      disposed = true;
      stop();
    },
  };
}

/** What the primary button does and says now. */
export interface PrimaryAction {
  readonly kind: "send" | "queued";
  readonly label: string;
}

/**
 * The primary button: "Message queued" while acknowledged and the input is empty, since typing ends
 * the acknowledgement (`ChatPanel.tsx:603`); otherwise "Starting…" while a blank chat is created,
 * "Steer" while a send joins Pi's running turn, and "Send".
 */
export function primaryAction(input: {
  readonly acknowledged: boolean;
  readonly text: string;
  readonly creating: boolean;
  readonly steers: boolean;
}): PrimaryAction {
  if (input.acknowledged && input.text.trim() === "")
    return { kind: "queued", label: "Message queued" };
  return {
    kind: "send",
    label: input.creating ? "Starting…" : input.steers ? "Steer" : "Send",
  };
}

/** The input's placeholder: what a message does now; `idle` while it starts a turn. */
export function composerPlaceholder(steers: boolean, idle: string): string {
  return steers ? "Steer…" : idle;
}

/** The input's screen-reader hint: the keys that send and what they send. */
export function composerHint(steers: boolean): string {
  return steers
    ? "Enter to steer the running turn. Alt + Enter to send it as a follow-up after the turn. Shift + Enter for a new line."
    : "Enter to send. Shift + Enter for a new line.";
}
