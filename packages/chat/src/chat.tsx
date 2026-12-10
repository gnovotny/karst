// Chat parts and assemblies. `ChatRoot` takes
// a `Conversation` and sets the chat context the parts read (`chat-controller.ts`): `ChatTranscript`,
// `ChatComposer`, `ChatQueue`, `ChatStop`, `ChatRoutePicker` and `ChatModelPicker`
// (`route-picker.tsx`, `model-picker.tsx`), and `ChatPicks` and `ChatPageContext`
// (`chat-picks.tsx`). `ChatCardComposer` is the composer card Helm's panel and the assemblies share.
// `<CompactChat>` and `<Chat>` are those parts in one arrangement: compact keeps the routed host
// queue only; full adds activity cards (their details in a dialog), Steer and Follow-up, Pi's
// queues, the pickers, the picks and the page-context and app-use switches.
//
// Example: `<ChatRoot conversation={chat()}><ChatTranscript /><ChatComposer compact /></ChatRoot>`
// is a compact chat without its queue and Stop.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@karst/catalog";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
  untrack,
  useContext,
  type Accessor,
} from "solid-js";

import {
  ArrowUp,
  ChevronUp,
  CornerDownRight,
  EllipsisVertical,
  Lightbulb,
  Paperclip,
} from "@karst/catalog/icons";
import type { HelmCommandResult } from "./binding";
import {
  addAttachments,
  attachmentsToSend,
  fitAttachments,
  joinAttachments,
  pastedAttachments,
  type PreparedAttachment,
} from "./chat-attachments";
import { ComposerAttachments, createSentImages, SentImagesContext } from "./chat-attachment-views";
import { useChatAdding, useChatDraft, useChatSent } from "./chat-draft";
import { chatHandoff } from "./chat-handoff";
import {
  ChatProvider,
  steersRunningTurn,
  useChat,
  type ChatController,
  type ChatLog,
  type ChatSendMode,
  type ChatSendResult,
} from "./chat-controller";
import { withoutHostBlocks } from "./classifier-context-block";
import { createClassifierFormInput } from "./classifier-question-form";
import { openClassifierQuestion } from "./classifier-record";
import { draftDisplayText, pairedDraft, withoutChipMarks } from "./composer-draft";
import { ComposerError } from "./composer-error";
import type { ChatPick } from "./chat-pick";
import type { ComposerEditor, MentionQuery } from "./composer-editor";
import { selectionOffsets } from "./composer-dom";
import { compactionRunning } from "./context-usage";
import { ChatContextMeter } from "./context-usage-meter";
import {
  appendDictation,
  dictationContextAction,
  dictationKeyAction,
  type DictationWords,
} from "./dictation";
import {
  createComposerDictation,
  DictationControls,
  DictationNotice,
  DictationSettings,
  type ChatDictationOptions,
} from "./dictation-controls";
import { ComposerInput } from "./composer-input";
import {
  CARD_REST_ROW_CLASS,
  createCardRest,
  type ChatCardRest,
  type ChatCardRestState,
} from "./card-rest";
import { composerMayRest } from "./composer-rest";
import {
  recallablePrompts,
  recallKey,
  recallLeft,
  recallStandIn,
  type PromptRecall,
} from "./composer-recall";
import type { ChipMarks } from "./composer-chips";
import {
  chatComposerStore,
  draftChips,
  withChips,
  type ChatDraft,
  type ChatDraftKey,
  type ChatSubmissionRecord,
} from "./composer-store";
import {
  APPLICATION_PLACED,
  classifierAnswerer,
  internals,
  type Segment,
} from "./conversation-internals";
import type { Conversation } from "./conversations";
import { applyDraftModel, programEndedRefusal } from "./draft-model";
import { ActivityDialog } from "./activity-dialog";
import { PreviewTypeErrorsContext } from "./activity-list";
import {
  ChatAppUse,
  ChatPageContext,
  PickButton,
  PicksReason,
  type ChatPicksMarks,
} from "./chat-picks";
import {
  composerHint,
  composerPlaceholder,
  primaryAction,
  queuedAcknowledgement,
} from "./composer-acknowledgement";
import { createBottomFollower } from "./follow-bottom";
import { ChatModelPicker } from "./model-picker";
import { ideasOneLineWidth, nextStepsShown, rowIdeas } from "./next-steps";
import {
  confirmOperationCommand,
  OperationConfirmContext,
  operationConfirmOutcome,
  providesOperationConfirm,
  type ConfirmOperation,
} from "./operation-confirmation";
import { PreviewAnswerContext, sendPreviewAnswer, type AnswerPreview } from "./preview-question";
import type { HelmCommandV1, HelmNextStepV1, JsonValue } from "./protocol";
import {
  applicationPlacesQuestion,
  claimQuestionForms,
  QuestionDialogs,
  QuestionsContext,
  type HelmQuestions,
} from "./questions";
import { errorText, failureText, refusalOf, refusalText } from "./refusal";
import { ChatInstructionSetPicker, ChatRoutePicker } from "./route-picker";
import type { SettingsChannel } from "./settings-channel";
import { initialHelmState } from "./state";
import { Notices, Transcript } from "./transcript";
import { transcriptReadiness } from "./transcript-gate";
import { TranscriptScrollContext } from "./transcript-window";
import { createEdgeFades, SCROLL_FADES_CLASS } from "./scroll-fades";
import { ScrollToLatest } from "./scroll-to-latest";

// The dictation types a host passes to `ChatCardComposer`'s `dictation` (a story's fake recognizer).
export type {
  DictationIntro,
  SpeechAvailability,
  SpeechRecognitionClass,
  SpeechRecognitionLike,
} from "./dictation";
export type { ChatDictationOptions } from "./dictation-controls";
export type { VoiceMeterSource } from "./dictation-session";

// ---------------------------------------------------------------------------------------------
// A Conversation's controller
// ---------------------------------------------------------------------------------------------

const logs = new WeakMap<Segment, ChatLog>();

/**
 * The first transcript mounted for a conversation shows its `chat` forms inline and its `dialog`
 * forms as a modal in the application page; `{ name }` questions wait in their named mount.
 * Closing the conversation releases the claim: the transcript says it is closed.
 */
function transcriptQuestions(segment: Segment): HelmQuestions {
  const claim = segment.isClosed()
    ? null
    : claimQuestionForms(segment.conversationId, "transcript");
  const forget = claim === null ? undefined : segment.onClose(claim.release);
  onCleanup(() => {
    forget?.();
    claim?.release();
  });
  return {
    open: () => segment.raw().openQuestions,
    applicationAccess: true,
    channel: segment.questions(),
    deferred: (questionId) =>
      segment.closed()
        ? "This chat view is closed."
        : claim?.first(questionId) === true
          ? null
          : applicationPlacesQuestion(segment.conversationId, questionId)
            ? APPLICATION_PLACED
            : "Shown in another chat view on this page.",
  };
}

function segmentLog(segment: Segment): ChatLog {
  let log = logs.get(segment);
  if (log === undefined) {
    log = Object.freeze({
      conversationId: segment.conversationId,
      state: segment.raw,
      failure: () => failureText(segment.failure()),
      questions: () => transcriptQuestions(segment),
      answerClassifier: classifierAnswerer(segment.channel, segment.conversationId),
    });
    logs.set(segment, log);
  }
  return log;
}

function noConversation(command: HelmCommandV1): Promise<HelmCommandResult> {
  return Promise.resolve({
    ok: false,
    failure: {
      kind: "transport",
      requestId: null,
      command: command.type,
      message: "the chat has no conversation yet",
    },
  });
}

/**
 * The controller of a `Conversation` from this implementation. A mount handle's conversation
 * changes its followed conversation with its program: the log changes, the composer and queue stay.
 * The `Conversation` moves its draft when its key changes (`programConversation`).
 */
function conversationController(conversation: Conversation): ChatController {
  const internal = internals.get(conversation);
  if (internal === undefined) throw new TypeError("ChatRoot needs a conversation from karst/chat");
  internal.start();
  // Each read goes through `conversation.state`: a mount's failed lookup is asked again on a read.
  return {
    log: () => {
      const segment = internal.segment();
      return segment === undefined ? undefined : segmentLog(segment);
    },
    conversationId: () => internal.segment()?.conversationId ?? null,
    connected: internal.connected,
    unresolved: () => {
      const refusal = internal.unresolved();
      return refusal === null ? null : refusalText(refusal);
    },
    state: () => internal.segment()?.raw() ?? initialHelmState,
    queue: () => conversation.state.queue,
    closed: internal.closed,
    draftKey: internal.draftKey,
    // Host-queued sends wait while a program run holds the conversation; Stop clears them too. A
    // run's classifier step and Pi turn are `running` (also while Pi asks), and Stop then cancels the run.
    // A run waiting on its classifier question runs no turn, yet Stop cancels it too.
    stoppable: () => {
      const state = conversation.state;
      return (
        state.running ||
        state.queue.host.length > 0 ||
        state.classifierQuestion?.runId !== undefined
      );
    },
    submit: (submission) =>
      internal.send(submission.text, {
        whileRunning: submission.whileRunning,
        ...(submission.classifierForm === undefined
          ? {}
          : { classifierForm: submission.classifierForm }),
        ...(submission.pageContext === undefined ? {} : { pageContext: submission.pageContext }),
        ...(submission.applicationNodes === undefined
          ? {}
          : { applicationNodes: submission.applicationNodes }),
        ...(submission.references === undefined ? {} : { references: submission.references }),
        ...(submission.appUse === undefined ? {} : { appUse: submission.appUse }),
      }),
    stop: () => conversation.cancel(),
    command: (command) => {
      const segment = internal.segment();
      return segment === undefined
        ? noConversation(command)
        : segment.channel.command(segment.conversationId, command);
    },
    classifierInput: createClassifierFormInput(),
  };
}

// ---------------------------------------------------------------------------------------------
// ChatRoot
// ---------------------------------------------------------------------------------------------

export interface ChatRootProps {
  /** Nothing renders while undefined. */
  readonly conversation: Conversation | undefined;
  /** The root element's classes (a static literal). */
  readonly class?: string;
  readonly children?: JSX.Element;
}

/**
 * The root of one chat. The server, a hydrating client and a chat without a conversation create the
 * same one `Show` with nothing in it, so server markup and the hydration ids of every sibling stay
 * unchanged; the parts appear once the hydration in progress at the root's creation ended and a
 * conversation is given, once per conversation object.
 */
export function ChatRoot(props: ChatRootProps): JSX.Element {
  // Per instance: a root created during a later claim (a Solid Frame) waits for that claim, even
  // after the document's hydration ended. The server never renders the content.
  const ready = typeof document === "undefined" ? undefined : untrack(transcriptReadiness);
  const shown = (): Conversation | undefined => {
    // Tracked whatever the readiness, so a conversation given while waiting is not missed.
    const conversation = props.conversation;
    return ready !== undefined && ready() ? conversation : undefined;
  };
  return (
    <Show when={shown()} keyed>
      {(conversation: Conversation) => (
        <ConversationChat conversation={conversation} class={props.class}>
          {props.children}
        </ConversationChat>
      )}
    </Show>
  );
}

function ConversationChat(props: {
  readonly conversation: Conversation;
  readonly class?: string | undefined;
  readonly children?: JSX.Element;
}): JSX.Element {
  const controller = conversationController(props.conversation);
  let root!: HTMLElement;
  const view = (
    <section
      ref={root}
      data-chat=""
      data-conversation-transcript={controller.log()?.conversationId ?? ""}
      aria-label="Chat"
      class={props.class ?? "flex min-w-0 flex-col gap-3 text-sm"}
    >
      <ChatProvider controller={controller}>{props.children}</ChatProvider>
    </section>
  );
  const forget = chatHandoff()?.track(root, () => untrack(() => controller.log()?.conversationId));
  if (forget !== undefined) onCleanup(forget);
  return view;
}

// ---------------------------------------------------------------------------------------------
// ChatTranscript
// ---------------------------------------------------------------------------------------------

