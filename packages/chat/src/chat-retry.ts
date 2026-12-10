// A chat's Retry (`retry-turn.ts`): the failed reply it is offered on, and the press that re-runs
// the failed request in the same turn. One per chat (`ChatProvider`); every stop line of the chat
// reads it, so the transcript, the activity list and Helm's dock cards offer the same Retry.
//
// Example: a turn fails "Anthropic is overloaded. Gave up after 4 attempts." The reply's stop line
// shows Retry. A press first sets a model the draft holds (`applyDraftModel`), as Send would, then
// sends `retry`; the service answers once the re-run started, and Retry stays hidden until the
// conversation shows the re-run's record. A refusal shows on the line as coded text, until the
// next Retry or a chat change.

import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  untrack,
  type Accessor,
} from "solid-js";

import type { ChatController } from "./chat-controller";
import { applyDraftModel } from "./draft-model";
import { failureText } from "./refusal";
import { retryableReply } from "./retry-turn";

export interface ChatRetry {
  /** The key of the failed reply Retry is offered on; null when none. */
  readonly reply: Accessor<string | null>;
  /** A press is being answered: Retry shows, disabled. */
  readonly pending: Accessor<boolean>;
  /** The last Retry's refusal, as coded text. */
  readonly error: Accessor<string | null>;
  readonly retry: () => Promise<void>;
}

/** The chat's Retry, for its stop lines (`StopNoteLine`); null outside a chat. */
export const ChatRetryContext = createContext<ChatRetry | null>(null);

export function createChatRetry(controller: ChatController): ChatRetry {
  // Field by field where the host keeps them: a running turn's deltas re-run nothing here.
  const offered = createMemo(() => retryableReply(controller.fields ?? controller.state()));
  const [pending, setPending] = createSignal(false, { ownedWrite: true });
  // A Retry the service answered, until the conversation grew past the message count it had: the
  // re-run's record lands before its run starts, so the stream may answer after the reply.
  const [sent, setSent] = createSignal<{ readonly key: string; readonly count: number } | null>(
    null,
    { ownedWrite: true },
  );
  const [error, setError] = createSignal<string | null>(null, { ownedWrite: true });
  // A Retry's error belongs to the chat it was pressed in.
  createEffect(controller.draftKey, () => {
    setError(null);
    setSent(null);
  });
  const reply = createMemo((): string | null => {
    const key = offered();
    if (key === null) return null;
    const was = sent();
    return was !== null && was.key === key && controller.state().messages.length === was.count
      ? null
      : key;
  });
  return {
    reply,
    pending,
    error,
    async retry(): Promise<void> {
      const key = untrack(reply);
      if (key === null || untrack(pending)) return;
      const draft = untrack(controller.draftKey);
      setError(null);
      setPending(true);
      try {
        const model = await applyDraftModel(controller, draft);
        if (untrack(controller.draftKey) !== draft) return;
        if (!model.ok) {
          setError(failureText(model.failure));
          return;
        }
        const count = untrack(controller.state).messages.length;
        const result = await controller.command({ type: "retry" });
        if (untrack(controller.draftKey) !== draft) return;
        if (result.ok) setSent({ key, count });
        else setError(failureText(result.failure));
      } finally {
        setPending(false);
      }
    },
  };
}
