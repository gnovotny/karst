// Whether the card composer may rest (`ChatCardComposer`'s `rest`: Helm's dock lowers it under the
// sheet's edge, only what lies above its input's first row and that row showing). What the draft
// holds does not keep it up: its attachments and a notice sit above the input and its first line
// shows. It stays up while something needs the person and would hide under the edge: an error or
// notice under the input, a send that failed or is unconfirmed, work under way in it (an
// attachment preparing, a dictation), or an element selection the person started for it. An open
// menu or popover holds every card that rests (`createCardRest`).
import type { ChatDraft } from "./composer-store";

/** What the composer shows and does now, for `composerMayRest`. */
export interface ComposerHolds {
  readonly draft: ChatDraft;
  /** A send of this record is on its way from this page (`ChatComposerStore.inFlight`). */
  readonly inFlight: (id: string) => boolean;
  /** An attachment is still preparing (`ChatComposerStore.adding`). */
  readonly adding: boolean;
  /** A dictation listens or finishes. */
  readonly dictating: boolean;
  /**
   * The person started the page's picker for this chat (`ChatPicksModel.selectionStarted`); one
   * Ctrl held alone started does not count.
   */
  readonly selecting: boolean;
  /**
   * An error or notice shows under the input's first row: the host's error, the composer's own
   * refusal line, or a dictation's failure or limit notice.
   */
  readonly error: boolean;
}

/**
 * True unless something needs the person: an error shows, the draft has a failed or unconfirmed
 * record (a message on its way shows in the transcript, not here), work is under way in it, or the
 * person started selecting an element for it (the Select element button, the `@` list's element
 * row, "select again"): the selection's button, its "ESC to cancel" hint and the picks landing stay
 * in view until it ends (a pick lands directly or by its popover's Attach, Escape or the button
 * cancels). A selection Ctrl held alone starts does not hold it: the next key of a shortcut
 * (Ctrl+C) ends that one, and the composer would rise and fall with every shortcut. Text, chips
 * and attachments do not count.
 */
export function composerMayRest(holds: ComposerHolds): boolean {
  const { draft } = holds;
  return (
    !holds.error &&
    draft.failed.length === 0 &&
    draft.pending.every((record) => holds.inFlight(record.id)) &&
    !holds.adding &&
    !holds.dictating &&
    !holds.selecting
  );
}
