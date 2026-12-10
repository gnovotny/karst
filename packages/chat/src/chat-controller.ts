// The chat parts' one view of a conversation. `ChatRoot` builds a
// controller from a `Conversation`; the Helm panel builds one from its selection-based
// `HelmBinding` and renders the parts under `ChatProvider`. Plain TS without JSX.
//
// Example: `<ChatRoot conversation={chat}><ChatTranscript /><ChatComposer /></ChatRoot>`: the
// transcript reads `log()`, the composer `state()`, `draftKey()` and `submit`, both through the
// context the root set.

import type { ChatWriteBasisV1, PageContextSnapshotV1 } from "@karst/atlas";
import {
  createComponent,
  createContext,
  createSignal,
  untrack,
  useContext,
  type Accessor,
  type Element as SolidElement,
} from "solid-js";

import type {
  ConversationAttachmentRead,
  ConversationAttachmentTarget,
  HelmCommandResult,
} from "./binding";
import type { ClassifierAnswerHandler, ClassifierFormInput } from "./classifier-question-form";
import type { ChatDraftKey } from "./composer-store";
import type {
  HelmApplicationNodeV1,
  HelmReferenceV1,
  HelmClassifierFormValuesV1,
  HelmCommandV1,
  HelmFileAttachmentV1,
  HelmImageAttachmentV1,
  HelmRouteV1,
} from "./protocol";
import { ChatRetryContext, createChatRetry, type ChatRetry } from "./chat-retry";
import { OverlayMarksContext } from "./overlay-marks";
import type { HelmQuestions } from "./questions";
import type { HelmQueue, HelmState } from "./state";
import { createChatPicks, type ChatPicksModel } from "./picks-model";
import { helmStateFields } from "./state-fields";
import { refusalText, type ProgramsRefusal } from "./refusal";

/** Why a part has nothing to choose for: a chat without a conversation that no send creates (a program chat before its program). */
export const NO_CONVERSATION_REASON =
  "This chat has no conversation yet. Send a message to start it.";

/**
 * What a message does when a turn runs: `queue` waits in the host queue and is routed when it
 * runs; `steer` and `follow-up` enter Pi's queues. An idle conversation runs every message as a turn.
 */
export type ChatSendMode = "queue" | "steer" | "follow-up";

/** One message the composer sends. */
export interface ChatSubmission {
  readonly text: string;
  readonly whileRunning: ChatSendMode;
  /** The open classifier `input` form's values; a controller sends them only with a routed turn. */
  readonly classifierForm?: HelmClassifierFormValuesV1;
  /** The page captured when the message was sent: its picks and, while the switch is on, automatic context. */
  readonly pageContext?: PageContextSnapshotV1;
  /** The application nodes the draft's node picks name (Helm's Projection tab). */
  readonly applicationNodes?: readonly HelmApplicationNodeV1[];
  /** What each chip's spelling in `text` names (`picks-model.ts`). */
  readonly references?: readonly HelmReferenceV1[];
  /** `false`: the chat's "Agent can use the app" switch was off when the message was sent. */
  readonly appUse?: false;
  /** The draft's images and text files (`chat-attachments.ts`); absent when it has none. */
  readonly images?: readonly HelmImageAttachmentV1[];
  readonly files?: readonly HelmFileAttachmentV1[];
}

export type ChatSendResult = { readonly ok: true; readonly queued: boolean } | ProgramsRefusal;
export type ChatStopResult = { readonly ok: true } | ProgramsRefusal;

/** One followed conversation as the transcript renders it. One object per followed conversation. */
export interface ChatLog {
  readonly conversationId: string;
  readonly state: Accessor<HelmState>;
  /** Why the conversation is not delivered, as coded text; null while it is. */
  readonly failure: Accessor<string | null>;
  /**
   * The question context of one transcript of this log, called once under that transcript's owner:
   * a claim it takes is released with the owner.
   */
  readonly questions: () => HelmQuestions;
  readonly answerClassifier: ClassifierAnswerHandler;
  /**
   * `false`: another view shows this log's `dialog` questions (Helm's question placements), so
   * the transcript renders none. Shown by default.
   */
  readonly dialogs?: boolean;
}

/**
 * Whether a Steer or Follow-up joins a running Pi turn now: Pi runs one and no classifier turn
 * runs. Otherwise a message runs as its own (routed) turn, and the full composer's label is Send.
 */
export function steersRunningTurn(state: HelmState): boolean {
  return state.connection === "running" && state.classifierTurn === null;
}

/**
 * A chat its first send creates (Helm's new chat): the pickers hold their choice for it.
 * The route goes with the create; the model is the draft's (`ChatDraft.model`) and moves with it.
 */
export interface ChatNewConversation {
  /** The route the create requests; null follows the project route. */
  readonly route: Accessor<HelmRouteV1 | null>;
  setRoute(route: HelmRouteV1 | null): void;
  /**
   * The instruction options the create requests; null follows the project's. Absent: the chat
   * offers no choice (an application chat).
   */
  readonly instructionSet?: {
    readonly current: Accessor<readonly string[] | null>;
    set(selection: readonly string[] | null): void;
  };
}

