/** In-memory development-Helm questions. A waiter holds no authoring queue or timer. */
import {
  ownHelmQuestion,
  ownHelmQuestionPlacement,
  type HelmActionV1,
  type HelmChoicesQuestion,
  type HelmProgramQuestion,
  type HelmQuestion,
  type HelmRowHoldQuestion,
} from "@karst/chat/protocol";
import {
  ownDatabaseCleanupResultV1,
  type DatabaseCleanupResultV1,
} from "@karst/authoring-surface/database-cleanup-contract";
import {
  checkAskQuestionAnswersV1,
  ownAskQuestionsV1,
  type AskQuestionAnswerV1,
} from "@karst/authoring-surface/ask-questions-contract";
import {
  encodeOperationResult,
  decodeOperationResult,
  validateResultValue,
  type TransportValueContract,
  type ResultValueIssue,
} from "@karst/server-operation";
import type { InlineResultTypeResult } from "@karst/nf-transform";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { ProgramDiagnosticV1 } from "@karst/authoring-surface/program-contract";
import { programTargetNotGrantedV1 } from "@karst/authoring-surface/program-conversation";
import {
  ownSourceTargetTemplateFillsV1,
  type SourceTargetTemplateFillsV1,
} from "@karst/authoring-surface/source-target-contract";
import { ownProgramId } from "@karst/authoring-surface/program-id";
import { rowRequestRefusedV1 } from "./project-database-cleanup.js";

export type ProgramQuestionResult =
  | { readonly status: "answered"; readonly value: unknown }
  /** A chat-placement question the person answered by typing a message instead. */
  | QuestionRepliedV1
  | {
      readonly status: "cancelled";
      readonly reason: "user" | "aborted" | "program-ended" | "form-failed";
      readonly diagnostic?: ProgramDiagnosticV1;
    }
  /**
   * `await_program`'s template form was not created, so nothing showed: the fill's or the
   * create's diagnostics. No program is left.
   */
  | {
      readonly status: "refused";
      readonly diagnostics: readonly GateDiagnostic[];
    };
/** `await_program`'s template shape, decoded: `fills` never holds `result` or `definition`. */
export interface TemplateFormRequestV1 {
  readonly template: "Form" | "Wizard";
  readonly result: string;
  readonly fills: SourceTargetTemplateFillsV1;
}
/** A template form's create: the ephemeral program it made, or why it made none. */
export type TemplateFormCreatedV1 =
  | { readonly status: "created"; readonly programId: string }
  | Extract<ProgramQuestionResult, { readonly status: "refused" }>;
/**
 * Either tool's result for a chat-placement question the person answered by typing a message: the
 * text as the agent would have received it, page context and picked elements included.
 */
interface QuestionRepliedV1 {
  readonly status: "replied";
  readonly text: string;
}
/** An `ask_questions` result. A Stop or a restart ends the call with no result. */
export type ChoicesQuestionResult =
  | { readonly status: "answered"; readonly answers: readonly AskQuestionAnswerV1[] }
  | { readonly status: "skipped" }
  | QuestionRepliedV1;
export type ProgramQuestionReply =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly issues?: readonly ResultValueIssue[];
      readonly diagnostic?: ProgramDiagnosticV1;
      readonly closed?: true;
    };
export interface ProgramQuestionChange {
  readonly question: HelmQuestion;
  /**
   * The owner of the question's program, whose pages it belongs to; null for a project program and
   * for a `choices` question, which has no program and never takes a named placement.
   */
  readonly ownerUserId: string | null;
  readonly action: Extract<
    HelmActionV1,
    { readonly type: "question-opened" | "question-resolved" }
  >;
}
/** Request reasons that are the host's, not the call's: KST_QUESTION_HOST_UNAVAILABLE. */
const HOST_QUESTION_REASONS: ReadonlySet<string> = new Set(["service-ended", "conversation-scope"]);

function questionDiagnostic(code: string, reason: string, message: string): ProgramDiagnosticV1 {
  if (code === "KST_QUESTION_REQUEST_INVALID" && HOST_QUESTION_REASONS.has(reason))
    return Object.freeze({
      code: "KST_QUESTION_HOST_UNAVAILABLE",
      fault: "system",
      message,
      repair: Object.freeze({ id: "report-system-fault", params: Object.freeze({ reason }) }),
    });
  return Object.freeze({
    code,
    fault: "user",
    message,
    repair: Object.freeze({
      id:
        code === "KST_QUESTION_FORM_FAILED"
          ? "repair-question-form"
          : code === "KST_QUESTION_CLOSED"
            ? "refresh-question"
            : "fix-question-request",
      params: Object.freeze({ reason }),
    }),
  });
}
/** KST_QUESTION_CLOSED: the answer to a question that is not open; a caller the question is not for gets it too. */
export const closedProgramQuestion = (): ProgramQuestionReply => ({
  ok: false,
  closed: true,
  diagnostic: questionDiagnostic(
    "KST_QUESTION_CLOSED",
    "closed",
    "The question is closed; refresh its mount",
  ),
});
export class ProgramQuestionError extends Error {
  readonly code: string;
  readonly fault: ProgramDiagnosticV1["fault"];
  readonly repair: ProgramDiagnosticV1["repair"];
  constructor(diagnostic: ProgramDiagnosticV1) {
    super(diagnostic.message);
    this.name = "ProgramQuestionError";
    this.code = diagnostic.code;
    this.fault = diagnostic.fault;
    this.repair = diagnostic.repair;
  }
}
type Waiting = {
  readonly reject: (error: Error) => void;
  readonly detach: () => void;
} & (
  | {
      readonly kind: "program";
      readonly question: HelmProgramQuestion;
      readonly contract: TransportValueContract;
      /** The asking conversation created the program: resolving its last question may release it. */
      readonly creator: boolean;
      readonly resolve: (result: ProgramQuestionResult) => void;
    }
  | {
      readonly kind: "choices";
      readonly question: HelmChoicesQuestion;
      /** The asking conversation's row owner, fixed when its row was written: who may answer. */
      readonly conversationOwner: string | null;
      readonly resolve: (result: ChoicesQuestionResult) => void;
    }
  | {
      readonly kind: "row-hold";
      readonly question: HelmRowHoldQuestion;
      readonly conversationOwner: string | null;
      readonly resolve: (answer: RowHoldQuestionAnswer) => void;
    }
);
/**
 * How a row hold's question closed: the person declined it, typed a message (`replied`), or the hold
 * settled through a confirmation (`settled`, {@link ProgramQuestions.settleRowHold}).
 */
