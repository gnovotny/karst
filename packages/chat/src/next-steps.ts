// Whether the composer card offers the next-step ideas row.
//
// Example: a saved turn leaves two ideas in `HelmState.nextSteps`. With an empty draft and nothing
// running or waiting, the row shows them. Typing hides the row, so a click never overwrites text.
// A click only fills the draft; sending stays the person's act.

import type { HelmNextStepV1 } from "./protocol";
import type { HelmState } from "./state";

/**
 * The ideas the row offers: the chat's own, else `fallback` (a host's, such as Helm's starter
 * ideas) while the chat has no message.
 */
export function rowIdeas(
  state: HelmState,
  fallback: readonly HelmNextStepV1[] | undefined,
): readonly HelmNextStepV1[] {
  if (state.nextSteps.length > 0) return state.nextSteps;
  return fallback !== undefined && state.messages.length === 0 ? fallback : [];
}

/**
 * Whether the row of `ideas` (the chat's own by default) shows now. A draft of only whitespace
 * counts as empty, as for Retry.
 */
export function nextStepsShown(
  state: HelmState,
  draftText: string,
  sending: boolean,
  ideas: readonly HelmNextStepV1[] = state.nextSteps,
): boolean {
  if (ideas.length === 0) return false;
  if (state.connection !== "idle" || !state.contextReady) return false;
  if (draftText.trim() !== "" || sending) return false;
  const { steering, followUp, host } = state.queue;
  if (steering.length + followUp.length + host.length > 0) return false;
  return (
    state.openQuestions.length === 0 &&
    state.pendingUi.length === 0 &&
    state.editorRequest === null &&
    state.classifierTurn === null &&
    state.classifierWaiting === null
  );
}

/**
 * The card width at which the ideas row lays out every item whole on one line: the card's width
 * outside the row's content box (`card - content`) plus the items' whole widths (`items`, the
 * lightbulb and each idea at its full label) and the gaps between them. A host that offers a rest
 * widens the resting card to it (`ChatCardRestReport.width`).
 *
 * Example: a 380 px card with 294 px of row content, a 16 px lightbulb and ideas 187, 142 and
 * 164 px wide with 8 px gaps asks for 380 - 294 + 509 + 24 = 619 px.
 */
export function ideasOneLineWidth(input: {
  readonly card: number;
  readonly content: number;
  readonly gap: number;
  readonly items: readonly number[];
}): number {
  const items = input.items.reduce((sum, width) => sum + width, 0);
  const gaps = input.gap * Math.max(0, input.items.length - 1);
  return Math.ceil(input.card - input.content + items + gaps);
}
