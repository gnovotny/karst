// The panel's chat controller: the chat parts' view of Helm's selection-based `HelmBinding`. The
// parts render the selected conversation; switching the selection switches the log and the draft.
// Plain TS without JSX.
//
// Example: with no conversation selected, the draft key is `NEW_CHAT_DRAFT`, the log shows the
// initial state and the pickers hold their choice (route, instruction set) for the chat Send
// creates (`newConversation`); a
// Send while Pi runs a turn is Pi's `steer`, otherwise a `prompt` (with the open classifier form's
// values and the page context the composer captured); each carries the draft's images and files.

import type { Accessor } from "solid-js";
import type {
  ChatController,
  ChatLog,
  ChatSendResult,
  ChatStopResult,
  ChatSubmission,
} from "@karst/chat/chat-controller";
import {
  classifierAnswerOutcome,
  createClassifierFormInput,
  type ClassifierAnswerHandler,
} from "@karst/chat/classifier-question-form";
import { NEW_CHAT_DRAFT, type ChatDraftKey } from "@karst/chat/composer-store";
import type { HelmSessionRowV1 } from "@karst/chat/protocol";
import { chatWriteBasis } from "@karst/chat/page-picks";
import type { HelmQuestions } from "@karst/chat/questions";
import { refusalOf } from "@karst/chat/refusal";
import type { HelmState } from "@karst/chat/state";
import { codedText } from "@karst/chat/transcript";
import { helmShellHost, requestPageElementEdit } from "./helm-shell";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import type { HelmBinding, HelmInput } from "./use-helm";

/**
 * The Pi command a submission is: a turn while Pi is idle, else it joins the running turn. `noApp`:
 * the panel shows no app (standalone), and every message says so.
 */
export function helmInput(
  submission: ChatSubmission,
  piRunning: boolean,
  noApp = false,
): HelmInput {
  const page = {
    ...(submission.pageContext === undefined ? {} : { pageContext: submission.pageContext }),
    ...(submission.applicationNodes === undefined
      ? {}
      : { applicationNodes: submission.applicationNodes }),
    ...(submission.references === undefined ? {} : { references: submission.references }),
    ...(submission.appUse === undefined ? {} : { appUse: submission.appUse }),
    ...(noApp ? { noApp: true as const } : {}),
    ...(submission.images === undefined ? {} : { images: submission.images }),
    ...(submission.files === undefined ? {} : { files: submission.files }),
  };
  // Helm's composer is the full one: `queue` (a routed send) is not one of Pi's commands, so it runs a turn.
  if (!piRunning || submission.whileRunning === "queue") {
    return {
      kind: "prompt",
      message: submission.text,
      ...(submission.classifierForm === undefined
        ? {}
        : { classifierForm: submission.classifierForm }),
      ...page,
    };
  }
  // Only a `prompt` carries the classifier form: Pi's `steer` and `follow_up` have none to edit.
  return {
    kind: submission.whileRunning === "follow-up" ? "follow_up" : "steer",
    message: submission.text,
    ...page,
  };
}

/**
 * Why a standalone panel sends no page context and its agent cannot use the app (the settings
 * switches' reason): it reads no application page. It shows no pick button at all.
 */
export const STANDALONE_PAGE_REASON = "No app is running on this page.";

/**
 * The controller over `binding`. `questions` is the panel's question context (deferred to an
 * application chat on the page); the panel shows dialog questions and delivery failures itself.
 * A panel without application access (standalone) reads no page, and each of its messages carries
 * `noApp`, so the agent's app requests refuse `app-detached`. With application access and a shell, a
 * picked element can be edited in Structure. A chat's write basis is read from
 * the conversation catalogue: a program's chat writes that program.
 */