export interface ChatTranscriptProps {
  /** One line per tool call and no tool result messages; turn groups with tool rows otherwise. */
  readonly compact?: boolean;
  /** `false` leaves notices to another view (Helm's History tab). */
  readonly notices?: boolean;
  /** Full mode: what an empty conversation shows; none when absent. */
  readonly empty?: () => JSX.Element;
  /**
   * `false`: the transcript renders into its host's log element (Helm's scrolling log) instead
   * of its own `role="log"` element. Read once.
   */
  readonly container?: boolean;
  /**
   * With `container={false}`: receives the text of the one live status region
   * (`BuildDetails.tsx:1300-1302`), for the host to place beside its log. With its own log the
   * transcript places the region itself.
   */
  readonly onLiveStatus?: (text: string) => void;
}

/**
 * Messages, tool calls, notices, the question forms this transcript claims and the delivery failure.
 * A mount handle's conversation re-renders its log when the mount switches program.
 */
export function ChatTranscript(props: ChatTranscriptProps): JSX.Element {
  const { controller } = useChat("ChatTranscript");
  const container = untrack(() => props.container) !== false;
  return (
    <Show
      when={controller.log()}
      keyed
      fallback={
        <>
          <Show when={container}>
            <div role="log" aria-live="polite" class="flex min-w-0 flex-col gap-3" />
          </Show>
          <Show when={controller.unresolved()}>
            {(message) => (
              <p role="alert" data-conversation-error="delivery" class="text-xs text-destructive">
                {message()}
              </p>
            )}
          </Show>
        </>
      }
    >
      {(log: ChatLog) => (
        <LogView
          log={log}
          controller={controller}
          compact={props.compact === true}
          notices={props.notices !== false}
          empty={props.empty}
          container={container}
          onLiveStatus={props.onLiveStatus}
        />
      )}
    </Show>
  );
}

