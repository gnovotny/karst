// Sets a draft's held model (`held-model.ts`) on its conversation before the draft's next message,
// a Retry, or Pi's start by other means. Shared by the composer (`chat.tsx`) and Retry
// (`chat-retry.ts`), so a send and a Retry wait on one attempt and nothing is set twice.
import { untrack } from "solid-js";

import type { HelmCommandFailure, HelmCommandResult } from "./binding";
import type { ChatController } from "./chat-controller";
import { chatComposerStore, type ChatDraftKey } from "./composer-store";
import { applyHeldModel, type HeldModelResult } from "./held-model";
import type { HelmCommandV1 } from "./protocol";
import type { HelmState } from "./state";

// A held model's application per draft key in progress on this page: a send and Pi's start by
// other means share one attempt.
const applying = new Map<ChatDraftKey, Promise<HeldModelResult>>();

/**
 * A refusal in `state` saying the conversation's program ended (KST_PROGRAM_ENDED): every later command but
 * reads refuses, while `start` is a read and would start Pi for nothing.
 */
export function programEndedRefusal(state: HelmState): HelmCommandFailure | undefined {
  for (const notice of state.notices) {
    if (notice.kind === "command-refused" && notice.diagnostic.code === "KST_PROGRAM_ENDED") {
      return {
        kind: "diagnostic",
        requestId: notice.requestId,
        command: "set_model",
        diagnostic: notice.diagnostic,
      };
    }
  }
  return undefined;
}

/**
 * Sets the model `key`'s draft holds (`held-model.ts`) on the controller's conversation,
 * then drops it from the draft. A key that changed meanwhile refuses rather than set another
 * chat's model; a conversation whose state says its program ended refuses with that reason and
 * sends nothing.
 */
export function applyDraftModel(
  controller: ChatController,
  key: ChatDraftKey,
): Promise<HeldModelResult> {
  let attempt = applying.get(key);
  if (attempt !== undefined) return attempt;
  attempt = (async (): Promise<HeldModelResult> => {
    const store = chatComposerStore();
    const model = store.get(key).model;
    if (model === undefined) return { ok: true };
    const ended = programEndedRefusal(untrack(controller.state));
    if (ended !== undefined) return { ok: false, failure: ended };
    const command = (next: HelmCommandV1): Promise<HelmCommandResult> =>
      untrack(controller.draftKey) === key
        ? controller.command(next)
        : Promise.resolve({
            ok: false,
            failure: {
              kind: "transport",
              requestId: null,
              command: next.type,
              message: "the chat changed before its model was set",
            },
          });
    const result = await applyHeldModel(
      command,
      untrack(controller.state).attachment === "browser",
      model,
    );
    if (result.ok)
      store.update(key, (draft) => {
        if (draft.model !== model) return draft;
        const { model: _, ...rest } = draft;
        return rest;
      });
    return result;
  })().finally(() => {
    applying.delete(key);
  });
  applying.set(key, attempt);
  return attempt;
}