export interface ChatController {
  /** The followed conversation; undefined while there is none (a program chat before its program). */
  readonly log: Accessor<ChatLog | undefined>;
  /** The conversation `command` addresses; null while there is none. */
  readonly conversationId: Accessor<string | null>;
  /** Whether the conversations stream is open: the conversation and settings routes answer then. */
  readonly connected: Accessor<boolean>;
  /**
   * What the pickers hold while `conversationId` is null. Absent: a chat without a conversation has
   * nothing to choose for yet (a program chat before its program), and the pickers say so.
   */
  readonly newConversation?: ChatNewConversation;
  /**
   * The followed conversation's instruction options, which change while no message was sent in
   * it (Helm's chats): `current` is null for the project's, undefined while unknown. Absent: the
   * chat offers no change once it exists.
   */
  readonly instructionSet?: {
    readonly current: Accessor<readonly string[] | null | undefined>;
    set(selection: readonly string[]): Promise<void>;
  };
  /** Why there is no followed conversation (a refused lookup), as coded text; null otherwise. */
  readonly unresolved: Accessor<string | null>;
  /** The followed conversation's reducer state; the initial state without one. */
  readonly state: Accessor<HelmState>;
  /**
   * `state` field by field, when the host keeps it so (Helm's binding, `createSnapshotFields`):
   * `ChatProvider` reads it instead of a memo per field over `state`.
   */
  readonly fields?: HelmState;
  /**
   * True while `state` is the initial state only because the conversation's first snapshot has not
   * arrived (Helm restoring its selection after a reload): the parts show nothing taken from it yet.
   * Absent: never.
   */
  readonly loading?: Accessor<boolean>;
  /** Pi's queues and the host queue, a program chat's waiting sends included. */
  readonly queue: Accessor<HelmQueue>;
  /** The view no longer follows the conversation: the composer and Stop give way to a closed notice. */
  readonly closed: Accessor<boolean>;
  /** The composer store key of this conversation's draft. */
  readonly draftKey: Accessor<ChatDraftKey>;
  /** Whether Stop has something to stop. */
  readonly stoppable: Accessor<boolean>;
  readonly submit: (submission: ChatSubmission) => Promise<ChatSendResult>;
  /** Stops the running turn and clears the queues. */
  readonly stop: () => Promise<ChatStopResult>;
  /**
   * Reads an attachment `conversationId` keeps (`ConversationsChannel.attachment`): the
   * transcript's images. Absent: the chat shows image placeholders.
   */
  readonly attachment?: (
    conversationId: string,
    target: ConversationAttachmentTarget,
    signal?: AbortSignal,
  ) => Promise<ConversationAttachmentRead>;
  /** A raw conversation command (`clear_queue`); refusals are data. */
  readonly command: (command: HelmCommandV1) => Promise<HelmCommandResult>;
  /**
   * What a preview question's answer passes before its `answer_preview`: null sends it, a reason
   * keeps it unsent and shows on the form. Absent: it sends at once.
   */
  readonly answerGate?: () => Promise<string | null>;
  /** The open classifier `input` form's values, reported by the transcript and attached by the composer. */
  readonly classifierInput: ClassifierFormInput;
  /**
   * Why this chat reads no page, whatever the document holds (a standalone Helm panel). Absent:
   * picks and page context follow the document (`page-picks.ts` `pageAvailability`).
   */
  readonly pageUnavailable?: string;
  /**
   * The chat's write basis: which owner's source its messages may edit. Absent,
   * or undefined when unknown: every pick target is offered and the host judges at Send.
   */
  readonly writeBasis?: () => Promise<ChatWriteBasisV1 | undefined>;
  /**
   * Edits a picked element on the page (Helm's Structure): the popover's Edit, which ends selecting
   * first. Absent: the popover has no Edit.
   */
  readonly editElement?: (element: Element) => void;
  /** Attributes on the overlays the chat's parts portal to the body (Helm's theme mark). */
  readonly overlayMarks?: Readonly<Record<string, string>>;
}

/** What the parts read: the controller and the root's view state. */
export interface ChatContextValue {
  readonly controller: ChatController;
  /**
   * The controller's `state` field by field: a part that reads one re-runs only when it holds
   * another value, not on every streamed delta (`state-fields.ts`).
   */
  readonly fields: HelmState;
  /** The last Stop refusal, as coded text; cleared by the next Stop. */
  readonly stopError: Accessor<string | null>;
  readonly runStop: () => Promise<void>;
  /** The chat's element picks and page-context setting (`ChatPicks`, `ChatPageContext`, the composer). */
  readonly picks: ChatPicksModel;
}

const ChatContext = createContext<ChatContextValue | null>(null);

/** The chat the calling part belongs to; a part outside `ChatRoot` or `ChatProvider` is a `TypeError`. */
export function useChat(part: string): ChatContextValue {
  const value = useContext(ChatContext);
  if (value === null) throw new TypeError(`${part} needs a ChatRoot (or ChatProvider) around it`);
  return value;
}

/** Renders `children` as one chat over `controller` (the Helm panel's binding). No root element, no gate. */
export function ChatProvider(props: {
  readonly controller: ChatController;
  /** The chat's Retry, when the host shares it beyond the provider (Helm's dock strip); read once. */
  readonly retry?: ChatRetry;
  readonly children?: SolidElement;
}): SolidElement {
  const controller = props.controller;
  const [stopError, setStopError] = createSignal<string | null>(null, { ownedWrite: true });
  const value: ChatContextValue = {
    controller,
    fields: controller.fields ?? helmStateFields(controller.state),
    stopError,
    async runStop(): Promise<void> {
      setStopError(null);
      const result = await controller.stop();
      if (!result.ok) setStopError(refusalText(result));
    },
    picks: createChatPicks(controller, NO_CONVERSATION_REASON),
  };
  const retry = untrack(() => props.retry) ?? createChatRetry(controller);
  return createComponent(ChatContext, {
    value,
    get children() {
      return createComponent(OverlayMarksContext, {
        value: controller.overlayMarks ?? null,
        get children() {
          return createComponent(ChatRetryContext, {
            value: retry,
            get children() {
              return props.children;
            },
          } as never);
        },
      } as never);
    },
  } as never);
}
