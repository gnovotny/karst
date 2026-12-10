// The classifier controller seam. The host owns route resolution, turn ownership, cancellation,
// recording and the Pi handoff; the controller owns what a turn asks the classifier and builds.
import type {
  HelmCommandResponseV1,
  HelmDiagnosticV1,
  HelmClassifierRouteV1,
  HelmClassifierModeV1,
  HelmClassifierPendingV2,
  ClassifierAnswerV1,
  HelmReferenceV1,
  JsonValue,
} from "@karst/chat/protocol";

import type { SourceTargetV1 } from "@karst/authoring-surface/source-target-contract";
import type { PageContextJudgedV1 } from "@karst/atlas";

import type { ClassifierConversation } from "./conversation.js";
import type { HostMountContextV1 } from "./host-types.js";
import type {
  HostPageContextV1,
  PageClassifierCandidatesV1,
  RunningProjectSourceV1,
} from "./page-context-host.js";

export type ClassifierTurnMode = HelmClassifierModeV1;
export type ClassifierActiveRoute = HelmClassifierRouteV1;
/** A coded refusal, in the browser diagnostic shape (`{code, fault, message, repair}`). */
export type ClassifierDiagnostic = HelmDiagnosticV1;
/** A question for the user as a form; `state` is the controller's own resume state (choices, basis). */
export type ClassifierPendingQuestion = HelmClassifierPendingV2;

/** The newest recorded turn's pending question, as persisted in its `karst-classifier` record. */
export interface ClassifierPendingRecord {
  readonly turnId: string;
  /** The request the pending turn answered. */
  readonly request: string;
  readonly pending: ClassifierPendingQuestion;
}

/**
 * A generation run's request (mode `generation`). The turn's `message` is the user-facing request;
 * the Pi-facing text the `agent` route would send is `instructions`.
 */
export interface ClassifierGenerationRun {
  readonly mountContext?: HostMountContextV1;
  /**
   * `generate`: a new request. `retry`: the original request again, after an unsaved run.
   * `repair`: the original request plus `problem` and the program's current diagnostics (in
   * `instructions`); the controller may rebuild, hand off to Pi, or refuse.
   */
  readonly kind: "generate" | "repair" | "retry";
  readonly origin: "application" | "helm-repair";
  /**
   * The run may ask the user (`onAsk` or `interactive`): the turn asks
   * wherever a chat turn asks instead of handing ties and missing values to Pi. Never on repair or
   * retry runs.
   */
  readonly interactive?: true;
  /** `repair`: the reported problem, when one was given. */
  readonly problem?: string;
  /** What the run sends Pi on the `agent` route: the prompt, or the repair or retry instructions. */
  readonly instructions: string;
  /**
   * The run's last line to Pi, `PROGRAM_GENERATION_MAY_ASK` or `PROGRAM_GENERATION_CANNOT_ASK`
   * Kept apart from `instructions`; a handoff packet ends with it.
   */
  readonly runLine: string;
}

/**
 * The last line of every generation run's message to Pi: earlier runs'
 * lines stay in the conversation history, so each run says whether it may ask.
 */
export const PROGRAM_GENERATION_MAY_ASK =
  "This run may ask the user with ask_questions for simple choices, or with await_program in chat, dialog or {name}: ask only when the request lacks information you cannot reasonably default; otherwise build directly.";
export const PROGRAM_GENERATION_CANNOT_ASK =
  "This run cannot ask the user: ask_questions and await_program refuse KST_QUESTION_REQUEST_INVALID non-interactive, so complete it from the request and the application's source.";

export interface ClassifierTurnInput {
  readonly mode: ClassifierTurnMode;
  readonly route: ClassifierActiveRoute;
  /** Helm conversations target the project; application conversations target their program. */
  readonly target: SourceTargetV1;
  /** The Pi session id: the source-target attachment key for saves and the record's conversation. */
  readonly sessionId: string;
  /**
   * Chat: the user's message; for an answer, its text (the option or button label). Generation: a
   * reply or answer to the run's question as in chat; otherwise the user-facing request:
   * `generate`'s prompt; for `repair` and `retry`, the program's original request (the newest
   * generation record's request in its conversation, else the conversation's first user message,
   * which an `agent`-route run sent unchanged), falling back to the problem or the instructions
   * only when the conversation holds neither.
   */
  readonly message: string;
  /** Present exactly in mode `generation`. */
  readonly generation?: ClassifierGenerationRun;
  /** User messages, Pi's assistant text and earlier classifier outcomes, trimmed oldest-first. */
  readonly conversation: ClassifierConversation;
  /**
   * The newest `karst-classifier` record's pending question, if it has one and belongs to this turn:
   * a chat turn receives only chat questions, a generation turn only its own run's.
   */
  readonly pending: ClassifierPendingRecord | null;
  /** Present for a `classifier_answer` reply, already validated against `pending` (its turn and form kind). */
  readonly answer?: { readonly turnId: string; readonly answer: ClassifierAnswerV1 };
  /**
   * The open `input` form's current values, sent with a chat message; the
   * host checked their shape and that `turnId` is `pending`'s. A form edit applies on top of them.
   */
  readonly classifierForm?: { readonly turnId: string; readonly values: JsonValue };
  /** The message's page context, validated on receipt before the turn was routed; target selection ranks it. */
  readonly page?: ClassifierTurnPageV1;
  /**
   * Revalidate a snapshot this conversation received (`candidates.snapshotId`) before resuming a
   * pending target choice or writing: rows of bases no longer current are dropped. Undefined
   * when the conversation no longer keeps it. Absent when the host validates no page context.
   */
  readonly revalidatePage?: (snapshotId: string) => Promise<ClassifierTurnPageV1 | undefined>;
  /**
   * Aborted by Stop, Abort, a generation cancel or deadline. The controller checks it before any
   * save, draft write or classifier call; after it fires the host records nothing and hands nothing off.
   */
  readonly signal: AbortSignal;
}

