// Prompt recall: Up and Down in the composer walk this chat's earlier messages, text only, after
// openclaw `ui/src/pages/chat/input-history.ts` (its behaviour, not its code). Plain TS without DOM or Solid: `ChatComposer` feeds it keys and shows its drafts.
//
// Example: with "fix the header" then "add a footer" sent, Up in a composer holding "draft @Hero"
// shows "add a footer", Up again "fix the header"; Down walks back and, past the newest message,
// restores "draft @Hero" with its chip. Typing in a recalled message keeps it as the draft.
//
// Up recalls only with a collapsed caret at the very start (an empty draft has it there); Down
// only during a round, with the caret at the start or the end. Elsewhere, with a selection or a
// modifier held, the arrows move the caret as usual. A recalled message has no chips: its `@`
// spellings stay text, and its references are not restored. Its caret is at the start either way
// (openclaw puts Down's at the end), since a message ending in `@Button` would otherwise open the
// `@` picker, which then takes the next Down; the restored draft gets its caret at the end.
// Helm opens its `/` picker only with the caret after the `/`, so a recalled `/command` opens none.
//
// Tab storage never holds a recalled message as the draft: each step hands the store the round's
// messages and its draft (`recallStandIn`), and storage keeps that draft while any of those
// messages shows, also after an undo or redo lands on another. A reload, a History version switch
// or a crash mid-round brings back the person's own draft.

import { sameChips, withoutChipMarks, type ChipDraft } from "./composer-draft";
import type { StoredInstead } from "./composer-store";
import { typedText } from "./retry-turn";
import { sentMessage } from "./sent-references";
import type { HelmMessage } from "./state";

/** One round of recall, from the first Up until the draft changes or Down passes the newest. */
export interface PromptRecall {
  /** The chat's messages when the round began, newest first: messages arriving meanwhile do not shift it. */
  readonly prompts: readonly string[];
  /** The message shown, an index into `prompts`. */
  readonly index: number;
  /** The draft the round began from, restored by Down past the newest message. */
  readonly draft: ChipDraft;
}

export interface RecallKey {
  readonly key: string;
  /** Alt, Ctrl, Meta or Shift is held. */
  readonly modified: boolean;
  /** The selection's text offsets in the draft; null when the input holds none. */
  readonly selection: { readonly start: number; readonly end: number } | null;
}

export interface RecallResult {
  /** The round after the key; null when none runs. */
  readonly recall: PromptRecall | null;
  /**
   * What the key shows, with its caret; absent when the key is the input's own. `caretOnly`: the
   * draft already shows it, so the key only moves the caret (no store write, no undo step).
   */
  readonly show?: {
    readonly draft: ChipDraft;
    readonly caret: number;
    readonly caretOnly: boolean;
  };
}

/** The person's earlier messages in `messages`, newest first, as typed, each once. */
export function recallablePrompts(messages: readonly HelmMessage[]): readonly string[] {
  const prompts = new Set<string>();
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const message = messages[at]!;
    if (message.role !== "user") continue;
    const text = withoutChipMarks(sentMessage(typedText(message)).message).trim();
    if (text !== "") prompts.add(text);
  }
  return [...prompts];
}

/** Whether `draft` still shows the message `recall` put there, unchanged. */
export function recallShows(recall: PromptRecall, draft: ChipDraft): boolean {
  return draft.picks.length === 0 && draft.text === recall.prompts[recall.index];
}

/** What tab storage keeps during `recall`'s round: its draft, while any of its messages shows. */
export function recallStandIn(recall: PromptRecall | null): StoredInstead | undefined {
  return recall === null ? undefined : { recalled: recall.prompts, stored: recall.draft };
}

/**
 * The draft to put back when the composer leaves `draft` mid-round (another chat, unmount): the
 * round's own while `draft` still shows the recalled message; null when there is nothing to put back.
 */
export function recallLeft(recall: PromptRecall | null, draft: ChipDraft): ChipDraft | null {
  return recall !== null && recallShows(recall, draft) ? recall.draft : null;
}

const shows = (draft: ChipDraft, shown: ChipDraft, caret: number): RecallResult["show"] => ({
  draft: shown,
  caret,
  caretOnly: sameChips(draft, shown),
});

/**
 * The round after `input` on `draft`. A round whose message the draft no longer shows (typed in,
 * sent, replaced) has ended. `prompts` is read only when a round begins.
 */
export function recallKey(
  recall: PromptRecall | null,
  input: RecallKey,
  draft: ChipDraft,
  prompts: () => readonly string[],
): RecallResult {
  const round = recall !== null && recallShows(recall, draft) ? recall : null;
  const selection = input.selection ?? (draft.text === "" ? { start: 0, end: 0 } : null);
  if (input.modified || selection === null || selection.start !== selection.end)
    return { recall: round };
  const caret = selection.start;
  if (input.key === "ArrowUp") {
    if (caret !== 0) return { recall: round };
    const list = round?.prompts ?? prompts();
    const index = (round?.index ?? -1) + 1;
    const text = list[index];
    if (text === undefined) return { recall: round };
    return {
      recall: { prompts: list, index, draft: round?.draft ?? draft },
      show: shows(draft, { text, picks: [] }, 0),
    };
  }
  if (input.key === "ArrowDown") {
    if (round === null || (caret !== 0 && caret !== draft.text.length)) return { recall: round };
    const index = round.index - 1;
    const text = round.prompts[index];
    if (text === undefined)
      return { recall: null, show: shows(draft, round.draft, round.draft.text.length) };
    return {
      recall: { ...round, index },
      show: shows(draft, { text, picks: [] }, 0),
    };
  }
  return { recall: round };
}