/** One followed conversation's log, forms and delivery failure; it holds the transcript's form claim. */
function LogView(props: {
  readonly log: ChatLog;
  readonly controller: ChatController;
  readonly compact: boolean;
  readonly notices: boolean;
  readonly empty: (() => JSX.Element) | undefined;
  readonly container: boolean;
  readonly onLiveStatus: ((text: string) => void) | undefined;
}): JSX.Element {
  const log = props.log;
  const questions = log.questions();
  const sent = useChatSent(props.controller.draftKey);
  // The log shows a sent message once it grows past it (Pi's user message, a classifier record).
  createEffect(
    () => {
      const state = log.state();
      return {
        key: props.controller.draftKey(),
        count: state.messages.length,
        classifier: state.classifierTurn !== null,
      };
    },
    ({ key, count, classifier }) => chatComposerStore().logShows(key, count, classifier),
  );
  const [liveStatus, setLiveStatus] = createSignal("", { ownedWrite: true });
  const reportLiveStatus = (text: string): void => {
    if (props.container) setLiveStatus(text);
    else props.onLiveStatus?.(text);
  };
  // A host's region must not keep this log's words once another log, or none, follows.
  onCleanup(() => props.onLiveStatus?.(""));
  // Tool cards confirm a held change through the host's path (Helm's panel); an application chat
  // has none, so it confirms through its own conversation.
  const host = useContext(OperationConfirmContext);
  const own: ConfirmOperation = async (operationId, choices, renames) =>
    operationConfirmOutcome(
      await props.controller.command(confirmOperationCommand(operationId, choices, renames)),
      (failure) => failureText(failure) ?? "The confirmation was not sent",
    );
  const confirmation = providesOperationConfirm(host) ? host : () => own;
  // A streamed call's preview question is answered through the conversation that shows it, wherever
  // the person may confirm a held change there: `answer_preview` is refused where `confirm_operation` is.
  const answerPreview: AnswerPreview = (command) =>
    sendPreviewAnswer(
      props.controller.answerGate,
      () => props.controller.command(command),
      (failure) => failureText(failure) ?? "The answer was not sent",
    );
  const previewAnswer = () => (confirmation() === null ? null : answerPreview);
  // The reducer keeps the list's identity until it changes, so rows re-read it only then.
  const previewTypeErrors = createMemo(() => log.state().previewTypeErrors);
  // A full transcript reads its user messages' images through the conversation's route, one log's
  // reads in one reader; a compact one, or a chat that reads none, keeps the placeholders.
  const read = props.controller.attachment;
  const images = props.compact || read === undefined ? null : createSentImages(log, read);
  const body = (): JSX.Element => (
    <SentImagesContext value={images}>
      <OperationConfirmContext value={confirmation}>
        <PreviewAnswerContext value={previewAnswer}>
          <QuestionsContext value={questions}>
            <PreviewTypeErrorsContext value={previewTypeErrors}>
              <Transcript
                compact={props.compact}
                messages={log.state().messages}
                tree={log.state().tree}
                classifierWaiting={log.state().classifierWaiting}
                classifierTurnRunning={log.state().classifierTurn !== null}
                classifierTurn={log.state().classifierTurn}
                openQuestions={log.state().openQuestions}
                running={log.state().connection === "running"}
                compacting={compactionRunning(log.state())}
                outgoing={sent()}
                empty={props.empty}
                onClassifierAnswer={log.answerClassifier}
                onClassifierInput={props.controller.classifierInput.report}
                onLiveStatus={reportLiveStatus}
              />
            </PreviewTypeErrorsContext>
          </QuestionsContext>
        </PreviewAnswerContext>
        <Show when={props.notices}>
          <Notices notices={log.state().notices} />
        </Show>
      </OperationConfirmContext>
    </SentImagesContext>
  );
  return (
    <>
      {props.container ? (
        <>
          <div role="log" aria-live="polite" class="flex min-w-0 flex-col gap-3">
            {body()}
          </div>
          <p role="status" data-chat-live-status="" class="sr-only">
            {liveStatus()}
          </p>
        </>
      ) : (
        body()
      )}
      <Show when={log.dialogs !== false}>
        <QuestionDialogs context={questions} />
      </Show>
      <Show when={log.failure()}>
        {(message) => (
          <p role="alert" data-conversation-error="delivery" class="text-xs text-destructive">
            {message()}
          </p>
        )}
      </Show>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// ChatComposer
// ---------------------------------------------------------------------------------------------

/** What a composer's `prepare` hook adds to a message; the chat's picks and page context are the composer's own. */
export interface ChatSendPreparation {
  /** Kept with the pending or failed record and passed to `onRestore` (the chat it was sent in). */
  readonly extra?: JsonValue;
  /** The draft's `extra` once the message left; a present key with `undefined` removes it. Absent: unchanged. */
  readonly draftExtra?: JsonValue | undefined;
}

/** Runs before each send with the draft about to leave: its extras, or null to keep the draft unsent. */
export type ChatSendPrepare = (send: {
  readonly text: string;
  readonly whileRunning: ChatSendMode;
  readonly draft: ChatDraft;
}) => ChatSendPreparation | null | Promise<ChatSendPreparation | null>;

export interface ChatComposerHandle {
  /** The editable surface (`role="textbox"`). */
  readonly input: HTMLElement;
  /** Focuses the input, the caret at `caret` (its last place when undefined). */
  focus(caret?: number): void;
  /**
   * Replaces the draft's text between two offsets with chips for `picks` (none: removes it), as an
   * edit of the person's: one undo step, the caret after it.
   */
  replace(start: number, end: number, picks: readonly ChatPick[]): void;
  /** Sends the draft as Send (or `whileRunning`) would. */
  send(whileRunning?: ChatSendMode): Promise<void>;
  /** Starts Pi for the draft shown, as typing would with `startOnInput`. */
  start(): void;
  /** Opens the file input, with `attachments` (the attach button). */
  chooseFiles(): void;
  /** The refusal the composer's own error line shows below its field; null while none shows. */
  error(): string | null;
}

/** The input's text after a change the person made, a caret move or a blur (a host's completion reads it). */
export interface ChatComposerInputState {
  readonly text: string;
  /** Whether the input has the focus; false once it lost it (its lists close). */
  readonly focused: boolean;
  /** The `@` query before the caret; null when there is none or the input lost focus. */
  readonly mention: MentionQuery | null;
  /** The caret's text offset; null with a selection or none. */
  readonly caret: number | null;
}

const collapsedCaret = (range: { readonly start: number; readonly end: number } | null) =>
  range !== null && range.start === range.end ? range.start : null;

/** Attributes a host adds to an element of a part (Helm's `data-helm-*` marks). */
export type ChatMarks = Readonly<Record<string, string>>;

export interface ChatComposerProps {
  /** Every message is `queue` (routed, host-queued while a turn runs). Full: Steer and Follow-up while Pi runs a turn. */
  readonly compact?: boolean;
  /** The input's accessible name; "Message" by default. */
  readonly label?: string;
  readonly placeholder?: string;
  /** Content at the top of the composer, above its submission rows (editor requests). */
  readonly above?: JSX.Element;
  /** Content in the input's box after the input (Helm's control row). */
  readonly inside?: JSX.Element;
  /** Content below the input's box. */
  readonly below?: JSX.Element;
  /** The `@` and `/` picker, hung from the input box's top edge (`ComposerPicker`); the box paints over its foot. */
  readonly picker?: JSX.Element;
  /**
   * Painted over the input box, after it: a tab rising out of its left wall (Helm's dock chats
   * horn), marked `data-chat-composer-corner`; the card's top-left corner is square under it. The
   * host sets its size on the form as `--chat-composer-corner-height` and `-width`; the ideas row
   * right above keeps its place beside it by them.
   */
  readonly corner?: JSX.Element;
  /** A row below the input's box. */
  readonly toolbar?: JSX.Element;
  /** `false` leaves out the Follow-up and Send buttons beside the input; the host places its own (Helm's control row). */
  readonly actions?: boolean;
  /** `false` leaves send and pick refusals to another view (Helm's command failure line and toolbar). */
  readonly errors?: boolean;
  /** Sending is not possible now (no context yet, a terminal holds the project). */
  readonly disabled?: boolean;
  /**
   * A Send while `disabled` waits and goes once the composer is enabled again, if the same draft
   * still shows (Helm: a chat created on typing whose context has not arrived yet). `onHeld` says
   * when such a Send starts and stops waiting; showing another draft drops it.
   */
  readonly sendWhenEnabled?: boolean;
  readonly onHeld?: (held: boolean) => void;
  /**
   * Typing in a conversation whose Pi is not attached starts it (Helm), once per chat until Pi
   * attaches, so the start overlaps the typing. A refused start leaves the draft as it is: the
   * controller reports it as any command refusal, and Send starts Pi itself. Text typed while
   * `disabled` starts it once the composer is enabled again. Typing in a draft with no
   * conversation calls `onCreate` instead, once until a conversation shows; the host then calls
   * the handle's `start`.
   */
  readonly startOnInput?: boolean;
  /** With `startOnInput`: typing in a draft with no conversation asks the host to create it (Helm). */
  readonly onCreate?: () => void;
  /** The input takes no text now (a new chat is being created). */
  readonly inputDisabled?: boolean;
  /** Screen-reader text describing the input (its keys), linked by `aria-describedby`. */
  readonly hint?: string;
  /**
   * Static class literals of the form, the input's box, the input and a submission row; the part's
   * own by default. The input grows with its text up to the `max-h-*` of its class.
   */
  readonly class?: string;
  readonly fieldClass?: string;
  readonly inputClass?: string;
  readonly recordClass?: string;
  readonly marks?: {
    readonly form?: ChatMarks;
    readonly record?: ChatMarks;
    /** The chips' parts (Helm's pick marks). */
    readonly chips?: ChipMarks;
  };
  /** Shown after a submission row's status (the chat it was sent in). */
  readonly recordDetail?: (record: ChatSubmissionRecord) => JSX.Element;
  /** Runs before the composer's own key handling; `true` consumes the key (completion). */
  readonly onKeyDown?: (event: KeyboardEvent) => boolean | undefined;
  /** Up and Down recall this chat's earlier messages, text only (`composer-recall.ts`), after `onKeyDown`. */
  readonly recall?: boolean;
  /** After the input's text or caret changed by the person (completion). */
  readonly onInput?: (state: ChatComposerInputState) => void;
  readonly prepare?: ChatSendPrepare;
  /** After a send was answered. */
  readonly onSent?: (result: ChatSendResult, record: ChatSubmissionRecord) => void;
  /** A send refused or thrown, with the text the composer's own error shows (for `errors={false}`). */
  readonly onSendFailed?: (text: string) => void;
  /** The draft's `extra` after `record` returns to the composer; the draft's own by default. */
  readonly onRestore?: (
    draft: JsonValue | undefined,
    record: JsonValue | undefined,
  ) => JsonValue | undefined;
  /** Receives the composer's handle once it rendered. */
  readonly handle?: (handle: ChatComposerHandle) => void;
  /** A running dictation's words, shown over the input after the draft (`ChatCardComposer`'s mic). */
  readonly dictation?: Accessor<DictationWords | null>;
  /**
   * The composer takes images and text files (`chat-attachments.ts`): pasted, dropped on the form
   * or chosen through the handle's `chooseFiles` (Helm's own chats). Without it nothing can be
   * attached, and a draft holding attachments still shows them, to be removed, and does not send.
   */
  readonly attachments?: boolean;
}

function submissionId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `send-${String(Date.now())}-${String(Math.random())}`;
}

/** A record's text as its row shows it: its chips spelled. */
const recordText = (record: ChatSubmissionRecord): string =>
  draftDisplayText(pairedDraft(record.text, record.picks ?? []));

function joinedText(first: string, second: string): string {
  return first === "" ? second : `${first}\n${second}`;
}

/** `draft` with `extra` in place of its own (none when undefined). */
function withDraftExtra(draft: ChatDraft, extra: JsonValue | undefined): ChatDraft {
  const { extra: _, ...rest } = draft;
  return extra === undefined ? rest : { ...rest, extra };
}

/** `draft` holding `attachments` (the field left out when none). */
function withAttachments(draft: ChatDraft, attachments: readonly PreparedAttachment[]): ChatDraft {
  const { attachments: _, ...rest } = draft;
  return attachments.length === 0 ? rest : { ...rest, attachments };
}

/** Whether all of `record`'s attachments fit beside `draft`'s (`fitAttachments`). */
function recordFits(draft: ChatDraft, record: ChatSubmissionRecord): boolean {
  const incoming = record.attachments ?? [];
  return fitAttachments(draft.attachments ?? [], incoming).added.length === incoming.length;
}

const SUBMISSION_LABEL = {
  failed: "Submission failed",
  unconfirmed: "Submission unconfirmed",
} as const;

/**
 * The message input over this conversation's draft in the page's composer store. Enter sends,
 * Shift+Enter breaks the line. A sent message leaves the input at once, so text typed meanwhile
 * stays. One sent while no turn runs shows at once as the person's bubble at the end of the
 * transcript (`ChatComposerStore.sent`) until the log holds a new message or a classifier turn, or
 * its send is refused. A pending message no send of this page owns
 * (one sent before a reload) shows as unconfirmed and can be restored; a refusal shows as coded
 * text and returns the message to the input when a mounted composer shows its draft and the draft
 * has no text and no failed submission, else keeps it as a failed submission. Either can
 * be restored to the input. Send is disabled only while a message of this draft is sending from
 * this page. A draft whose key changed while `prepare` ran is not sent. A model the draft holds
 * is set before a message while no turn runs, and once Pi starts by other means; a refused
 * start or set sends nothing. The draft's picks while the chat shows them (`ChatPicks`), and
 * automatic page context while the chat's `ChatPageContext` is on, go with the message as its page
 * context; a chat without either sends none. While the chat's `ChatAppUse` is off, the message says
 * the agent cannot use the app. The picks sent stay with its record and return on
 * restore. Focusing the composer makes this chat the page's picker owner.
 * Closed: a notice instead.
 */
export function ChatComposer(props: ChatComposerProps): JSX.Element {
  const { controller, fields, picks } = useChat("ChatComposer");
  const store = chatComposerStore();
  const compact = untrack(() => props.compact) === true;
  const draft = useChatDraft(controller.draftKey);
  const sending = (): boolean => draft().pending.some((record) => store.inFlight(record.id));
  // How the sending message went: Follow-up or Send shows `loading`, the other waits disabled.
  const [sentAs, setSentAs] = createSignal<ChatSendMode>("queue", { ownedWrite: true });
  const sendingAs = (mode: "follow-up" | "send"): boolean =>
    sending() && (sentAs() === "follow-up") === (mode === "follow-up");
  // A pending record this page is sending waits for its answer; one it is not (sent before a
  // reload) is unconfirmed: its send may or may not have arrived.
  const records = createMemo((): readonly ChatSubmissionRecord[] => [
    ...draft().pending,
    ...draft().failed,
  ]);
  const failed = (record: ChatSubmissionRecord): boolean => draft().failed.includes(record);
  // A flight ends only in `answered`, which the settling draft update follows, so this stays current.
  const recordState = (record: ChatSubmissionRecord): "failed" | "sending" | "unconfirmed" =>
    failed(record) ? "failed" : store.inFlight(record.id) ? "sending" : "unconfirmed";
  // A message on its way shows in the transcript, not here.
  const recordRows = createMemo(() =>
    records().filter((record) => recordState(record) !== "sending"),
  );
  const steers = (): boolean => !compact && steersRunningTurn(fields);
  const [error, setError] = createSignal<string | null>(null, { ownedWrite: true });
  // A refusal of this composer's own: in its error line, or the host's (`errors={false}`).
  const refuse = (text: string): void => {
    setError(text);
    props.onSendFailed?.(text);
  };
  // Attachments: what the last add of each draft left out, until that draft's next add or send.
  // Kept per draft, so an add that lands while another draft shows says so when its draft shows.
  const [addNotices, setAddNotices] = createSignal<ReadonlyMap<ChatDraftKey, readonly string[]>>(
    new Map(),
    { ownedWrite: true },
  );
  const setAttachNotices = (key: ChatDraftKey, notices: readonly string[]): void => {
    setAddNotices((current) => {
      if (notices.length === 0 && !current.has(key)) return current;
      const next = new Map(current);
      if (notices.length === 0) next.delete(key);
      else next.set(key, notices);
      return next;
    });
  };
  const attachNotices = (): readonly string[] => addNotices().get(controller.draftKey()) ?? [];
  let composerMounted = true;
  onCleanup(() => {
    composerMounted = false;
  });
  // The file chooser: a detached input made per opening, so the form holds no hidden control.
  const chooseFiles = (): void => {
    if (!attachable()) return;
    const picker = document.createElement("input");
    picker.type = "file";
    picker.multiple = true;
    picker.addEventListener("change", () => void addFiles([...(picker.files ?? [])]), {
      once: true,
    });
    picker.click();
  };
  const attachable = (): boolean => props.attachments === true;
  /**
   * Prepares `files` and appends what fits to the draft they were added in (where it moved to,
   * after a `move`), fitted against that draft as it is then.
   */
  const addFiles = async (files: readonly File[]): Promise<void> => {
    if (files.length === 0) return;
    const add = store.startAdd(untrack(controller.draftKey));
    try {
      const prepared = await addAttachments(() => store.get(add.key()).attachments ?? [], files);
      let left: readonly string[] = [];
      store.update(add.key(), (draftNow) => {
        const fitted = joinAttachments(draftNow.attachments ?? [], prepared.added);
        left = fitted.notices;
        if (fitted.added.length === 0) return draftNow;
        return withAttachments(draftNow, [...(draftNow.attachments ?? []), ...fitted.added]);
      });
      // Notices name this add's files: shown while its draft is the one shown.
      if (composerMounted)
        setAttachNotices(add.key(), [
          ...prepared.notices,
          ...left.filter((notice) => !prepared.notices.includes(notice)),
        ]);
    } finally {
      add.done();
    }
  };
  const removeAttachment = (item: PreparedAttachment): void => {
    store.update(untrack(controller.draftKey), (draftNow) =>
      withAttachments(
        draftNow,
        (draftNow.attachments ?? []).filter((kept) => kept !== item),
      ),
    );
    editor?.focus();
  };
  // Paste in the capture phase, before the editor inserts the clipboard's text: files the paste
  // rule attaches replace the text paste.
  const pasted = (event: ClipboardEvent): void => {
    if (!attachable() || event.clipboardData === null) return;
    const files = pastedAttachments(
      [...event.clipboardData.files],
      event.clipboardData.getData("text/plain"),
    );
    if (files === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    void addFiles(files);
  };
  // The editor's input already refuses a drop's text; files dropped anywhere on the form attach.
  const draggedFiles = (event: DragEvent): boolean =>
    attachable() && event.dataTransfer?.types.includes("Files") === true;
  // The editor shown now: the view's `Show` makes a new one when it shows again.
  let input!: HTMLElement;
  let editor: ComposerEditor | undefined;
  // The store knows which draft this composer shows while its conversation is open.
  let shownKey: ChatDraftKey | undefined;
  let release: (() => void) | undefined;
  const show = (next: ChatDraftKey | undefined): void => {
    if (next === shownKey) return;
    release?.();
    shownKey = next;
    release = next === undefined ? undefined : store.showing(next);
  };
  const showsKey = (): ChatDraftKey | undefined =>
    controller.closed() ? undefined : controller.draftKey();
  show(untrack(showsKey));
  createEffect(showsKey, show);
  onCleanup(() => release?.());
  // Pi started by other means (Start, a classifier handoff) takes the held model too.
  createEffect(
    () =>
      fields.attachment === "browser" &&
      controller.conversationId() !== null &&
      draft().model !== undefined,
    (pending) => {
      if (pending) void applyDraftModel(controller, untrack(controller.draftKey));
    },
  );
  // The chat whose Pi typing started; forgotten once Pi attaches, so a later stop starts it again.
  let startedOnInput: ChatDraftKey | undefined;
  createEffect(
    () => fields.attachment === "browser",
    (attached) => {
      if (attached) startedOnInput = undefined;
    },
  );
  // The draft typed into while the composer was disabled (Helm restoring its chat): its start runs
  // once the composer is enabled again.
  let typedWhileDisabled: ChatDraftKey | undefined;
  let sentWhileDisabled: { readonly key: ChatDraftKey; readonly mode: ChatSendMode } | undefined;
  const hold = (next: { readonly key: ChatDraftKey; readonly mode: ChatSendMode } | undefined) => {
    const changed = (sentWhileDisabled === undefined) !== (next === undefined);
    sentWhileDisabled = next;
    if (changed) props.onHeld?.(next !== undefined);
  };
  createEffect(controller.draftKey, (key) => {
    if (sentWhileDisabled !== undefined && sentWhileDisabled.key !== key) hold(undefined);
  });
  onCleanup(() => hold(undefined));
  // The draft whose typing asked the host to create its conversation; Pi starts once it exists.
  let createdOnInput: ChatDraftKey | undefined;
  const startOnInput = (text: string): void => {
    const key = untrack(controller.draftKey);
    const state = untrack(controller.state);
    if (untrack(() => props.startOnInput) !== true || text.trim() === "") return;
    if (untrack(controller.conversationId) === null) {
      if (createdOnInput === key || props.onCreate === undefined) return;
      createdOnInput = key;
      props.onCreate();
      return;
    }
    if (untrack(() => props.disabled) === true) {
      typedWhileDisabled = key;
      return;
    }
    if (
      startedOnInput === key ||
      untrack(controller.conversationId) === null ||
      state.attachment === "browser" ||
      state.connection === "starting" ||
      programEndedRefusal(state) !== undefined
    )
      return;
    startedOnInput = key;
    // A held model starts Pi in the attempt a Send shares, so nothing is sent twice.
    void (store.get(key).model === undefined
      ? controller.command({ type: "start" })
      : applyDraftModel(controller, key));
  };
  // A conversation exists now: a later blank chat's typing asks again.
  createEffect(controller.conversationId, (id) => {
    if (id !== null) createdOnInput = undefined;
  });
  createEffect(
    () => props.disabled === true,
    (disabled) => {
      if (disabled) return;
      const key = untrack(controller.draftKey);
      const typed = typedWhileDisabled;
      typedWhileDisabled = undefined;
      const held = sentWhileDisabled;
      hold(undefined);
      if (held?.key === key) void send(held.mode);
      else if (typed === key) startOnInput(store.get(key).text);
    },
  );

  const restoredExtra = (
    draftExtra: JsonValue | undefined,
    recordExtra: JsonValue | undefined,
  ): JsonValue | undefined =>
    props.onRestore === undefined ? draftExtra : props.onRestore(draftExtra, recordExtra);
  /**
   * `draft` with `record`'s text joined to `text`, its picks and attachments after the draft's, and
   * its extra restored. The caller checked that the attachments fit (`recordFits`).
   */
  const restored = (draft: ChatDraft, record: ChatSubmissionRecord, text: string): ChatDraft =>
    withAttachments(
      withDraftExtra(
        picks.restore({ ...draft, text }, record),
        restoredExtra(draft.extra, record.extra),
      ),
      [...(draft.attachments ?? []), ...(record.attachments ?? [])],
    );
  const busy = (key: ChatDraftKey): boolean =>
    store.get(key).pending.some((record) => store.inFlight(record.id));
  const send = async (whileRunning: ChatSendMode): Promise<void> => {
    const key = untrack(controller.draftKey);
    const current = store.get(key);
    if (current.text.trim() === "" || busy(key)) return;
    // Enter reaches this check, not only the buttons: an attachment still preparing holds the send.
    const ready = attachmentsToSend(current.attachments ?? [], store.adding(key));
    if (!ready.ok) {
      refuse(ready.message);
      return;
    }
    if ((current.attachments?.length ?? 0) > 0 && untrack(() => props.attachments) !== true) {
      refuse("Remove the attachments: this chat takes none.");
      return;
    }
    if (untrack(() => props.disabled) === true) {
      if (untrack(() => props.sendWhenEnabled) === true) hold({ key, mode: whileRunning });
      return;
    }
    setError(null);
    let prepared: ChatSendPreparation | null = {};
    const prepare = props.prepare;
    if (prepare !== undefined) {
      try {
        const value = prepare({ text: current.text, whileRunning, draft: current });
        prepared = value instanceof Promise ? await value : value;
      } catch (failure) {
        setError(errorText(failure));
        return;
      }
      if (prepared === null) return;
    }
    const preparation: ChatSendPreparation = prepared;
    // `submit` addresses the controller's conversation now: a key that changed while `prepare`
    // waited belongs to another conversation, so the draft stays unsent under its own key.
    if (untrack(controller.draftKey) !== key) return;
    // The page goes as it is now: the draft's picks, and automatic context while the switch is on.
    // A pick that cannot go (stale, over the cap, no page) keeps the draft unsent with the reason.
    const pageDraft = store.get(key);
    let page = picks.prepare(pageDraft);
    if (page === null) return;
    // The held model is set first; a refused start or set keeps the draft unsent.
    if (
      store.get(key).model !== undefined &&
      untrack(controller.conversationId) !== null &&
      untrack(controller.state).connection !== "running"
    ) {
      const applied = await applyDraftModel(controller, key);
      // A key that changed meanwhile shows another chat: its draft and model stay where they were.
      if (untrack(controller.draftKey) !== key) return;
      if (!applied.ok) {
        setError(failureText(applied.failure));
        return;
      }
    }
    // A prepare that waited may have seen the text change: the message is what the draft holds now,
    // its chips spelled from the same draft.
    const latest = store.get(key);
    if (latest.text.trim() === "" || busy(key)) return;
    // Checked again: an add may have started, or attachments changed, while `prepare` waited.
    const attached = attachmentsToSend(latest.attachments ?? [], store.adding(key));
    if (!attached.ok) {
      refuse(attached.message);
      return;
    }
    if (latest !== pageDraft) page = picks.prepare(latest);
    if (page === null) return;
    const sentPicks = page.picks;
    const sentAttachments = latest.attachments ?? [];
    const { images, files } = attached.value;
    const record: ChatSubmissionRecord = Object.freeze({
      id: submissionId(),
      text: latest.text,
      ...(sentPicks.length === 0 ? {} : { picks: sentPicks }),
      ...(preparation.extra === undefined ? {} : { extra: preparation.extra }),
      ...(sentAttachments.length === 0 ? {} : { attachments: sentAttachments }),
    });
    store.sending(key, record.id);
    setSentAs(whileRunning);
    const before = untrack(controller.state);
    // A message sent while a turn runs waits in a queue, which shows it.
    if (before.connection !== "running" && before.classifierTurn === null)
      store.sent(key, { id: record.id, text: recordText(record), after: before.messages.length });
    // The chips and attachments sent leave the draft with its text; one added since stays for the
    // next message.
    store.update(key, (draftNow) => {
      const sent = withChips(
        withAttachments(
          { ...draftNow, pending: [...draftNow.pending, record] },
          (draftNow.attachments ?? []).filter((item) => !sentAttachments.includes(item)),
        ),
        pairedDraft(
          "",
          (draftNow.picks ?? []).filter((pick) => !sentPicks.includes(pick)),
        ),
      );
      return "draftExtra" in preparation ? withDraftExtra(sent, preparation.draftExtra) : sent;
    });
    const state = untrack(controller.state);
    const classifierForm = controller.classifierInput.attach(
      openClassifierQuestion(state.messages, state.classifierWaiting),
    );
    let result: ChatSendResult | undefined;
    let thrown: string | undefined;
    try {
      result = await controller.submit({
        text: page.message,
        whileRunning,
        ...(classifierForm === undefined ? {} : { classifierForm }),
        ...(page.pageContext === undefined ? {} : { pageContext: page.pageContext }),
        ...(page.applicationNodes === undefined ? {} : { applicationNodes: page.applicationNodes }),
        ...(page.references === undefined ? {} : { references: page.references }),
        ...(page.appUse === undefined ? {} : { appUse: page.appUse }),
        ...(images.length === 0 ? {} : { images }),
        ...(files.length === 0 ? {} : { files }),
      });
    } catch (failure) {
      thrown = errorText(failure);
    }
    const ok = result?.ok === true;
    if (ok && composerMounted) setAttachNotices(key, []);
    if (!ok) {
      store.unsent(record.id);
      const failure = thrown ?? refusalText(result as Exclude<ChatSendResult, { ok: true }>);
      setError(failure);
      props.onSendFailed?.(failure);
    }
    // Settled into whichever draft holds the record now (it may have moved), also after this composer unmounted.
    const holder = store.answered(record.id);
    if (holder !== undefined) {
      store.update(holder, (draftNow) => {
        if (!draftNow.pending.some((item) => item.id === record.id)) return draftNow;
        const pending = draftNow.pending.filter((item) => item.id !== record.id);
        if (ok) return { ...draftNow, pending };
        // Back into the input only where a composer shows this draft, it holds no typed text
        // (chips picked meanwhile stay first) and the attachments fit beside any added meanwhile;
        // a draft the user left keeps it as a failed submission to restore.
        if (
          store.shown(holder) &&
          withoutChipMarks(draftNow.text).trim() === "" &&
          draftNow.failed.length === 0 &&
          recordFits(draftNow, record)
        ) {
          return restored({ ...draftNow, pending }, record, joinedText(draftNow.text, record.text));
        }
        return { ...draftNow, pending, failed: [...draftNow.failed, record] };
      });
    }
    if (result !== undefined) {
      picks.sent(result, record);
      props.onSent?.(result, record);
    }
  };
  const restore = (record: ChatSubmissionRecord): void => {
    if (!recordFits(store.get(untrack(controller.draftKey)), record)) {
      refuse("Remove attachments to restore this message.");
      return;
    }
    store.update(untrack(controller.draftKey), (draftNow) =>
      restored(
        {
          ...draftNow,
          pending: draftNow.pending.filter((item) => item.id !== record.id),
          failed: draftNow.failed.filter((item) => item.id !== record.id),
        },
        record,
        joinedText(draftNow.text, record.text),
      ),
    );
    queueMicrotask(() => editor?.focus(store.get(untrack(controller.draftKey)).text.length));
  };
  // Prompt recall's round and the draft it runs in. Leaving that draft (another chat, unmount)
  // while it still shows a recalled message puts back the draft the round began from.
  let recall: PromptRecall | null = null;
  let recallIn: ChatDraftKey | undefined;
  const endRecall = (): void => {
    const round = recall;
    recall = null;
    if (recallIn === undefined) return;
    store.update(recallIn, (draftNow) => {
      const own = recallLeft(round, draftChips(draftNow));
      return own === null ? draftNow : withChips(draftNow, own);
    });
  };
  createEffect(controller.draftKey, (key) => {
    if (key !== recallIn) endRecall();
  });
  onCleanup(endRecall);
  const recallPrompt = (event: KeyboardEvent): boolean => {
    if (untrack(() => props.recall) !== true || editor === undefined) return false;
    const key = untrack(controller.draftKey);
    const current = draftChips(store.get(key));
    const result = recallKey(
      key === recallIn ? recall : null,
      {
        key: event.key,
        modified: event.altKey || event.ctrlKey || event.metaKey || event.shiftKey,
        selection: selectionOffsets(input),
      },
      current,
      () => recallablePrompts(untrack(controller.state).messages),
    );
    recall = result.recall;
    recallIn = key;
    if (result.show === undefined) return false;
    event.preventDefault();
    const { draft: shown, caret, caretOnly } = result.show;
    // The editor shows a changed draft at `land`'s caret, as one undo step. Storage keeps the
    // round's own draft while any recalled message shows (`composer-recall.ts`).
    if (caretOnly) editor.focus(caret);
    else {
      editor.land(caret);
      store.update(key, (draftNow) => withChips(draftNow, shown), recallStandIn(result.recall));
    }
    return true;
  };
  const shownError = (): string | null => picks.error() ?? error();
  const enter = (event: KeyboardEvent): ChatSendMode =>
    compact ? "queue" : event.altKey ? "follow-up" : "steer";
  const view = (
    <Show when={!controller.closed()} fallback={<ClosedNotice />}>
      <form
        data-conversation-composer=""
        {...props.marks?.form}
        class={props.class ?? "flex min-w-0 flex-1 flex-col gap-1"}
        onFocusIn={() => {
          picks.focus();
          picks.refresh();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void send(compact ? "queue" : "steer");
        }}
        ref={(form: HTMLFormElement) => {
          form.addEventListener("paste", pasted, { capture: true });
        }}
        onDragOver={(event: DragEvent) => {
          if (draggedFiles(event)) event.preventDefault();
        }}
        onDrop={(event: DragEvent) => {
          if (!draggedFiles(event)) return;
          event.preventDefault();
          void addFiles([...(event.dataTransfer?.files ?? [])]);
        }}
      >
        {props.above}
        <For each={recordRows()}>
          {(record) => (
            <div
              data-conversation-submission={recordState(record)}
              {...props.marks?.record}
              class={props.recordClass ?? "rounded-md border border-border p-2 text-xs"}
            >
              <span>{SUBMISSION_LABEL[failed(record) ? "failed" : "unconfirmed"]}</span>
              {props.recordDetail?.(record)}
              <p class="whitespace-pre-wrap break-words">{recordText(record)}</p>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-conversation-action="restore"
                onClick={() => restore(record)}
              >
                Restore to composer
              </Button>
            </div>
          )}
        </For>
        {/* Only its children take the pointer, whatever the form's class gives its own children: a
          corner's row beside the corner lets presses through to what is under it (the dock's
          log, under the floating composer). */}
        <div
          data-chat-composer-field-row=""
          class="pointer-events-none! relative flex flex-col *:pointer-events-auto"
        >
          {props.picker}
          <div class={props.fieldClass ?? "relative flex items-end gap-2"}>
            <Show when={(draft().attachments?.length ?? 0) > 0}>
              <ComposerAttachments
                attachments={draft().attachments ?? []}
                onRemove={removeAttachment}
              />
            </Show>
            <Show when={attachNotices().length > 0 ? attachNotices() : null}>
              {(notices) => (
                <p
                  role="status"
                  data-conversation-attachment-notice=""
                  class="px-2 text-xs text-muted-foreground"
                >
                  {notices().join(" ")}
                </p>
              )}
            </Show>
            <ComposerInput
              draft={() => draftChips(draft())}
              draftKey={controller.draftKey}
              label={props.label ?? "Message"}
              placeholder={props.placeholder}
              hint={props.hint}
              class={props.inputClass}
              marks={props.marks?.chips}
              dictation={props.dictation}
              disabled={props.inputDisabled === true}
              ref={(shown, element) => {
                editor = shown;
                input = element;
              }}
              change={(chips) => {
                store.update(untrack(controller.draftKey), (draftNow) =>
                  withChips(draftNow, chips),
                );
                startOnInput(chips.text);
              }}
              mention={(mention) =>
                props.onInput?.({
                  text: store.get(untrack(controller.draftKey)).text,
                  focused: input.ownerDocument.activeElement === input,
                  mention,
                  caret: collapsedCaret(selectionOffsets(input)),
                })
              }
              keydown={(event) => props.onKeyDown?.(event) === true || recallPrompt(event)}
              submit={(event) => void send(enter(event))}
            />
            {props.inside}
            <Show when={props.actions !== false}>
              <Show when={steers()}>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-conversation-action="follow-up"
                  title="Follow-up (Alt+Enter)"
                  disabled={sendingAs("send") || props.disabled === true}
                  loading={sendingAs("follow-up")}
                  onClick={() => void send("follow-up")}
                >
                  Follow-up
                </Button>
              </Show>
              <Button
                type="submit"
                size="sm"
                disabled={sendingAs("follow-up") || props.disabled === true}
                loading={sendingAs("send")}
                data-conversation-action="send"
                title={compact ? undefined : steers() ? "Steer (Enter)" : "Send (Enter)"}
              >
                {steers() ? "Steer" : "Send"}
              </Button>
            </Show>
          </div>
          {props.corner}
        </div>
        {props.below}
        {props.toolbar}
        <Show when={props.errors !== false ? shownError() : null}>
          {(message) => (
            <p role="alert" data-conversation-error="send" class="text-xs text-destructive">
              {message()}
            </p>
          )}
        </Show>
      </form>
    </Show>
  );
  props.handle?.(
    Object.freeze({
      get input() {
        return input;
      },
      focus: (caret?: number) => editor?.focus(caret),
      replace: (start: number, end: number, picks: readonly ChatPick[]) =>
        editor?.replaceWithChips(start, end, picks),
      send: (whileRunning?: ChatSendMode) => send(whileRunning ?? (compact ? "queue" : "steer")),
      start: () => startOnInput(store.get(untrack(controller.draftKey)).text),
      chooseFiles,
      error: () => (props.errors !== false ? shownError() : null),
    }),
  );
  return view;
}

function ClosedNotice(): JSX.Element {
  return (
    <p role="status" data-conversation-closed="" class="text-xs text-muted-foreground">
      This chat view is closed.
    </p>
  );
}

// ---------------------------------------------------------------------------------------------
// ChatCardComposer
// ---------------------------------------------------------------------------------------------

/** The card's own controls, for a host's marks (Helm's `data-helm-action`). */
export type ChatCardAction =
  | "attach"
  | "send"
  | "stop"
  | "send-options"
  | "follow-up"
  | "message-settings"
  | "next-step"
  | "dictate"
  | "dictation-cancel"
  | "dictation-finish"
  | "dictation-on-device"
  | "dictation-pack"
  | "dictation-start";

export interface ChatCardComposerProps {
  /** Every message is `queue`: no pickers, picks, settings or Follow-up. */
  readonly compact?: boolean;
  /** The input's accessible name; "Message" by default. */
  readonly label?: string;
  /** The placeholder while a message starts a turn; "Send a message…" by default. */
  readonly placeholder?: string;
  /** Above the card, after the ideas (Helm's editor request). */
  readonly above?: JSX.Element;
  /**
   * Ideas the row offers while the chat has no message and no ideas of its own (`rowIdeas`):
   * Helm's starter ideas.
   */
  readonly ideas?: readonly HelmNextStepV1[] | undefined;
  /** Below the card. */
  readonly below?: JSX.Element;
  /** The `@` and `/` picker over the card's top edge (Helm's). */
  readonly picker?: JSX.Element;
  /** Over the card, after it: a tab on its top edge (`ChatComposer`'s `corner`). */
  readonly corner?: JSX.Element;
  readonly toolbar?: JSX.Element;
  /** Static class literals of the form and a submission row; the card's own by default. */
  readonly class?: string;
  readonly recordClass?: string;
  readonly recordDetail?: (record: ChatSubmissionRecord) => JSX.Element;
  readonly marks?: {
    readonly form?: ChatMarks;
    readonly record?: ChatMarks;
    readonly action?: (action: ChatCardAction) => ChatMarks;
    readonly picks?: ChatPicksMarks;
  };
  /** The settings routes the pickers read; the page's by default. */
  readonly settings?: SettingsChannel | undefined;
  /** The model picker's Sign in, for a host that signs in itself (`ChatModelPicker`'s `onSignIn`). */
  readonly onSignIn?: (() => void) | undefined;
  /**
   * Folded (Helm's collapsed dock): the same controls row and input height without the card's
   * fill, border or shadow, the input one line high but growing with a multi-line draft up to the
   * open card's limit (`max-h-40`). The rows above the card and the record rows
   * still show; the composer stays mounted, so unfolding keeps the draft and caret.
   */
  readonly folded?: boolean;
  /** The host's resting state (`ChatCardRest`), read at mount; `folded`, it counts as "off". */
  readonly rest?: ChatCardRest | undefined;
  /**
   * The card stands on the screen's bottom edge (Helm's dock): it has no bottom corners or bottom
   * border, and its bottom padding holds the safe area. Off while the dock floats.
   */
  readonly bottomEdge?: boolean;
  /** Sending is not possible now (no context yet). */
  readonly disabled?: boolean;
  /** A Send while `disabled` goes once it clears (`ChatComposer`'s `sendWhenEnabled`). */
  readonly sendWhenEnabled?: boolean;
  /** The host refuses a send now whatever the draft holds (Helm: a classifier turn runs). */
  readonly refusesSend?: boolean;
  /** A first send is creating the chat: the input takes no text and the button reads "Starting…". */
  readonly creating?: boolean;
  readonly startOnInput?: boolean;
  /** Typing in a draft with no conversation (`ChatComposer`'s `onCreate`). */
  readonly onCreate?: () => void;
  /** `false` leaves send refusals to another view; `error` then shows in the control row. */
  readonly errors?: boolean;
  /** A host error shown in the control row (Helm: a blank chat's start, a pick refusal). */
  readonly error?: string | null;
  /**
   * The host clears `error`: the person pressed its Dismiss (`"dismiss"`: the error shown), or
   * changed the draft since it showed (`"edit"`: every error the line could show; `clearsOnEdit` in
   * `ChatCardComposer`). Read at mount; without it the line has no Dismiss and stays until the
   * host clears it.
   */
  readonly onDismissError?: (by: "dismiss" | "edit") => void;
  readonly onKeyDown?: (event: KeyboardEvent) => boolean | undefined;
  /** Up and Down recall earlier messages (Helm). */
  readonly recall?: boolean;
  readonly onInput?: (state: ChatComposerInputState) => void;
  readonly prepare?: ChatSendPrepare;
  /** After a send was answered, while the card is mounted. */
  readonly onSent?: (result: ChatSendResult) => void;
  /** A send refused or thrown, with its text, while the card is mounted. */
  readonly onSendFailed?: (text: string) => void;
  readonly handle?: (handle: ChatComposerHandle) => void;
  /** The mic's recognizer, meter and language; the page's by default (`dictation-controls.tsx`). */
  readonly dictation?: ChatDictationOptions;
  /** The card takes images and text files, with an attach button (`ChatComposer`'s `attachments`). */
  readonly attachments?: boolean;
}

/**
 * `ChatComposer` as EmDash Build's composer card (`Composer.tsx`, `ChatPanel.tsx`): one rounded
 * card holds the growing input and the control row, with round Stop and Send buttons. Full: the
 * picks, the route and model pickers, "Select element" and the Additional settings popover around
 * the page-context and app-use switches sit in the row. While Pi runs a turn the primary button is Steer and
 * reads "Message queued" briefly once a send is queued (`composer-acknowledgement.ts`); Follow-up
 * is Alt+Enter and an item in the button's menu. Focus returns to the input after a send and
 * after Stop. Full: above the card, the service's next-step ideas fill the draft (`next-steps.ts`). Where the page has a speech
 * recognizer, a mic after the context ring dictates into the end of the draft
 * (`dictation-controls.tsx`), and full, the Additional settings popover holds its Dictation row; a
 * dictation never sends.
 */
/**
 * The composer card's field: the rounded card around the input and the control row. Its fill is
 * `--chat-message-fill`, which the person's message bubbles share (Helm sets a tint of its
 * `sidebar`), else `background`. Under a corner (`ChatComposer`'s) its top-left corner is square.
 */
export const CARD_FIELD_CLASS =
  "peer/composer-field relative flex flex-col rounded-[20px] has-[+[data-chat-composer-corner]]:rounded-tl-none border border-border bg-[var(--chat-message-fill,var(--color-background))] p-2 shadow-[0_1px_2px_oklch(0_0_0/0.04),0_10px_28px_-14px_oklch(0_0_0/0.22)] transition-[background-color,box-shadow,border-color] duration-150 focus-within:border-[color-mix(in_oklab,var(--color-border),var(--color-foreground)_8%)] focus-within:shadow-[0_1px_2px_oklch(0_0_0/0.045),0_10px_28px_-14px_oklch(0_0_0/0.25)] dark:focus-within:shadow-[0_1px_2px_oklch(1_0_0/0.025),0_10px_28px_-14px_oklch(1_0_0/0.08)]";

/**
 * The folded field (Helm's collapsed dock): the card's geometry without its fill, border or
 * shadow, since the dock's sheet behind it takes the fill.
 */
export const FOLDED_FIELD_CLASS =
  "relative flex flex-col rounded-[20px] border border-transparent bg-transparent px-2 pt-2 pb-[11px] shadow-none transition-[background-color,box-shadow,border-color] duration-150";

export function ChatCardComposer(props: ChatCardComposerProps): JSX.Element {
  const { controller, fields, picks, runStop } = useChat("ChatCardComposer");
  const compact = untrack(() => props.compact) === true;
  const store = chatComposerStore();
  const draft = useChatDraft(controller.draftKey);
  // The Additional settings popover offers the page-context and app-use switches, mounted only while
  // open: the settings apply whether it is open or not.
  if (!compact) {
    picks.mountPageContext();
    picks.mountAppUse();
  }
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  let composer: ChatComposerHandle | undefined;
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });
  // A Send waiting for the chat's context (`sendWhenEnabled`) shows as a create does.
  const [held, setHeld] = createSignal(false, { ownedWrite: true });
  const creating = (): boolean => props.creating === true || held();
  const sending = (): boolean => draft().pending.some((record) => store.inFlight(record.id));
  const adding = useChatAdding(controller.draftKey);
  const steers = (): boolean => !compact && steersRunningTurn(fields);
  const running = (): boolean => !compact && fields.connection === "running";
  // Dictation lands at the end of the draft as one change (one undo step), in the draft of the chat
  // it started in. Another chat or a composer that takes no input cancels a dictation, unless
  // Finish was pressed: that text is kept and lands when the recognizer answers. The store is the
  // page's, so a card that unmounts while finishing still commits (the session outlives it).
  let dictationKey = untrack(controller.draftKey);
  const dictation = createComposerDictation(
    untrack(() => props.dictation),
    (text) => {
      store.update(dictationKey, (current) => ({
        ...current,
        text: appendDictation(current.text, withoutChipMarks(text)),
      }));
    },
  );
  const dictationBlocked = (): boolean => creating() || props.disabled === true;
  const dictationActive = (): boolean => dictation?.active() === true;
  if (dictation !== null) {
    createEffect(
      () => ({
        key: controller.draftKey(),
        blocked: dictationBlocked(),
        phase: dictation.snapshot().state.phase,
      }),
      ({ key, blocked, phase }) => {
        const action = dictationContextAction(phase, key !== dictationKey, blocked);
        if (action === "cancel") dictation.session.cancel();
        else if (action === "rebind") {
          dictation.session.clearMessage();
          dictationKey = key;
        }
      },
    );
  }
  // While dictating, Escape cancels it and Enter finishes it; neither sends. The host's keys run
  // first: Escape or Enter on Helm's open `@` list is the list's.
  const dictationKeyDown = (event: KeyboardEvent): boolean => {
    if (dictation === null) return false;
    const action = dictationKeyAction(event, dictation.snapshot().state.phase);
    if (action === null) return false;
    if (action === "cancel") dictation.session.cancel();
    else dictation.session.finish();
    event.preventDefault();
    return true;
  };
  const unsendable = (): boolean =>
    creating() ||
    dictationActive() ||
    draft().text.trim() === "" ||
    sending() ||
    adding() ||
    props.disabled === true ||
    props.refusesSend === true;
  const [acknowledged, setAcknowledged] = createSignal(false, { ownedWrite: true });
  const acknowledgement = queuedAcknowledgement(setAcknowledged);
  onCleanup(() => acknowledgement.dispose());
  const action = createMemo(() =>
    primaryAction({
      acknowledged: acknowledged(),
      text: draft().text,
      creating: creating(),
      steers: steers(),
    }),
  );
  const mark = (name: ChatCardAction): ChatMarks | undefined => props.marks?.action?.(name);
  // Focus returns to the input after a send (`ChatPanel.tsx:572`) once it is answered, unless the
  // person moved it out of the composer meanwhile. A menu's close refocuses its trigger, so a
  // Follow-up from the menu also refocuses the input after the close.
  const focusInput = (): void => {
    const input = composer?.input;
    if (!mounted || input === undefined) return;
    const active = input.ownerDocument.activeElement;
    const form = input.closest("form");
    if (active === null || active === input.ownerDocument.body || form?.contains(active))
      composer?.focus();
  };
  let focusAfterMenu = false;
  // A send answered after this card unmounted (`ChatComposer` settles it anyway) changes nothing here.
  // A host that rests the card (`rest` not "off") keeps the focus after an accepted send: the send
  // ends the person's turn at the card, and the host lowers it. A refused one returns to the input.
  const onSent = (result: ChatSendResult): void => {
    if (!mounted) return;
    acknowledgement.sent(result);
    props.onSent?.(result);
    if (!result.ok || untrack(restState) === "off") focusInput();
  };
  const stop = (): void => {
    acknowledgement.clear();
    void runStop();
    composer?.focus();
  };
  const fill = (text: string): void => {
    store.update(untrack(controller.draftKey), (current) => ({ ...current, text }));
  };
  // An idea fills the draft and focuses the input; the person reads it and sends it. The row hides
  // over typed text, so a click never replaces what the person wrote.
  const ideas = createMemo(() => rowIdeas(fields, props.ideas));
  const ideasShown = createMemo(
    () => !compact && nextStepsShown(fields, draft().text, sending(), ideas()),
  );
  const folded = (): boolean => props.folded === true;
  // The host's resting state (`ChatCardRest`), read once: the host keeps one for the card's life.
  const rest = untrack(() => props.rest);
  const restState = (): ChatCardRestState =>
    rest === undefined || folded() ? "off" : rest.state();
  // The box of Stop and Send, which rises into the input's first row while the card rests, and its
  // width as last laid out (a hidden card, behind another of the host's tabs, keeps it).
  let actionBox: HTMLElement | undefined;
  const [actionWidth, setActionWidth] = createSignal(0, { ownedWrite: true });
  let actionSize: ResizeObserver | undefined;
  const actionRef = (element: HTMLElement): void => {
    // The row renders again when a closed chat view opens again: one observer, the new box's.
    actionSize?.disconnect();
    actionBox = element;
    if (rest === undefined || typeof ResizeObserver !== "function") return;
    actionSize = new ResizeObserver(() => {
      if (element.offsetWidth > 0) setActionWidth(element.offsetWidth);
    });
    actionSize.observe(element);
  };
  onCleanup(() => actionSize?.disconnect());
  // The control row shown now, for the rest (`createCardRest`): the form renders a new one when a
  // closed chat view opens again.
  const [restRow, setRestRow] = createSignal<HTMLDivElement | undefined>(undefined, {
    ownedWrite: true,
  });
  // The control row's height, which the input reaches behind (`--chat-composer-row`, set on the
  // field the input inherits it from); 0 while an error line sits between the input and the row.
  // The input's outer size does not depend on it, so the first measurement moves nothing.
  const [rowHeight, setRowHeight] = createSignal(0, { ownedWrite: true });
  let row: HTMLDivElement | undefined;
  let rowSize: ResizeObserver | undefined;
  const controlRow = (element: HTMLDivElement): void => {
    row = element;
    if (rest !== undefined) setRestRow(element);
    if (typeof ResizeObserver !== "function") return;
    rowSize = new ResizeObserver(() => setRowHeight(element.offsetHeight));
    rowSize.observe(element);
  };
  onCleanup(() => rowSize?.disconnect());
  createEffect(
    () => ((props.error ?? "") === "" ? rowHeight() : 0),
    (height) => {
      row?.parentElement?.style.setProperty("--chat-composer-row", `${String(height)}px`);
    },
  );
  // Resting, the input's text keeps clear of the raised Stop and Send: its end padding grows by
  // their box and the row's gap (`--chat-composer-action-room`, set on the field like the row's
  // height); 0 while the card does not rest.
  if (rest !== undefined)
    createEffect(
      () => (restState() === "resting" && actionWidth() > 0 ? actionWidth() + 6 : 0),
      (room) => {
        row?.parentElement?.style.setProperty("--chat-composer-action-room", `${String(room)}px`);
      },
    );
  // The shown draft's text, chips and attachments, as the person edits them; another chat's draft
  // is another key.
  const content = createMemo(
    () => ({
      key: controller.draftKey(),
      text: draft().text,
      picks: draft().picks,
      attachments: draft().attachments,
    }),
    {
      equals: (a, b) =>
        a.key === b.key &&
        a.text === b.text &&
        a.picks === b.picks &&
        a.attachments === b.attachments,
    },
  );
  // A notice under the input (the host's `error`, the dictation's message) clears on its Dismiss and
  // on the person's next change of the shown draft: its text (typing, a paste, an undo, a recalled
  // prompt, an idea, dictated words), its chips (a pick landing or removed) or its attachments (added
  // or removed). Two changes keep it, as no edit of the person's: one in the same update the notice
  // appears in (a refused send puts its message back into the input as its error shows; a
  // dictation stopped at its limit lands its words with the notice), and another chat's draft
  // showing.
  const clearsOnEdit = (shown: () => boolean, clear: () => void): void => {
    let since: ReturnType<typeof content> | undefined;
    createEffect(
      () => (shown() ? content() : undefined),
      (now) => {
        const before = since;
        since = now;
        if (before !== undefined && now !== undefined && now !== before && now.key === before.key)
          clear();
      },
    );
  };
  const hostError = (): boolean => (props.error ?? "") !== "";
  // Read once: the host clears its error through one callback for the card's life.
  const dismissError = untrack(() => props.onDismissError);
  if (dismissError !== undefined) clearsOnEdit(hostError, () => dismissError("edit"));
  if (dictation !== null)
    clearsOnEdit(
      () => dictation.snapshot().message !== null,
      () => dictation.session.clearMessage(),
    );
  // Folded, and while a host offers a rest, the ideas row is smaller and keeps to one line: its
  // ideas shrink, each label ending in an ellipsis, so the row never stacks over what the card
  // covers. Resting, the card asks its host for the width that shows every label whole
  // (`ideasOneLineWidth`), measured a frame after the row resizes or its ideas change, as
  // `createCardRest` measures; 0 while no row shows.
  const [ideasWidth, setIdeasWidth] = createSignal(0, { ownedWrite: true });
  let ideasUnwatch: (() => void) | undefined;
  const ideasRow = (element: HTMLDivElement): void => {
    ideasUnwatch?.();
    ideasUnwatch = undefined;
    setIdeasWidth(0);
    if (rest === undefined || typeof ResizeObserver !== "function") return;
    let frame = 0;
    const measure = (): void => {
      frame = 0;
      const box = rest.box();
      // Read once mounted: a row still in its template's document has no window.
      const page = element.ownerDocument.defaultView;
      if (page === null || element.getClientRects().length === 0 || box === undefined) return;
      // On-screen px: the row's zoom scales its own lengths (client and scroll sizes, padding, gap)
      // by `scale`; boxes are measured on screen already.
      const row = element.getBoundingClientRect().width;
      const scale = element.offsetWidth > 0 ? row / element.offsetWidth : 1;
      const style = page.getComputedStyle(element);
      const items = [...element.children].map((item) => {
        const label = item.querySelector("[data-conversation-idea-label]");
        const hidden = label === null ? 0 : (label.scrollWidth - label.clientWidth) * scale;
        return item.getBoundingClientRect().width + hidden;
      });
      setIdeasWidth(
        ideasOneLineWidth({
          card: box.getBoundingClientRect().width,
          content:
            (element.clientWidth -
              (parseFloat(style.paddingLeft) || 0) -
              (parseFloat(style.paddingRight) || 0)) *
            scale,
          gap: (parseFloat(style.columnGap) || 0) * scale,
          items,
        }),
      );
    };
    const soon = (): void => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    const size = new ResizeObserver(soon);
    size.observe(element);
    // New ideas are new buttons in a row of the same size.
    const changes = new MutationObserver(soon);
    changes.observe(element, { childList: true, subtree: true });
    ideasUnwatch = () => {
      size.disconnect();
      changes.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  };
  onCleanup(() => ideasUnwatch?.());
  // Resting, the card shows its field down to the end of the input's first row: the top of the
  // input's box (`ComposerInput`'s: the input less what reaches through the field's top padding and
  // behind the control row), as high as that box with an empty draft, so attachments and a notice
  // above the input show whole above the edge, and a longer draft its first line. Its handle
  // (`composer`, its own error line) exists once it rendered, when the rest first reads `mayRest`.
  const cardRest =
    rest === undefined
      ? undefined
      : createCardRest({
          state: restState,
          box: rest.box,
          report: rest.report,
          anchor: restRow,
          field: (controls) => controls.parentElement,
          first: () => composer?.input,
          below: restRow,
          action: () => actionBox,
          mayRest: () =>
            composerMayRest({
              draft: draft(),
              inFlight: (id) => store.inFlight(id),
              adding: adding(),
              dictating: dictationActive(),
              selecting: picks.selectionStarted(),
              error:
                hostError() || composer?.error() != null || dictation?.snapshot().message != null,
            }),
          width: () => (ideasShown() ? ideasWidth() : 0),
        });
  // Follow-up's menu beside Send while Pi runs a turn.
  const sendOptions = (): JSX.Element => (
    <Show when={running()}>
      {/* Not modal: a modal menu hides the log from assistive technology and locks scrolling. */}
      <DropdownMenu
        modal={false}
        placement="top-end"
        onOpenChange={(open: boolean) => {
          // A menu that unmounted before its close left the flag set.
          if (open) focusAfterMenu = false;
        }}
      >
        <DropdownMenuTrigger
          type="button"
          data-conversation-action="send-options"
          {...mark("send-options")}
          aria-label="More ways to send"
          title="More ways to send"
          class="flex size-8 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground hover:bg-muted hover:text-foreground active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <ChevronUp class="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          {...controller.overlayMarks}
          onCloseAutoFocus={() => {
            // Runs before the menu focuses its trigger, so the input's focus waits a microtask.
            if (!focusAfterMenu) return;
            focusAfterMenu = false;
            queueMicrotask(focusInput);
          }}
        >
          <DropdownMenuItem
            data-conversation-action="follow-up"
            {...mark("follow-up")}
            disabled={unsendable()}
            onSelect={() => {
              focusAfterMenu = true;
              void composer?.send("follow-up");
            }}
          >
            Send as follow-up
            <DropdownMenuShortcut>Alt+Enter</DropdownMenuShortcut>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </Show>
  );
  return (
    <ChatComposer
      compact={compact}
      label={props.label}
      placeholder={composerPlaceholder(steers(), props.placeholder ?? "Send a message…")}
      hint={composerHint(steers())}
      class={props.class ?? "min-w-0"}
      marks={{ form: props.marks?.form, record: props.marks?.record, chips: props.marks?.picks }}
      recordClass={
        props.recordClass ?? "mb-2 rounded-md border border-border bg-background p-2 text-xs"
      }
      recordDetail={props.recordDetail}
      fieldClass={
        folded()
          ? FOLDED_FIELD_CLASS
          : props.bottomEdge === true
            ? `${CARD_FIELD_CLASS} rounded-b-none border-b-0! pb-[calc(0.5rem+env(safe-area-inset-bottom))]`
            : CARD_FIELD_CLASS
      }
      // First in the field (no attachments or notice above it), the input reaches up through the
      // field's top padding to its border, so a draft scrolled up runs to the border instead of
      // stopping at a strip of the card's fill; its own top padding grows by as much, so the text
      // and the field's height stay where they were. Below, it reaches behind the control row
      // (`--chat-composer-row`, the row's height), with as much more bottom padding and scroll
      // padding, so its text fades out behind the row (the UI stylesheet's mask) and the last line
      // and the caret stay above the row.
      inputClass={
        folded()
          ? "chat-composer-input chat-composer-input-top chat-text-input w-full overflow-y-auto rounded-none border-0 bg-transparent px-2 pt-1.5 pb-[calc(0.75rem+var(--chat-composer-row,0px))] -mb-[var(--chat-composer-row,0px)] scroll-pb-[var(--chat-composer-row,0px)] min-h-[calc(3rem+var(--chat-composer-row,0px))] max-h-[calc(10rem+var(--chat-composer-row,0px))] [:first-child>&]:-mt-2 [:first-child>&]:pt-3.5 [:first-child>&]:min-h-[calc(3.5rem+var(--chat-composer-row,0px))] [:first-child>&]:max-h-[calc(10.5rem+var(--chat-composer-row,0px))] whitespace-pre-wrap break-words text-foreground caret-foreground outline-none aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          : "chat-composer-input chat-text-input w-full overflow-y-auto rounded-none border-0 bg-transparent ps-2 pe-[calc(0.5rem+var(--chat-composer-action-room,0px))] pt-1.5 pb-[calc(0.25rem+var(--chat-composer-row,0px))] -mb-[var(--chat-composer-row,0px)] scroll-pb-[var(--chat-composer-row,0px)] min-h-[calc(2.5rem+var(--chat-composer-row,0px))] max-h-[calc(10rem+var(--chat-composer-row,0px))] [:first-child>&]:-mt-2 [:first-child>&]:pt-3.5 [:first-child>&]:min-h-[calc(3rem+var(--chat-composer-row,0px))] [:first-child>&]:max-h-[calc(10.5rem+var(--chat-composer-row,0px))] whitespace-pre-wrap break-words text-foreground caret-foreground outline-none aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      }
      inputDisabled={creating()}
      disabled={props.disabled}
      sendWhenEnabled={props.sendWhenEnabled}
      onHeld={setHeld}
      startOnInput={props.startOnInput}
      onCreate={props.onCreate}
      actions={false}
      errors={props.errors}
      onKeyDown={(event) => props.onKeyDown?.(event) === true || dictationKeyDown(event)}
      dictation={dictation?.words}
      attachments={props.attachments}
      recall={props.recall}
      onInput={props.onInput}
      prepare={props.prepare}
      onSent={onSent}
      onSendFailed={(text) => {
        if (mounted) props.onSendFailed?.(text);
      }}
      handle={(handle) => {
        composer = handle;
        props.handle?.(handle);
      }}
      above={
        <>
          <Show when={ideasShown()}>
            <div
              ref={ideasRow}
              data-conversation-next-steps=""
              role="group"
              aria-label="Ideas"
              // Folded, the field shows no box: the lightbulb lines up with the input's text and the
              // controls row's first icon (the field's 1 px border and 8 px padding, then 8 px: 17 px,
              // 20 px under the row's zoom), the row is smaller and keeps 12 px (14 px zoomed) off the
              // sheet's top edge under the hills. Zoom, unlike a transform, shrinks
              // its layout box, so the dock's measured row height follows. Right above a field
              // with a corner, the row keeps its place: it overlaps the corner's height less its own
              // 8 px gap and leaves the corner's width free at its start, from the corner
              // variables its host sets on the form. While a host offers a rest the row is as small
              // as folded and on one line too, the corner's offsets divided by the zoom.
              class={
                folded()
                  ? "mt-3.5 mb-2 flex flex-nowrap items-center gap-2 pl-5 [zoom:0.85] text-xs"
                  : restState() !== "off"
                    ? "mb-2 flex flex-nowrap items-center gap-2 [zoom:0.85] text-xs has-[+[data-chat-composer-field-row]>[data-chat-composer-corner]]:-mb-[calc((var(--chat-composer-corner-height)-0.5rem)/0.85)] has-[+[data-chat-composer-field-row]>[data-chat-composer-corner]]:ps-[calc((var(--chat-composer-corner-width)+0.375rem)/0.85)]"
                    : "mb-2 flex flex-wrap items-center gap-2 text-xs has-[+[data-chat-composer-field-row]>[data-chat-composer-corner]]:-mb-[calc(var(--chat-composer-corner-height)-0.5rem)] has-[+[data-chat-composer-field-row]>[data-chat-composer-corner]]:ps-[calc(var(--chat-composer-corner-width)+0.375rem)]"
              }
            >
              <Lightbulb class="size-4 shrink-0 text-muted-foreground" />
              <For each={ideas()}>
                {(idea) => (
                  <Tooltip placement="top">
                    <TooltipTrigger
                      as={(trigger: Record<string, unknown>) => (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          class="min-w-0"
                          {...trigger}
                        />
                      )}
                      data-conversation-action="next-step"
                      {...mark("next-step")}
                      disabled={creating()}
                      onClick={() => {
                        fill(idea.prompt);
                        queueMicrotask(() => composer?.focus(idea.prompt.length));
                      }}
                    >
                      <span data-conversation-idea-label="" class="min-w-0 truncate">
                        {idea.label}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent {...controller.overlayMarks} class="max-w-80">
                      {idea.prompt}
                    </TooltipContent>
                  </Tooltip>
                )}
              </For>
            </div>
          </Show>
          {props.above}
        </>
      }
      inside={
        <>
          <Show when={props.error}>
            {(error) => (
              <ComposerError
                message={error()}
                dismiss={dismissError === undefined ? undefined : () => dismissError("dismiss")}
              />
            )}
          </Show>
          {/* While the host offers a rest the row stays on one line at every width (`CARD_REST_ROW_CLASS`). */}
          <div
            ref={controlRow}
            class={
              folded()
                ? "relative z-[1] flex items-center gap-1.5"
                : restState() === "off"
                  ? "relative z-[1] flex flex-wrap items-center gap-1.5"
                  : CARD_REST_ROW_CLASS
            }
          >
            <Show when={props.attachments === true}>
              <IconButton
                variant="ghost"
                class="rounded-full"
                label="Attach images or files"
                tooltip="Attach images or files"
                tooltipMarks={controller.overlayMarks}
                data-conversation-action="attach"
                {...mark("attach")}
                disabled={creating()}
                loading={adding()}
                onClick={() => composer?.chooseFiles()}
              >
                <Paperclip />
              </IconButton>
            </Show>
            <Show when={!compact}>
              <ChatRoutePicker settings={props.settings} />
              <ChatInstructionSetPicker settings={props.settings} />
              <ChatModelPicker settings={props.settings} onSignIn={props.onSignIn} />
              <Popover
                placement="top-start"
                open={settingsOpen()}
                onOpenChange={(open: boolean) => {
                  setSettingsOpen(open);
                  if (open) picks.refresh();
                }}
              >
                <Tooltip placement="top">
                  <TooltipTrigger
                    as={(trigger: Record<string, unknown>) => (
                      <PopoverTrigger
                        as={Button}
                        variant="ghost"
                        size="icon-sm"
                        class="rounded-full"
                        {...trigger}
                      />
                    )}
                    type="button"
                    data-conversation-action="message-settings"
                    {...mark("message-settings")}
                    aria-label="Additional settings"
                  >
                    <EllipsisVertical />
                  </TooltipTrigger>
                  <TooltipContent {...controller.overlayMarks}>Additional settings</TooltipContent>
                </Tooltip>
                <PopoverContent
                  {...controller.overlayMarks}
                  data-conversation-message-settings=""
                  aria-label="Additional settings"
                  class="space-y-3"
                >
                  <ChatPageContext />
                  <ChatAppUse />
                  <Show when={dictation}>
                    {(shown) => (
                      <DictationSettings
                        dictation={shown()}
                        blocked={dictationBlocked()}
                        marks={(name) => mark(name)}
                      />
                    )}
                  </Show>
                </PopoverContent>
              </Popover>
              <PicksReason
                marks={props.marks?.picks}
                class={
                  folded()
                    ? "min-w-0 flex-1 truncate text-xs text-muted-foreground"
                    : "text-xs text-muted-foreground"
                }
              />
            </Show>
            <Show when={dictation}>
              {(shown) => (
                <DictationNotice
                  message={shown().snapshot().message}
                  dismiss={() => shown().session.clearMessage()}
                />
              )}
            </Show>
            <div class="ms-auto flex items-center gap-1.5">
              <Show when={!compact}>
                <PickButton marks={props.marks?.picks} />
                <ChatContextMeter />
              </Show>
              <Show when={dictation}>
                {(shown) => (
                  <DictationControls
                    dictation={shown()}
                    blocked={dictationBlocked()}
                    refocus={() => composer?.focus()}
                    marks={(name) => mark(name)}
                    overlayMarks={controller.overlayMarks}
                  />
                )}
              </Show>
              {/* While a rest applies, Stop stands beside Send to rise with it; elsewhere the
                chevron does (the collapsed dock's turn card covers that order). */}
              <Show when={restState() !== "off"}>{sendOptions()}</Show>
              {/* Resting, Stop and Send rise into the field's first row (`--chat-composer-send-shift`)
                in step with the host's move, so on the screen they stay nearly still while the card
                slides behind them. */}
              <span
                ref={actionRef}
                data-chat-card-rest-action=""
                style={cardRest?.actionStyle()}
                class={["flex items-center gap-1.5", cardRest?.actionClass() ?? ""]}
              >
                <Show when={controller.stoppable()}>
                  <button
                    type="button"
                    data-conversation-action="stop"
                    {...mark("stop")}
                    aria-label="Stop response"
                    title="Stop response"
                    class="flex size-8 shrink-0 items-center justify-center rounded-full text-destructive hover:bg-destructive/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
                    onClick={stop}
                  >
                    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" class="size-3">
                      <rect x="3" y="3" width="18" height="18" rx="3" />
                    </svg>
                  </button>
                </Show>
                <Show when={restState() === "off"}>{sendOptions()}</Show>
                <button
                  type="submit"
                  data-conversation-action="send"
                  {...mark("send")}
                  disabled={unsendable() || action().kind === "queued"}
                  aria-busy={creating() ? "true" : undefined}
                  aria-label={action().label}
                  title={action().kind === "queued" ? action().label : `${action().label} (Enter)`}
                  class={
                    action().kind === "queued"
                      ? "flex size-8 shrink-0 cursor-default items-center justify-center rounded-full bg-accent text-accent-foreground transition-[background-color,color,scale] duration-150 active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      : "flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-[background-color,color,scale] duration-150 hover:opacity-90 active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:bg-border disabled:text-muted-foreground disabled:active:scale-100"
                  }
                >
                  <ArrowUp class="size-[15px]" />
                </button>
              </span>
            </div>
          </div>
        </>
      }
      below={props.below}
      picker={props.picker}
      corner={props.corner}
      toolbar={props.toolbar}
    />
  );
}

// ---------------------------------------------------------------------------------------------
// ChatQueue
// ---------------------------------------------------------------------------------------------

/** Which queue a waiting message is in: Pi's steering or follow-up queue, or the host queue. */
export type ChatQueuedKind = "steer" | "follow-up" | "host";

export interface ChatQueueProps {
  /** The host queue only. Full: Pi's steering and follow-up queues too, with Clear queue. */
  readonly compact?: boolean;
  /** The host queue's line label; "Queued" by default (Helm: "Application"). */
  readonly hostLabel?: string;
  /** The full queue's outer element classes (a static literal). */
  readonly class?: string;
  /** Attributes on the full queue's elements: the outer element, the list box, each line, Clear queue, the refusal. */
  readonly marks?: {
    readonly queues?: ChatMarks;
    readonly queue?: ChatMarks;
    readonly item?: (kind: ChatQueuedKind) => ChatMarks;
    readonly clear?: ChatMarks;
    readonly error?: ChatMarks;
  };
}

/** The messages waiting for the running turn. */
export function ChatQueue(props: ChatQueueProps): JSX.Element {
  const { controller } = useChat("ChatQueue");
  return untrack(() => props.compact) === true ? (
    <HostQueue controller={controller} />
  ) : (
    <ChatQueueView
      queue={controller.queue}
      command={controller.command}
      hostLabel={props.hostLabel}
      class={props.class}
      marks={props.marks}
    />
  );
}

function HostQueue(props: { readonly controller: ChatController }): JSX.Element {
  const queue = props.controller.queue;
  return (
    <Show when={queue().host.length > 0}>
      <ol
        data-conversation-queue=""
        aria-label="Queued messages"
        class="flex flex-col rounded-xl border border-border bg-card p-1 text-sm text-card-foreground"
      >
        <For each={queue().host}>
          {(message) => (
            <QueueRow label="Queued" message={message} marks={{ "data-conversation-queued": "" }} />
          )}
        </For>
      </ol>
    </Show>
  );
}

/**
 * One queued message: a queue glyph (`corner-down-right`), then the message
 * on one line, cut off with its full text in the title. The kind ("Steer", "Follow-up", the host
 * label) leads the line in muted text. Pi has no command to reorder, edit or remove one queued
 * message, so a row has no drag, edit or delete.
 */
function QueueRow(props: {
  readonly label: string;
  readonly message: string;
  readonly marks: ChatMarks | undefined;
}): JSX.Element {
  return (
    <li
      {...props.marks}
      class="grid min-h-7 grid-cols-[0.875rem_minmax(0,1fr)] items-center gap-2 rounded-md px-2.5 hover:bg-accent/60"
      title={`${props.label}: ${props.message}`}
    >
      <CornerDownRight class="size-3.5 text-muted-foreground" />
      <span class="min-w-0 truncate">
        <span class="text-muted-foreground">{props.label}:</span> {props.message}
      </span>
    </li>
  );
}

/**
 * Pi's queues and the host queue, as Helm's queue controls: Clear queue empties Pi's queues;
 * host-queued sends run in turn or leave through Stop. Takes the queue and the command, not the
 * controller, so a story can feed it fixtures.
 */
export function ChatQueueView(props: {
  readonly queue: ChatController["queue"];
  /** Sends Clear queue's `clear_queue`. */
  readonly command: ChatController["command"];
  readonly hostLabel: string | undefined;
  readonly class: string | undefined;
  readonly marks: ChatQueueProps["marks"];
}): JSX.Element {
  const queue = props.queue;
  const marks = untrack(() => props.marks) ?? {};
  const item = (kind: ChatQueuedKind): ChatMarks | undefined => marks.item?.(kind);
  const [busy, setBusy] = createSignal(false, { ownedWrite: true });
  const [error, setError] = createSignal<string | null>(null, { ownedWrite: true });
  const piCount = (): number => queue().steering.length + queue().followUp.length;
  const count = (): number => piCount() + queue().host.length;
  // The list is a tab stop only while it scrolls (more than seven rows), so the keys can scroll it.
  const [overflows, setOverflows] = createSignal(false, { ownedWrite: true });
  let list: HTMLOListElement | undefined;
  const measure = (): void => {
    if (list !== undefined) setOverflows(list.scrollHeight > list.clientHeight + 1);
  };
  createEffect(queue, () => queueMicrotask(measure));
  // A narrower panel wraps rows past the seven-row height without the queue changing: a resize of
  // the shown list measures again.
  createEffect(
    () => count() > 0,
    (shown) => {
      if (!shown || list === undefined || typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(measure);
      observer.observe(list);
      return () => observer.disconnect();
    },
  );
  const clearQueue = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const result = await props.command({ type: "clear_queue" });
    setBusy(false);
    setError(result.ok ? null : refusalText(refusalOf(result.failure)));
  };
  return (
    <Show when={error() !== null || count() > 0}>
      <section
        data-conversation-queues=""
        {...marks.queues}
        class={props.class ?? "flex flex-col gap-1 text-xs"}
      >
        <Show when={error()}>
          {(message) => (
            <p
              role="alert"
              data-conversation-error="clear-queue"
              {...marks.error}
              class="text-destructive"
            >
              {message()}
            </p>
          )}
        </Show>
        <Show when={count() > 0}>
          <div
            data-conversation-queue=""
            {...marks.queue}
            class="rounded-xl border border-border bg-card text-card-foreground"
          >
            <div class="flex min-h-8 items-center justify-between gap-2 pl-3.5 pr-1 pt-1">
              <strong class="text-xs font-medium text-muted-foreground">Queued messages</strong>
              <Show when={piCount() > 0}>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  loading={busy()}
                  data-conversation-action="clear-queue"
                  {...marks.clear}
                  onClick={() => void clearQueue()}
                >
                  Clear queue
                </Button>
              </Show>
            </div>
            {/* Seven rows, then the list scrolls. */}
            <ol
              ref={list}
              aria-label="Queued messages"
              tabindex={overflows() ? 0 : undefined}
              class="max-h-[13.25rem] overflow-y-auto overscroll-contain rounded-b-xl p-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <For each={queue().steering}>
                {(message) => (
                  <QueueRow
                    label="Steer"
                    message={withoutHostBlocks(message)}
                    marks={{ "data-conversation-queued": "steer", ...item("steer") }}
                  />
                )}
              </For>
              <For each={queue().followUp}>
                {(message) => (
                  <QueueRow
                    label="Follow-up"
                    message={withoutHostBlocks(message)}
                    marks={{ "data-conversation-queued": "follow-up", ...item("follow-up") }}
                  />
                )}
              </For>
              <For each={queue().host}>
                {(message) => (
                  <QueueRow
                    label={props.hostLabel ?? "Queued"}
                    message={withoutHostBlocks(message)}
                    marks={{ "data-conversation-queued": "host", ...item("host") }}
                  />
                )}
              </For>
            </ol>
          </div>
        </Show>
      </section>
    </Show>
  );
}

// ---------------------------------------------------------------------------------------------
// ChatStop
// ---------------------------------------------------------------------------------------------

function StopButton(): JSX.Element {
  const { controller, runStop } = useChat("ChatStop");
  return (
    <Show when={!controller.closed() && controller.stoppable()}>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        data-conversation-action="stop"
        onClick={() => void runStop()}
      >
        Stop
      </Button>
    </Show>
  );
}

function StopError(): JSX.Element {
  const { stopError } = useChat("ChatStop");
  return (
    <Show when={stopError()}>
      {(message) => (
        <p role="alert" data-conversation-error="stop" class="text-xs text-destructive">
          {message()}
        </p>
      )}
    </Show>
  );
}

/** Stop while there is something to stop (a turn, a run, host-queued sends); a refusal shows as coded text. */
export function ChatStop(): JSX.Element {
  return (
    <>
      <StopButton />
      <StopError />
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Assemblies
// ---------------------------------------------------------------------------------------------

export interface ChatProps {
  /** Nothing renders while undefined. */
  readonly conversation: Conversation | undefined;
  /** `false` leaves out the composer. */
  readonly composer?: boolean;
}

/** The composer card, or Stop alone without a composer; a closed notice once the view no longer follows. */
function Controls(props: {
  readonly compact: boolean;
  readonly composer: boolean | undefined;
  readonly onSent: (result: ChatSendResult) => void;
}): JSX.Element {
  const { controller } = useChat("Chat");
  return (
    <Show when={!controller.closed()} fallback={<ClosedNotice />}>
      <Show when={props.composer !== false} fallback={<StopButton />}>
        <ChatCardComposer compact={props.compact} onSent={props.onSent} />
      </Show>
    </Show>
  );
}

/**
 * The log scrolls inside the chat and follows its growth while the reader is at the bottom
 * (`follow-bottom.ts`); a send follows again. Until the first message the log is empty and the
 * composer sits in the middle of the chat's height. The chat fills a flex column parent (the
 * starter's page); elsewhere it grows with its content.
 */
function Body(props: {
  readonly compact: boolean;
  readonly composer: boolean | undefined;
}): JSX.Element {
  const { controller, fields } = useChat("Chat");
  const sent = useChatSent(controller.draftKey);
  const bottom = createBottomFollower();
  createEffect(
    () => fields.connection === "running" || fields.classifierTurn !== null,
    bottom.working,
  );
  const [liveStatus, setLiveStatus] = createSignal("", { ownedWrite: true });
  const empty = (): boolean => controller.state().messages.length === 0 && sent().length === 0;
  // The transcript windows its rows in this log (`transcript-window.ts`).
  const transcript = (): JSX.Element => (
    <TranscriptScrollContext value={bottom}>
      <ChatTranscript compact={props.compact} container={false} onLiveStatus={setLiveStatus} />
    </TranscriptScrollContext>
  );
  // The log's edge fades, and the turns the scroll-to-latest pill counts: one per prompt.
  const fades = createEdgeFades();
  const turns = createMemo(
    () => controller.state().messages.filter((message) => message.role === "user").length,
  );
  return (
    <>
      {/* The scroll-to-latest pill sits over the log, outside its fade mask. */}
      <div
        class={empty() ? "relative flex min-h-0 flex-col" : "relative flex min-h-0 flex-1 flex-col"}
      >
        <div
          ref={(element: HTMLDivElement) => {
            bottom.ref(element);
            fades.ref(element);
          }}
          role="log"
          aria-live="polite"
          // Focusable from script: the scroll-to-latest arrow hands its focus here when it goes.
          tabindex="-1"
          data-chat-log=""
          data-fade-top={fades.top() ? "" : undefined}
          data-fade-bottom={fades.bottom() ? "" : undefined}
          class={
            empty()
              ? "chat-messages-scroll relative flex min-h-0 flex-col overflow-y-auto outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
              : `chat-messages-scroll relative flex min-h-0 flex-1 flex-col overflow-y-auto outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset [scrollbar-gutter:stable] ${SCROLL_FADES_CLASS}`
          }
        >
          <div
            ref={(element: HTMLDivElement) => {
              bottom.content(element);
              fades.watch(element);
            }}
            class="flex flex-1 flex-col gap-3"
          >
            {props.compact ? (
              transcript()
            ) : (
              <ActivityDialog overlayMarks={controller.overlayMarks}>{transcript()}</ActivityDialog>
            )}
          </div>
        </div>
        <ScrollToLatest follower={bottom} below={fades.bottom} turns={turns} />
      </div>
      <p role="status" data-chat-live-status="" class="sr-only">
        {liveStatus()}
      </p>
      <ChatQueue compact={props.compact} />
      <div data-chat-controls="" class={empty() ? "my-auto" : undefined}>
        <Controls
          compact={props.compact}
          composer={props.composer}
          onSent={(result) => {
            if (result.ok) bottom.pin();
          }}
        />
      </div>
      <StopError />
    </>
  );
}

function Assembly(props: ChatProps & { readonly compact: boolean }): JSX.Element {
  return (
    <ChatRoot
      conversation={props.conversation}
      class="flex min-h-0 min-w-0 flex-1 flex-col gap-3 text-sm"
    >
      <Body compact={props.compact} composer={props.composer} />
    </ChatRoot>
  );
}

/** Messages with one line per tool call, notices, question forms, the host queue, a composer and Stop. */
export function CompactChat(props: ChatProps): JSX.Element {
  return <Assembly conversation={props.conversation} composer={props.composer} compact />;
}

/**
 * Activity cards whose details open in a dialog, Steer and Follow-up while Pi runs a turn, Pi's
 * queues with Clear queue, element picks, the page-context and app-use switches, the route and
 * model pickers,
 * and Stop.
 */
export function Chat(props: ChatProps): JSX.Element {
  return <Assembly conversation={props.conversation} composer={props.composer} compact={false} />;
}

export { ChatProvider, type ChatController } from "./chat-controller";