export function helmChatController(
  binding: HelmBinding,
  questions: HelmQuestions,
  rows?: Accessor<readonly HelmSessionRowV1[]>,
  /** A transform of a conversation's state its log shows (the replay's hidden stop line). */
  shown?: (conversationId: string | null, state: HelmState) => HelmState,
  /**
   * What a classifier's or a preview question's answer passes first (`returnFirst`): a reason
   * keeps it unsent, on its form.
   */
  gate: () => Promise<string | null> = async () => null,
): ChatController {
  const answerClassifier: ClassifierAnswerHandler = async (turnId, answer) => {
    const unsent = await gate();
    if (unsent !== null) return { kind: "refused", message: unsent };
    return classifierAnswerOutcome(
      await binding.command({ type: "classifier_answer", turnId, answer }),
      (failure) =>
        failure.kind === "diagnostic"
          ? codedText(failure.diagnostic)
          : failure.kind === "pi"
            ? failure.error
            : failure.message,
    );
  };
  // One log per selected conversation, so the transcript re-renders on a switch only.
  const logs = new Map<string | null, ChatLog>();
  const logOf = (conversationId: string | null): ChatLog => {
    let log = logs.get(conversationId);
    if (log === undefined) {
      log = Object.freeze({
        conversationId: conversationId ?? "",
        state: shown === undefined ? binding.state : () => shown(conversationId, binding.state()),
        // The panel's command failure line says why the conversation is not delivered.
        failure: () => null,
        questions: () => questions,
        answerClassifier,
        dialogs: false,
      });
      logs.set(conversationId, log);
    }
    return log;
  };
  return {
    log: () => logOf(binding.conversationId()),
    conversationId: binding.conversationId,
    connected: () => binding.viewFields.link === "open",
    newConversation: {
      route: binding.newChatRoute,
      setRoute: (route) => binding.setNewChatRoute(route),
      instructionSet: {
        current: binding.newChatInstructionSet,
        set: (selection) => binding.setNewChatInstructionSet(selection),
      },
    },
    // What this page created or set wins over a list that may not show it yet; a listed Helm row
    // without a set is on the project's.
    instructionSet: {
      current: () => {
        const conversationId = binding.conversationId();
        if (conversationId === null) return undefined;
        const known = binding.instructionSetOf(conversationId);
        if (known !== undefined) return known;
        // Before its snapshot a stored chat may still have messages: its set shows once it arrives.
        if (binding.viewFields.loading) return undefined;
        const row = rows?.().find((item) => item.id === conversationId);
        return row === undefined ? undefined : (row.instructionSet ?? null);
      },
      async set(selection) {
        await binding.setInstructionSet(selection);
      },
    },
    unresolved: () => null,
    state: binding.state,
    fields: binding.stateFields,
    loading: () => binding.viewFields.loading,
    queue: () => binding.stateFields.queue,
    closed: () => false,
    draftKey: (): ChatDraftKey => binding.conversationId() ?? NEW_CHAT_DRAFT,
    stoppable: () =>
      binding.stateFields.connection === "running" || binding.stateFields.classifierTurn !== null,
    async submit(submission): Promise<ChatSendResult> {
      const input = helmInput(
        submission,
        binding.state().connection === "running",
        !questions.applicationAccess,
      );
      const result = await binding.submit(input);
      // A steer or follow-up waits in Pi's queue, unless it answered the open chat question
      // (`handled`); a prompt starts its own turn.
      if (!result.ok) return refusalOf(result.failure);
      const data = result.response.data;
      const handled =
        typeof data === "object" &&
        data !== null &&
        (data as { readonly disposition?: unknown }).disposition === "handled";
      return { ok: true, queued: input.kind !== "prompt" && !handled };
    },
    async stop(): Promise<ChatStopResult> {
      const result = await binding.interrupt();
      return result.ok ? { ok: true } : refusalOf(result.failure);
    },
    command: (command) => binding.command(command),
    answerGate: gate,
    attachment: (conversationId, target, signal) =>
      binding.attachment(conversationId, target, signal),
    classifierInput: createClassifierFormInput(),
    overlayMarks: HELM_OVERLAY_MARKS,
    ...(questions.applicationAccess ? {} : { pageUnavailable: STANDALONE_PAGE_REASON }),
    ...(questions.applicationAccess && helmShellHost(document) !== null
      ? { editElement: requestPageElementEdit }
      : {}),
    async writeBasis() {
      const conversationId = binding.conversationId();
      if (conversationId === null) return { kind: "project" };
      const result = await binding.list();
      return result.ok ? chatWriteBasis(result.list, conversationId) : undefined;
    },
  };
}