export type RowHoldQuestionAnswer =
  | { readonly status: "declined" }
  | { readonly status: "settled" }
  | QuestionRepliedV1;
const invalidQuestion = (reason: string, message: string): never => {
  throw new ProgramQuestionError(
    questionDiagnostic("KST_QUESTION_REQUEST_INVALID", reason, message),
  );
};
/** KST_QUESTION_REQUEST_INVALID `action`: an answer route the question's kind does not take. */
const wrongAction = (action: string, kind: string): ProgramQuestionReply => ({
  ok: false,
  diagnostic: questionDiagnostic(
    "KST_QUESTION_REQUEST_INVALID",
    "action",
    `A ${kind} question does not take ${action}: a program question takes submit, cancel and fail; a choices question takes submit and skip; a row-hold question takes cancel`,
  ),
});
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** The question's placement, `chat` when absent; KST_QUESTION_REQUEST_INVALID `arguments` for a malformed one. */
const ownPlacement = (value: unknown) => {
  try {
    return ownHelmQuestionPlacement(value === undefined ? "chat" : value);
  } catch (error) {
    return invalidQuestion("arguments", errorText(error));
  }
};
const busyName = (name: string) =>
  new ProgramQuestionError(
    questionDiagnostic(
      "KST_QUESTION_PLACEMENT_OCCUPIED",
      "name-busy",
      `Named mount ${name} already shows an open question`,
    ),
  );