/**
 * A message's page context as the classifier receives it: the host's validation and
 * the candidate input rendered from it, holding only links in the chat's write basis. A non-empty
 * `validation.reselect` means a pick must be selected again before anything proceeds.
 */
export interface ClassifierTurnPageV1 {
  readonly validation: PageContextJudgedV1;
  readonly candidates: PageClassifierCandidatesV1;
  /**
   * The running project release when this page was handed to the classifier, with the saved head
   * its source was accepted at. A project link joins source facts only when its basis is current
   * for it (`currentProjectObservationBasisV1`) and the facts' roster has this head: site ids are positional,
   * so another head's site may name another element. Absent: no project link joins.
   */
  readonly project?: RunningProjectSourceV1;
}

/** What the host does once the turn is recorded. */
export type ClassifierTurnNext =
  /** `dropped`: the user cancelled the question (a form's Cancel or a "never mind" reply). */
  | { readonly kind: "done"; readonly dropped?: true }
  /** Ask the user; `ClassifierTurnOutcome.pending` holds the question. */
  | { readonly kind: "pending" }
  | { readonly kind: "refused"; readonly diagnostic: ClassifierDiagnostic }
  /**
   * Send `prompt` to Pi as a normal prompt (the handoff packet). `draftOnly`: the classifier left
   * changes in the working draft, so Pi's turn is draft-only; otherwise it runs as on the `agent` route.
   */
  | { readonly kind: "handoff"; readonly prompt: string; readonly draftOnly: boolean }
  /**
   * A reply to a run's question is a new request, an edit or not a change:
   * nothing is built or recorded; the run ends and `message` runs as a chat turn after it.
   */
  | { readonly kind: "superseded"; readonly message: string };

export interface ClassifierTurnOutcome {
  /** Short outcome text, recorded with the request and shown in the transcript. */
  readonly summary: string;
  /** Required exactly when `next.kind` is `pending`. */
  readonly pending?: ClassifierPendingQuestion;
  /** Bounded by the controller: the whole record must fit `CLASSIFIER_RECORD_MAX_BYTES`. */
  readonly trace: JsonValue;
  readonly next: ClassifierTurnNext;
}

export interface ClassifierController {
  /** Never resolves a result after `signal` aborted that it acted on after the abort. */
  run(input: ClassifierTurnInput): Promise<ClassifierTurnOutcome>;
}

/**
 * What one classifier-routed request came to, as the host reports it to its caller (the generation runner;
 * a chat turn acts on it itself).
 */
export type ClassifierTurnStep =
  /** The route is `agent` (or `classifier-then-agent` without a target): prompt Pi with the message unchanged. */
  | { readonly kind: "pi" }
  /**
   * Recorded, and `prompt` already sent to Pi by the host: once the record lands, the handoff is
   * sent even if an abort arrived meanwhile (the abort then reaches Pi's turn), so a recorded
   * handoff is always a sent one. `response` is Pi's answer to that prompt.
   */
  | {
      readonly kind: "handoff";
      readonly prompt: string;
      readonly draftOnly: boolean;
      readonly response: HelmCommandResponseV1;
    }
  | { readonly kind: "done"; readonly dropped?: true }
  /** `turnId`: the record holding the question. */
  | { readonly kind: "pending"; readonly question: string; readonly turnId: string }
  | { readonly kind: "refused"; readonly diagnostic: ClassifierDiagnostic }
  /** A run's reply was not an answer: nothing recorded; the host queued it as a chat turn. */
  | { readonly kind: "superseded" }
  /** Aborted (Stop, Abort, cancel, deadline or Pi exit) before its record: nothing was recorded or handed off. */
  | { readonly kind: "cancelled" };

/**
 * What a generation run waiting on its classifier question receives from its conversation: one
 * checked `classifier_answer`, or one message (`send`, a panel `prompt` or the host queue's head)
 * with the form values sent along. The first one ends the wait.
 */
export type ClassifierRunReply =
  | {
      readonly kind: "answer";
      readonly answer: { readonly turnId: string; readonly answer: ClassifierAnswerV1 };
    }
  | {
      readonly kind: "reply";
      readonly message: string;
      readonly classifierForm?: { readonly turnId: string; readonly values: JsonValue };
      /** Who sent it (`await_program` placements): an application `send` or a panel `prompt`. */
      readonly origin: "app" | "panel";
      /** The page context the message carried, already received by its conversation. */
      readonly page?: HostPageContextV1;
      /** Its element references (a reply carries no other kind). */
      readonly references?: readonly HelmReferenceV1[];
    };

/** The serialized record command (`{token, details}`) is refused, not truncated, above this. */
export const CLASSIFIER_RECORD_MAX_BYTES = 256 * 1024;
