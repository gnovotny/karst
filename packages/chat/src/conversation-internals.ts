// What a chat view reads of a `Conversation` from this implementation that the public object does
// not expose. `conversations.tsx` registers each conversation it makes; the chat parts look it up.

import type { PageContextSnapshotV1 } from "@karst/atlas";
import type { Accessor } from "solid-js";

import type { ConversationsChannel, HelmCommandFailure } from "./binding";
import type { ChatDraftKey } from "./composer-store";
import type { QuestionChannel } from "./program-question";
import type {
  HelmApplicationNodeV1,
  HelmClassifierFormValuesV1,
  HelmReferenceV1,
} from "./protocol";
import type { HelmState } from "./state";
import { classifierAnswerOutcome, type ClassifierAnswerHandler } from "./classifier-question-form";
import { refusalOf, refusalText, type ProgramsRefusal } from "./refusal";

/**
 * One followed conversation id: one reference to the channel's subscription. An opened chat has one
 * for its life; a mount handle's conversation has one per program it shows.
 */
export interface Segment {
  readonly conversationId: string;
  readonly channel: ConversationsChannel;
  readonly questions: () => QuestionChannel;
  /** The reducer state as delivered; the transcript renders from it. */
  readonly raw: Accessor<HelmState>;
  /** Why the conversation is not being delivered; null while it is. */
  readonly failure: Accessor<HelmCommandFailure | null>;
  /** Reactive: the segment was released, so `raw` no longer updates and it claims no question forms. */
  readonly closed: Accessor<boolean>;
  /** Not reactive: whether the segment was released. */
  readonly isClosed: () => boolean;
  /** Runs `listener` once on release, at once when already released. Returns the unsubscribe. */
  readonly onClose: (listener: () => void) => () => void;
}

/** `Conversation.send`'s `whileRunning`. */
export type ConversationWhileRunning = "queue" | "steer" | "follow-up";

export interface ConversationSendRequest {
  readonly whileRunning: ConversationWhileRunning;
  /** The open `input` form's values, which only a chat composer attaches; a routed send carries them. */
  readonly classifierForm?: HelmClassifierFormValuesV1;
  /** The page the chat composer captured with the message: its picks and automatic context. */
  readonly pageContext?: PageContextSnapshotV1;
  /** The application nodes the draft's node picks name (Helm's Projection tab); a routed send lists them for the agent. */
  readonly applicationNodes?: readonly HelmApplicationNodeV1[];
  /** What each chip's spelling in the text names. */
  readonly references?: readonly HelmReferenceV1[];
  /** `false`: the chat's "Agent can use the app" switch was off; the turn's app requests refuse. */
  readonly appUse?: false;
}

export type ConversationSendResult =
  | { readonly ok: true; readonly queued: boolean }
  | ProgramsRefusal;

export interface ConversationInternals {
  /** The followed conversation: constant for an opened chat; a mount's changes with its program. */
  readonly segment: Accessor<Segment | undefined>;
  /** Reactive: `close()` ran. */
  readonly closed: Accessor<boolean>;
  /** Why a mount's program has no followed conversation (its resolution refused); null otherwise. */
  readonly unresolved: Accessor<ProgramsRefusal | null>;
  /**
   * The composer store key of this conversation's draft: an opened chat's id; a mount's followed id,
   * or the `Conversation` object while it follows none. A mount moves its draft on each change.
   */
  readonly draftKey: Accessor<ChatDraftKey>;
  /** Whether the conversations stream is open (false until the conversation starts following). */
  readonly connected: Accessor<boolean>;
  /** Starts following, as a first `state` read does. */
  readonly start: () => void;
  /** `conversation.send` with its options owned, plus the extras only a chat composer attaches. */
  readonly send: (
    text: string,
    request: ConversationSendRequest,
  ) => Promise<ConversationSendResult>;
}

export const internals = new WeakMap<object, ConversationInternals>();

/** Why a view shows a status line instead of a question an application placement (`onAsk`) holds. */
export const APPLICATION_PLACED = "Shown by the application on this page.";

/** Answers `conversationId`'s classifier question with `classifier_answer`. */
export function classifierAnswerer(
  channel: ConversationsChannel,
  conversationId: string,
): ClassifierAnswerHandler {
  return async (turnId, answer) =>
    classifierAnswerOutcome(
      await channel.command(conversationId, { type: "classifier_answer", turnId, answer }),
      (failure) => refusalText(refusalOf(failure)),
    );
}