export function createProgramQuestions(ports: {
  readonly programExists: (programId: string) => Promise<boolean>;
  /** The program's owner (`ProgramIds.ownerOf`): a `{ name }` placement keys on it. */
  readonly ownerOf: (programId: string) => string | null;
  readonly lower: (result: string) => Promise<InlineResultTypeResult> | InlineResultTypeResult;
  readonly endEphemeral: (programId: string) => void | Promise<unknown>;
  readonly isEphemeral?: (programId: string) => boolean;
  /**
   * The conversation that created the program (its recorded creating attachment key), if any. Only
   * a question asked by that conversation releases an ephemeral form when it resolves last: a
   * form another conversation created, such as a program chat's own program, stays.
   */
  readonly creatingConversation: (programId: string) => Promise<string | undefined>;
  readonly cleanupFailed?: (error: unknown) => void;
  readonly mintId?: () => string;
  /**
   * A question tagged with a generation run opened or resolved: the runner stops or
   * resumes that run's deadline clock. Called after the registry changed, so `runCount` is current.
   */
  readonly runQuestionsChanged?: (runId: string) => void;
}) {
  const waiting = new Map<string, Waiting>();
  const listeners = new Set<(change: ProgramQuestionChange) => void>();
  const ending = new Set<string>();
  // An end notice invalidates admission even when the waiter has not been registered yet.
  const endedPrograms = new Set<string>();
  let closed = false;
  const emit = (change: ProgramQuestionChange) => {
    for (const listener of [...listeners]) {
      try {
        listener(change);
      } catch {
        /* Observers cannot alter settlement. */
      }
    }
  };
  const programRows = () =>
    [...waiting.values()].filter(
      (row): row is Extract<Waiting, { kind: "program" }> => row.kind === "program",
    );
  const count = (programId: string) =>
    programRows().filter((row) => row.question.programId === programId).length;
  /** Ruling 11: typed text has one target, so a conversation holds one open chat question. */
  const refuseSecondChatQuestion = (sessionId: string) => {
    if (
      [...waiting.values()].some(
        (row) => row.question.sessionId === sessionId && row.question.placement === "chat",
      )
    )
      invalidQuestion(
        "question-open",
        "This conversation already shows an open chat question, from ask_questions, await_program or a data_update or data_remove waiting on its rows; wait for its answer before asking another",
      );
  };
  const runChanged = (question: HelmQuestion) => {
    if (question.runId === undefined) return;
    try {
      ports.runQuestionsChanged?.(question.runId);
    } catch {
      /* The runner cannot alter settlement. */
    }
  };
  /** Removes an open question and announces it; the caller settles the held call. */
  function take(row: Waiting): void {
    const question = row.question;
    waiting.delete(question.questionId);
    row.detach();
    runChanged(question);
    emit({
      question,
      ownerUserId: question.kind === "program" ? ports.ownerOf(question.programId) : null,
      action: {
        type: "question-resolved",
        questionId: question.questionId,
        placement: question.placement,
      },
    });
  }
  /** An ephemeral form its creator asked with ends after its last open question, unless it ended. */
  function releaseIfLast(programId: string, creator: boolean, result: ProgramQuestionResult) {
    if (
      !creator ||
      count(programId) !== 0 ||
      ports.isEphemeral?.(programId) === false ||
      (result.status === "cancelled" && result.reason === "program-ended")
    )
      return;
    ending.add(programId);
    try {
      void Promise.resolve(ports.endEphemeral(programId))
        .catch((error) => ports.cleanupFailed?.(error))
        .finally(() => ending.delete(programId));
    } catch (error) {
      ending.delete(programId);
      ports.cleanupFailed?.(error);
    }
  }
  /** The answer contract `result` lowers to, else its coded refusal (KST_RESULT_TYPE_UNSUPPORTED, KST_FORM_FIELD_UNSUPPORTED). */
  async function lowerResult(result: string) {
    const lowered = await ports.lower(result);
    if (!lowered.ok)
      throw new ProgramQuestionError({
        code: lowered.code,
        fault: "user",
        message: lowered.reason,
        repair: { id: lowered.repair.id, params: { ...lowered.repair.params } },
      });
    return lowered.contract;
  }
  function finishChoices(id: string, result: ChoicesQuestionResult): boolean {
    const row = waiting.get(id);
    if (row?.kind !== "choices") return false;
    take(row);
    row.resolve(result);
    return true;
  }
  function finishRowHold(id: string, answer: RowHoldQuestionAnswer): boolean {
    const row = waiting.get(id);
    if (row?.kind !== "row-hold") return false;
    take(row);
    row.resolve(answer);
    return true;
  }
  function finish(id: string, result: ProgramQuestionResult): boolean {
    const row = waiting.get(id);
    if (row?.kind !== "program") return false;
    take(row);
    row.resolve(result);
    releaseIfLast(row.question.programId, row.creator, result);
    return true;
  }
  const api = {
    /** The open question placed in this owner's own name; null `owner` is the project's. */
    named: (owner: string | null, name: string) =>
      programRows().find(
        (row) =>
          typeof row.question.placement === "object" &&
          row.question.placement.name === name &&
          ports.ownerOf(row.question.programId) === owner,
      )?.question,
    /** An open question; undefined once it closed. Its kind decides who may answer it. */
    questionOf: (questionId: string): HelmQuestion | undefined => waiting.get(questionId)?.question,
    /**
     * The row owner of the conversation a `choices` or row-hold question asks in, as its asker
     * recorded it; undefined for a program question and once the question closed.
     */
    conversationOwnerOf(questionId: string): string | null | undefined {
      const row = waiting.get(questionId);
      return row === undefined || row.kind === "program" ? undefined : row.conversationOwner;
    },
    count,
    /** Open questions tagged with generation run `runId`. */
    runCount: (runId: string) =>
      [...waiting.values()].filter((row) => row.question.runId === runId).length,
    subscribe(listener: (change: ProgramQuestionChange) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /**
     * `runId`: the generation run asking (an interactive run's question carries it). `lowered`:
     * `precheck`'s contract for this `result`, so a template form lowers it once.
     */
    async ask(
      args: Record<string, unknown>,
      context: { readonly sessionId: string; readonly toolCallId: string; readonly runId?: string },
      signal?: AbortSignal,
      lowered?: TransportValueContract,
    ): Promise<ProgramQuestionResult> {
      const invalid = (reason: string, message: string): never => {
        throw new ProgramQuestionError(
          questionDiagnostic("KST_QUESTION_REQUEST_INVALID", reason, message),
        );
      };
      if (closed) invalid("service-ended", "The service has ended");
      if (
        Object.keys(args).some(
          (key) => !["programId", "result", "props", "placement"].includes(key),
        ) ||
        typeof args.result !== "string" ||
        args.result.length === 0
      )
        invalid(
          "arguments",
          "await_program requires programId or template, and a TypeScript result type",
        );
      let programId: string;
      try {
        programId = ownProgramId(args.programId);
      } catch (error) {
        return invalid("arguments", errorText(error));
      }
      const placement = ownPlacement(args.placement);
      if (ending.has(programId))
        invalid(
          "form-ending",
          "The ephemeral form is ending after its last question; create a fresh form",
        );
      const props = args.props === undefined ? {} : args.props;
      if (
        props === null ||
        typeof props !== "object" ||
        props instanceof Date ||
        Array.isArray(props) ||
        Object.hasOwn(props, "submit") ||
        Object.hasOwn(props, "cancel")
      )
        invalid("props", "props must be codec data and cannot name submit or cancel");
      const encoded = encodeOperationResult(props);
      if (!encoded.ok) invalid("props", "props must contain server-call codec data");
      if (!(await ports.programExists(programId)))
        throw new ProgramQuestionError({
          code: "KST_PROGRAM_HEAD_CONFLICT",
          fault: "user",
          message: `Program ${programId} does not exist`,
          repair: {
            id: "refresh-program-head",
            params: { reason: "missing", programId, currentHead: null },
          },
        });
      const contract = lowered ?? (await lowerResult(args.result as string));
      const owner = ports.ownerOf(programId);
      // A durable form never ends with its questions; an ephemeral one only for its creator's.
      const creator =
        ports.isEphemeral?.(programId) !== false &&
        (await ports.creatingConversation(programId)) === context.sessionId;
      if (closed) invalid("service-ended", "The service has ended");
      if (ending.has(programId))
        invalid(
          "form-ending",
          "The ephemeral form is ending after its last question; create a fresh form",
        );
      if (typeof placement === "object" && api.named(owner, placement.name) !== undefined)
        throw busyName(placement.name);
      // Recheck after lowering: an end during an asynchronous current-head read cannot revive a form.
      const exists = await ports.programExists(programId);
      if (!exists || endedPrograms.has(programId))
        throw new ProgramQuestionError({
          code: "KST_PROGRAM_ENDED",
          fault: "user",
          message: `Program ${programId} has ended`,
          repair: { id: "generate-fresh-program", params: { reason: "released", programId } },
        });
      if (closed) invalid("service-ended", "The service has ended");
      if (ending.has(programId))
        invalid(
          "form-ending",
          "The ephemeral form is ending after its last question; create a fresh form",
        );
      if (typeof placement === "object" && api.named(owner, placement.name) !== undefined)
        throw busyName(placement.name);
      // A Stop before the question registers opens nothing, and a form its creator asked with
      // ends as after its last question.
      if (signal?.aborted) {
        const aborted = { status: "cancelled", reason: "aborted" } as const;
        releaseIfLast(programId, creator, aborted);
        return aborted;
      }
      // Checked last, with nothing awaited before the question registers: parallel calls race here.
      if (placement === "chat") refuseSecondChatQuestion(context.sessionId);
      const question = ownHelmQuestion({
        kind: "program",
        questionId: ports.mintId?.() ?? globalThis.crypto.randomUUID(),
        ...context,
        programId,
        placement,
        propsEncoded: encoded.ok ? encoded.encoded : "",
      }) as HelmProgramQuestion;
      return new Promise((resolve, reject) => {
        const abort = () => {
          finish(question.questionId, { status: "cancelled", reason: "aborted" });
        };
        waiting.set(question.questionId, {
          kind: "program",
          question,
          contract,
          creator,
          resolve,
          reject,
          detach: () => signal?.removeEventListener("abort", abort),
        });
        runChanged(question);
        emit({ question, ownerUserId: owner, action: { type: "question-opened", question } });
        signal?.addEventListener("abort", abort, { once: true });
      });
    },
    /**
     * What `ask` refuses before it reads the program, for a form `owner` would create: a
     * malformed placement, `result` lowering, a busy name and a second open chat question. A
     * template form checks them before creating its program, so a refusal leaves none, and passes
     * the returned contract to `ask`.
     */
    async precheck(
      args: { readonly result: string; readonly placement: unknown },
      context: { readonly sessionId: string },
      owner: string | null,
    ): Promise<TransportValueContract> {
      if (closed) invalidQuestion("service-ended", "The service has ended");
      const placement = ownPlacement(args.placement);
      const contract = await lowerResult(args.result);
      if (typeof placement === "object" && api.named(owner, placement.name) !== undefined)
        throw busyName(placement.name);
      if (placement === "chat") refuseSecondChatQuestion(context.sessionId);
      return contract;
    },
    /**
     * `ask_questions`: holds the call until the person answers or skips. A Stop rejects it with an
     * `AbortError`, so the call returns nothing, as a restart does.
     */
    async askChoices(
      args: Record<string, unknown>,
      { conversationOwner, ...context }: QuestionAskerV1 & { readonly runId?: string },
      signal?: AbortSignal,
    ): Promise<ChoicesQuestionResult> {
      if (closed) invalidQuestion("service-ended", "The service has ended");
      let questions;
      try {
        if (Object.keys(args).some((key) => key !== "questions"))
          throw new TypeError("ask_questions takes only questions");
        questions = ownAskQuestionsV1(args.questions);
      } catch (error) {
        return invalidQuestion("arguments", error instanceof Error ? error.message : String(error));
      }
      signal?.throwIfAborted();
      refuseSecondChatQuestion(context.sessionId);
      const question = ownHelmQuestion({
        kind: "choices",
        questionId: ports.mintId?.() ?? globalThis.crypto.randomUUID(),
        ...context,
        questions,
        placement: "chat",
      }) as HelmChoicesQuestion;
      return new Promise((resolve, reject) => {
        const abort = () => {
          const row = waiting.get(question.questionId);
          if (row === undefined) return;
          take(row);
          reject(signal?.reason ?? new DOMException("The question was stopped", "AbortError"));
        };
        waiting.set(question.questionId, {
          kind: "choices",
          question,
          conversationOwner,
          resolve,
          reject,
          detach: () => signal?.removeEventListener("abort", abort),
        });
        runChanged(question);
        emit({ question, ownerUserId: null, action: { type: "question-opened", question } });
        signal?.addEventListener("abort", abort, { once: true });
      });
    },
    /**
     * A `data_update` or `data_remove` call's hold, shown on the call's tool row until the person
     * answers: `cancel` declines it, typed text replies, {@link settleRowHold} closes it once a
     * confirmation settled the hold. A Stop rejects it with an `AbortError`, as a restart does. Throws
     * the refusals `ask_questions` throws before anything registers, a second open chat question
     * among them.
     */
    askRowHold(
      hold: DatabaseCleanupResultV1,
      { conversationOwner, ...context }: QuestionAskerV1,
      signal?: AbortSignal,
    ): Promise<RowHoldQuestionAnswer> {
      if (closed) invalidQuestion("service-ended", "The service has ended");
      signal?.throwIfAborted();
      refuseSecondChatQuestion(context.sessionId);
      const question = ownHelmQuestion({
        kind: "row-hold",
        questionId: ports.mintId?.() ?? globalThis.crypto.randomUUID(),
        ...context,
        placement: "chat",
        hold,
      }) as HelmRowHoldQuestion;
      return new Promise((resolve, reject) => {
        const abort = () => {
          const row = waiting.get(question.questionId);
          if (row === undefined) return;
          take(row);
          reject(signal?.reason ?? new DOMException("The question was stopped", "AbortError"));
        };
        waiting.set(question.questionId, {
          kind: "row-hold",
          question,
          conversationOwner,
          resolve,
          reject,
          detach: () => signal?.removeEventListener("abort", abort),
        });
        emit({ question, ownerUserId: null, action: { type: "question-opened", question } });
        signal?.addEventListener("abort", abort, { once: true });
      });
    },
    /** The row hold `operationId` settled through a confirmation: its question closes `settled`. */
    settleRowHold(operationId: string): void {
      for (const row of [...waiting.values()])
        if (row.kind === "row-hold" && row.question.hold.operationId === operationId)
          finishRowHold(row.question.questionId, { status: "settled" });
    },
    /**
     * A program question's form value, or a `choices` question's answers: one per question, each
     * `{ question, selected, custom }`. An invalid value leaves the question open with its issues.
     */
    submit(questionId: string, encodedValue: string): ProgramQuestionReply {
      const row = waiting.get(questionId);
      if (row === undefined) return closedProgramQuestion();
      if (row.kind === "row-hold") return wrongAction("submit", "row-hold");
      const decoded = decodeOperationResult(encodedValue);
      if (!decoded.ok)
        return { ok: false, issues: [{ path: [], expected: "server-call codec data" }] };
      if (row.kind === "choices") {
        const checked = checkAskQuestionAnswersV1(row.question.questions, decoded.value);
        if (!checked.ok) return { ok: false, issues: checked.issues };
        finishChoices(questionId, { status: "answered", answers: checked.answers });
        return { ok: true };
      }
      const checked = validateResultValue(decoded.value, row.contract);
      if (!checked.ok) return { ok: false, issues: checked.issues };
      finish(questionId, { status: "answered", value: checked.value });
      return { ok: true };
    },
    /** A program question's Cancel, or a row hold's Decline. */
    cancel(questionId: string): ProgramQuestionReply {
      const kind = waiting.get(questionId)?.kind;
      if (kind === "choices") return wrongAction("cancel", "choices");
      if (kind === "row-hold")
        return finishRowHold(questionId, { status: "declined" })
          ? { ok: true }
          : closedProgramQuestion();
      return finish(questionId, { status: "cancelled", reason: "user" })
        ? { ok: true }
        : closedProgramQuestion();
    },
    fail(questionId: string, diagnostic: ProgramDiagnosticV1): ProgramQuestionReply {
      const kind = waiting.get(questionId)?.kind;
      if (kind === "choices" || kind === "row-hold") return wrongAction("fail", kind);
      return finish(questionId, { status: "cancelled", reason: "form-failed", diagnostic })
        ? { ok: true }
        : closedProgramQuestion();
    },
    /**
     * A message typed in conversation `sessionId` answers its open chat-placement
     * question, of either kind, with `replied`; false when none is open. Dialog, workspace and
     * named questions keep waiting. Helm's request: the check and the record are one synchronous
     * step, so no close lands between them, and Helm sends the text on only after a false answer.
     */
    async reply(sessionId: string, text: string): Promise<boolean> {
      const row = [...waiting.values()].find(
        (candidate) =>
          candidate.question.sessionId === sessionId && candidate.question.placement === "chat",
      );
      if (row === undefined) return false;
      const replied = { status: "replied", text } as const;
      return row.kind === "choices"
        ? finishChoices(row.question.questionId, replied)
        : row.kind === "row-hold"
          ? finishRowHold(row.question.questionId, replied)
          : finish(row.question.questionId, replied);
    },
    /**
     * A Stop of conversation `sessionId`'s turn: its questions end at once, as their aborted calls
     * would (a program question `cancelled` `aborted`, a choices question with an `AbortError`).
     * Each call's own abort arrives later over the MCP socket and finds nothing, so a message typed
     * in between cannot answer a question whose call Pi already cancelled.
     */
    abortConversation(sessionId: string): void {
      for (const row of [...waiting.values()]) {
        if (row.question.sessionId !== sessionId) continue;
        if (row.kind === "program") {
          finish(row.question.questionId, { status: "cancelled", reason: "aborted" });
          continue;
        }
        take(row);
        row.reject(new DOMException("The question was stopped", "AbortError"));
      }
    },
    /** "Use your defaults": a `choices` question resolves `skipped`. */
    skip(questionId: string): ProgramQuestionReply {
      const kind = waiting.get(questionId)?.kind;
      if (kind === "program" || kind === "row-hold") return wrongAction("skip", kind);
      return finishChoices(questionId, { status: "skipped" })
        ? { ok: true }
        : closedProgramQuestion();
    },
    programEnded(programId: string) {
      endedPrograms.add(programId);
      for (const row of programRows())
        if (row.question.programId === programId)
          finish(row.question.questionId, { status: "cancelled", reason: "program-ended" });
    },
    authoringFailed(programId: string) {
      for (const row of programRows())
        if (row.question.programId === programId)
          api.fail(
            row.question.questionId,
            questionDiagnostic(
              "KST_QUESTION_FORM_FAILED",
              "no-settled-revision",
              "The question form ended authoring without a settled revision",
            ),
          );
    },
    /** Restart produces no tool result. The process owns both registry and held calls. */
    close() {
      closed = true;
      for (const row of waiting.values()) {
        row.detach();
        const error = new Error("The question's service ended");
        error.name = "AbortError";
        row.reject(error);
      }
      waiting.clear();
      listeners.clear();
    },
  };
  return Object.freeze(api);
}
export type ProgramQuestions = ReturnType<typeof createProgramQuestions>;

const TEMPLATE_FORM_KEYS = new Set(["template", "result", "fills", "placement"]);
/**
 * `await_program`'s template shape: `template` and `result`, with `fills` and `placement`. The tool
 * fills `result` itself and `definition` derives from it, so a supplied one refuses KST_QUESTION_REQUEST_INVALID
 * `fills`: the filler would keep it, and a copy that disagreed with `result` fails every submit.
 */
function ownTemplateFormArgs(args: Record<string, unknown>): TemplateFormRequestV1 {
  if (args.programId !== undefined)
    invalidQuestion("arguments", "await_program takes programId or template, not both");
  if (args.props !== undefined)
    invalidQuestion("props", "A template form takes no props; the host supplies submit and cancel");
  const extra = Object.keys(args).find((key) => !TEMPLATE_FORM_KEYS.has(key));
  if (extra !== undefined) invalidQuestion("arguments", `await_program does not take ${extra}`);
  if (args.template !== "Form" && args.template !== "Wizard")
    return invalidQuestion("arguments", "template is Form or Wizard");
  if (typeof args.result !== "string" || args.result.length === 0)
    return invalidQuestion("arguments", "await_program requires a TypeScript result type");
  let fills: SourceTargetTemplateFillsV1;
  try {
    // Only an absent `fills` means none; null is malformed.
    fills = ownSourceTargetTemplateFillsV1(args.fills === undefined ? {} : args.fills, "fills");
  } catch (error) {
    return invalidQuestion("fills", errorText(error));
  }
  for (const slot of ["result", "definition"])
    if (Object.hasOwn(fills, slot))
      invalidQuestion(
        "fills",
        `fills.${slot} is not supplied: the form's result is await_program's result, and its definition derives from it`,
      );
  return Object.freeze({ template: args.template, result: args.result, fills });
}

/** The live conversation an attachment's question tools ask in, and who started its running chat turn. */
export interface QuestionConversationV1 {
  readonly conversationId: string;
  readonly origin: "app" | "panel";
  /** Its row owner (`ConversationIndexRow.ownerUserId`): a user's program chat's, else null. */
  readonly ownerUserId: string | null;
}

/** A chat question's asker: the conversation and call, and that conversation's row owner. */
export interface QuestionAskerV1 {
  readonly sessionId: string;
  readonly toolCallId: string;
  readonly conversationOwner: string | null;
}

/** A question tool's handler: its result, or a thrown coded refusal. */
export type QuestionToolHandler<C, R> = (
  args: Record<string, unknown>,
  context: C,
  signal?: AbortSignal,
) => Promise<R>;

/**
 * Both question tools of one conversation, `await_program` and `ask_questions`, behind one policy
 * check. A conversation without a question host (a terminal attachment) has neither tool in its
 * grant. Checked in order, each refusal before a question registers:
 * - Bound program runs: a running generation run of the bound program asks only when
 *   interactive, else KST_QUESTION_REQUEST_INVALID `non-interactive`; chat turns and runs never overlap on one
 *   conversation, so an ask during a run is the run's question and carries its run id.
 * - KST_QUESTION_REQUEST_INVALID `conversation-scope` when the attachment has no live conversation, question registry
 *   or tool-call identity.
 * - Placement: `workspace` only in a panel-origin chat turn that no run asks in, else KST_QUESTION_REQUEST_INVALID
 *   `placement`; `chat`, `dialog` and `{name}` always. `ask_questions` is always `chat`.
 * - `await_program` forms: a program the conversation's target policy admits (`admit`), other than
 *   its bound program, whose last answer would otherwise end it: KST_TARGET_OUTSIDE_PROGRAM_GRANT `target-not-granted`.
 *   Without `admit` every form is admitted.
 * - The registry then refuses a second open chat-placement question of the conversation, from either
 *   tool, KST_QUESTION_REQUEST_INVALID `question-open`.
 *
 * `await_program`'s template shape (`template` in place of `programId`) creates its form first:
 * argument refusals and the registry's `precheck` come before the create, so a refusal leaves no
 * program. A create the fill or the gate refuses returns `refused` and asks nothing. When `ask`
 * throws after the create, the form is discarded; a Stop reaches `ask`, which ends it.
 */
export function conversationQuestionAsk<C extends { readonly toolCallId?: string }>(input: {
  readonly questions: () => ProgramQuestions | undefined;
  /** A request to serving: the conversation whose child holds the asking attachment. */
  readonly conversation: () => Promise<QuestionConversationV1 | undefined>;
  /** The conversation's bound program and its running generation run, or null. */
  readonly boundProgram?: {
    readonly programId: string;
    readonly run: () => { readonly runId: string; readonly interactive: boolean } | null;
  };
  /** The target policy's admission; throws its coded refusal for a program outside it. */
  readonly admit?: (programId: string, context: C) => Promise<void>;
  /** `await_program`'s template shape; absent, it refuses KST_QUESTION_REQUEST_INVALID `conversation-scope`. */
  readonly templateForms?: {
    /** The owner a create records for the asking conversation: a `{ name }` placement keys on it. */
    readonly ownerOf: (context: C) => string | null;
    /** Fills and creates the form as an unnamed ephemeral program (`template-form-create.ts`). */
    readonly create: (request: TemplateFormRequestV1, context: C) => Promise<TemplateFormCreatedV1>;
    /** Ends a created form that no question shows; never throws. */
    readonly discard: (programId: string) => Promise<void>;
  };
}): {
  readonly awaitProgram: QuestionToolHandler<C, ProgramQuestionResult>;
  readonly askQuestions: QuestionToolHandler<C, ChoicesQuestionResult>;
} {
  const placement = (message: string): never => {
    throw new ProgramQuestionError(
      questionDiagnostic("KST_QUESTION_REQUEST_INVALID", "placement", message),
    );
  };
  /** Who may ask, and where: the registry and the identity a question registers with. */
  const admitAsk = async (tool: string, context: C, asked: unknown) => {
    const conversation = await input.conversation();
    const active = input.boundProgram?.run() ?? null;
    if (active !== null && !active.interactive) {
      throw new ProgramQuestionError(
        questionDiagnostic(
          "KST_QUESTION_REQUEST_INVALID",
          "non-interactive",
          "This generation run cannot ask the user: repair and retry runs never ask, and a generate run asks only when started with onAsk or interactive; complete the run from its request",
        ),
      );
    }
    if (active !== null && asked === "workspace")
      placement(
        "A generation run asks in chat, dialog or a named mount; workspace is not available",
      );
    const owner = input.questions();
    if (conversation === undefined || owner === undefined || context.toolCallId === undefined) {
      throw new ProgramQuestionError(
        questionDiagnostic(
          "KST_QUESTION_REQUEST_INVALID",
          "conversation-scope",
          `${tool} requires a live conversation and tool-call identity`,
        ),
      );
    }
    if (asked === "workspace" && conversation.origin === "app") {
      placement(
        "A message sent from the application asks in chat, dialog or a named mount; workspace is available only for messages sent from Studio",
      );
    }
    return {
      owner,
      conversation,
      identity: {
        sessionId: conversation.conversationId,
        toolCallId: context.toolCallId,
        ...(active === null ? {} : { runId: active.runId }),
      },
    };
  };
  const templateForm = async (
    owner: ProgramQuestions,
    identity: Parameters<ProgramQuestions["ask"]>[1],
    args: Record<string, unknown>,
    context: C,
    signal: AbortSignal | undefined,
  ): Promise<ProgramQuestionResult> => {
    const request = ownTemplateFormArgs(args);
    const forms = input.templateForms;
    if (forms === undefined)
      return invalidQuestion(
        "conversation-scope",
        "This conversation cannot create a template form",
      );
    const contract = await owner.precheck(
      { result: request.result, placement: args.placement },
      identity,
      forms.ownerOf(context),
    );
    const created = await forms.create(request, context);
    if (created.status !== "created") return created;
    try {
      return await owner.ask(
        {
          programId: created.programId,
          result: request.result,
          ...(args.placement === undefined ? {} : { placement: args.placement }),
        },
        identity,
        signal,
        contract,
      );
    } catch (error) {
      await forms.discard(created.programId);
      throw error;
    }
  };
  return Object.freeze({
    async awaitProgram(args: Record<string, unknown>, context: C, signal?: AbortSignal) {
      const { owner, identity } = await admitAsk("await_program", context, args.placement);
      if (args.template !== undefined)
        return await templateForm(owner, identity, args, context, signal);
      // A malformed programId is left to the registry's KST_QUESTION_REQUEST_INVALID `arguments` refusal.
      const bound = input.boundProgram?.programId;
      if (typeof args.programId === "string" && args.programId.length > 0) {
        const target = { kind: "program" as const, programId: args.programId };
        try {
          if (bound !== undefined && args.programId === bound)
            throw programTargetNotGrantedV1(bound, "await_program", target);
          await input.admit?.(args.programId, context);
        } catch (error) {
          const coded = error as Error & {
            readonly code?: unknown;
            readonly fault?: ProgramDiagnosticV1["fault"];
            readonly repair?: ProgramDiagnosticV1["repair"];
          };
          if (typeof coded.code !== "string" || coded.repair === undefined) throw error;
          throw new ProgramQuestionError({
            code: coded.code,
            fault: coded.fault ?? "user",
            message: coded.message,
            repair: coded.repair,
          });
        }
      }
      return await owner.ask(args, identity, signal);
    },
    async askQuestions(args: Record<string, unknown>, context: C, signal?: AbortSignal) {
      const { owner, conversation, identity } = await admitAsk("ask_questions", context, "chat");
      return await owner.askChoices(
        args,
        { ...identity, conversationOwner: conversation.ownerUserId },
        signal,
      );
    },
  });
}

/** The cleanup owner's half of a held row change ({@link conversationRowHold}). */
export interface RowHoldAnswersV1 {
  claim(
    operationId: string,
  ): Promise<{ readonly answer: Promise<DatabaseCleanupResultV1> } | DatabaseCleanupResultV1>;
  decline(operationId: string): Promise<DatabaseCleanupResultV1>;
}

/**
 * A `data_update` or `data_remove` call in a conversation with a person: a `confirmation-required`
 * result keeps the call open on a row-hold question in the call's tool row, and the call returns the
 * outcome the person gives the hold. A confirmation (the card's, or `karst confirm`) returns its
 * outcome; Decline returns `declined`; a typed message returns `declined` with the message as
 * `reply`. A Stop or a refused question declines the hold and ends the call with the error, and
 * the next start declines a hold a call waited on (`claim` marks it): no consent can land after the
 * agent stopped waiting. A confirmation already under way wins over a decline. Only the call that
 * claimed a hold waits on it or declines it; another call on the same hold returns the owner's
 * refusal. Any other result returns as it is, and so does a hold with no live
 * conversation, question registry or tool-call identity to ask through (a terminal attachment),
 * whose person answers with `karst confirm`.
 *
 * The conversation's calls run `call` (the request) one at a time, in the order they start: one the
 * model sends while another waits for the person waits too, then requests, so a reply's parallel
 * calls each ask in turn instead of being refused while the first waits (hand-written.plant-stock.1,
 * run 20261128T131436991Z-3d32ef). After the person declines one, the calls waiting behind it do
 * not run and say so, since the person's answer may change them. A Stop of a waiting call ends it
 * with the signal's reason; the calls behind it still wait for the one ahead.
 */
export function conversationRowHold<C extends { readonly toolCallId?: string }>(input: {
  readonly questions: () => ProgramQuestions | undefined;
  /** A request to serving: the conversation whose child holds the attachment. */
  readonly conversation: () => Promise<QuestionConversationV1 | undefined>;
  readonly answers: RowHoldAnswersV1;
}): (call: () => Promise<unknown>, context: C, signal?: AbortSignal) => Promise<unknown> {
  /** The latest call while one runs: it settles with the operation the person declined, or null. */
  let tail: Promise<string | null> | undefined;
  const answer = rowHoldAnswer<C>(input);
  return async (call, context, signal) => {
    const ahead = tail;
    let release!: (declined: string | null | Promise<string | null>) => void;
    const mine = new Promise<string | null>((resolve) => (release = resolve));
    tail = mine;
    void mine.then(() => {
      if (tail === mine) tail = undefined;
    });
    if (ahead !== undefined) {
      let declined: string | null;
      try {
        declined = await untilAborted(ahead, signal);
      } catch (error) {
        release(ahead);
        throw error;
      }
      if (declined !== null) {
        release(declined);
        return rowRequestRefusedV1(
          `Nothing was changed: the person declined ${declined}, which this call waited behind, so this call did not run. If their answer still asks for this change, send this call again. Check: its outcome is "completed".`,
        );
      }
    }
    let settled: unknown;
    try {
      settled = await answer(await call(), context, signal);
    } catch (error) {
      release(null);
      throw error;
    }
    const row = settled as Partial<DatabaseCleanupResultV1> | null;
    release(row?.outcome === "declined" ? (row.operationId ?? null) : null);
    return settled;
  };
}

/** `promise`, or the signal's reason once `signal` aborts first. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(signal.reason as Error);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason as Error);
    signal.addEventListener("abort", abort, { once: true });
    void promise.then((value) => {
      signal.removeEventListener("abort", abort);
      resolve(value);
    });
  });
}

/** One call's result held open until the person answers its hold ({@link conversationRowHold}). */
function rowHoldAnswer<C extends { readonly toolCallId?: string }>(input: {
  readonly questions: () => ProgramQuestions | undefined;
  readonly conversation: () => Promise<QuestionConversationV1 | undefined>;
  readonly answers: RowHoldAnswersV1;
}): (result: unknown, context: C, signal?: AbortSignal) => Promise<unknown> {
  return async (result, context, signal) => {
    let held: DatabaseCleanupResultV1;
    try {
      held = ownDatabaseCleanupResultV1(result);
    } catch {
      return result;
    }
    const conversation = await input.conversation();
    const owner = input.questions();
    const operationId = held.operationId;
    if (
      held.outcome !== "confirmation-required" ||
      operationId === null ||
      owner === undefined ||
      conversation === undefined ||
      context.toolCallId === undefined
    )
      return result;
    // Claim the hold first: a second call on the same hold (two identical requests) gets the
    // owner's refusal and never declines a hold another call waits on.
    // What the request took in its one reading stays on the outcome the hold reaches.
    const noticed = (settled: DatabaseCleanupResultV1, extra?: { reply: string }) =>
      held.notices === undefined && extra === undefined
        ? settled
        : Object.freeze({
            ...settled,
            ...extra,
            ...(held.notices === undefined ? {} : { notices: held.notices }),
          });
    const claimed = await input.answers.claim(operationId);
    if (!("answer" in claimed)) return noticed(claimed);
    let asked: Promise<RowHoldQuestionAnswer>;
    try {
      asked = owner.askRowHold(
        held,
        {
          sessionId: conversation.conversationId,
          toolCallId: context.toolCallId,
          conversationOwner: conversation.ownerUserId,
        },
        signal,
      );
    } catch (error) {
      await input.answers.decline(operationId);
      throw error;
    }
    const first = await Promise.race([
      claimed.answer.then((settled) => ({ settled }) as const),
      asked.then(
        (answer) => ({ answer }) as const,
        (error: unknown) => ({ error }) as const,
      ),
    ]);
    if ("settled" in first) {
      owner.settleRowHold(operationId);
      return noticed(first.settled);
    }
    const declined = await input.answers.decline(operationId);
    if ("error" in first) throw first.error;
    return first.answer.status === "replied"
      ? noticed(declined, { reply: first.answer.text })
      : noticed(declined);
  };
}
