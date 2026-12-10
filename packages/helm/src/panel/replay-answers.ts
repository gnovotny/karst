// Replay mode's answers (D13, D16, D25): every question a replay's call opens is answered from the
// call's recorded `answer` in the control view (`ReplayCallViewV1.answer`), with no DOM. A question
// names its call by `toolCallId`, the id the replay provider issued (`replayCallFor`). Each
// question id is handled once per page; the steps run one at a time, in the order the questions
// opened.
//
// - Delay: a dialog (`choices`, `program`, `row-hold`) is answered `REPLAY_ANSWER_DELAY_MS /
//   speed` after it opens, so the visitor sees it; a delay that ends while paused waits for Play.
//   A misfit question (`preview`) is answered at once, paused or not: it must land before the
//   save, which the core holds until its questions are answered (D25). Each is posted to the
//   route as it opens (`asked`) and once its answer was taken or a newer question replaced it
//   (`answered`, with the ids the answer gave).
// - Hold: opened while `hold` (Autoplay off), a dialog waits for `release` (Play, or its form's
//   Submit) instead of its delay; `held` reports the waiting question ids as they change, so the
//   replay pauses there. A misfit question is never held.
// - Channels: `choices` submits the answers or skips, `program` submits the value (decoded from
//   `encoded` when the recording kept the codec bytes) or cancels, `row-hold` confirms through
//   `confirm_operation` (only `saved` succeeds) or declines (`cancel`), `preview` sends
//   `answer_preview` with `consent` exactly when it asks admission and the recorded choice or
//   rename answer of each id it lists.
// - Stop (D4): a question with no matching call, a call with no answer or one of another kind, and
//   a refused answer stop the replay with a notice naming the step. A question that already closed
//   (`QuestionClosedError`) and a preview answer a newer question replaced (`changed`) are not
//   refusals: the next question is answered in turn.
//
// Example: turn 1's `ask_questions` call `t1.s3` (issued `call_t1_m1_c3`) opens choices question
// `q1` at 2x. 750 ms later the answerer submits `t1.s3`'s recorded answers to `q1`; the service
// answers `{ok: true}` and the call's result is what the recording holds.
import type { HelmCommandResult } from "@karst/chat/binding";
import { answerPreviewCommand, type AnswerPreviewCommand } from "@karst/chat/preview-question";
import { QuestionClosedError, type QuestionChannel } from "@karst/chat/program-question";
import type { HelmCommandV1, HelmQuestion } from "@karst/chat/protocol";
import {
  replayCallFor,
  type ReplayAnswerV1,
  type ReplayCallViewV1,
  type ReplayViewV1,
} from "@karst/chat/replay";
import type { ReplayCommand } from "./replay-model";

/** How long a dialog shows before its recorded answer, at 1x. */
export const REPLAY_ANSWER_DELAY_MS = 1_500;

/** The wait before `question`'s answer at `speed`: none for a misfit question (D25). */
export function replayAnswerDelayMs(question: HelmQuestion, speed: number): number {
  return question.kind === "preview" ? 0 : REPLAY_ANSWER_DELAY_MS / speed;
}

/** One answer through its channel. */
export type ReplayAnswerStep =
  | { readonly kind: "submit"; readonly value: unknown }
  | { readonly kind: "skip" }
  | { readonly kind: "cancel" }
  | { readonly kind: "confirm"; readonly operationId: string }
  | { readonly kind: "preview"; readonly command: AnswerPreviewCommand };

/** The notice of a stop at `call` (D4): one sentence naming the step. */
export function replayAnswerNotice(call: ReplayCallViewV1 | undefined, why: string): string {
  return call === undefined
    ? `Replay stopped: a question matches no recorded step.`
    : `Replay stopped: step ${call.id} (${call.tool}) ${why}.`;
}

const has = <K extends string>(answer: object, key: K): answer is Record<K, unknown> =>
  Object.hasOwn(answer, key);

/**
 * The step that answers `question` from `call`'s recorded answer, or `{fault}`, the stop's notice:
 * no call, no answer, or an answer of another kind than the question. `decode` reads codec bytes.
 */
export function replayAnswerStep(
  call: ReplayCallViewV1 | undefined,
  question: HelmQuestion,
  decode: (encoded: string) => unknown,
): { readonly step: ReplayAnswerStep } | { readonly fault: string } {
  const answer: ReplayAnswerV1 | undefined = call?.answer;
  if (call === undefined) return { fault: replayAnswerNotice(call, "") };
  if (answer === undefined) return { fault: replayAnswerNotice(call, "has no recorded answer") };
  const unfit = { fault: replayAnswerNotice(call, "has an answer of another kind") };
  switch (question.kind) {
    case "choices":
      if (has(answer, "answers")) return { step: { kind: "submit", value: answer.answers } };
      return has(answer, "skipped") ? { step: { kind: "skip" } } : unfit;
    case "program": {
      if (has(answer, "cancelled")) return { step: { kind: "cancel" } };
      if (!has(answer, "value")) return unfit;
      if (!has(answer, "encoded") || typeof answer.encoded !== "string")
        return { step: { kind: "submit", value: answer.value } };
      // The recorded result's codec bytes: `{status: "answered", value}`, a Date kept.
      try {
        const result = decode(answer.encoded) as { readonly value?: unknown } | null;
        return { step: { kind: "submit", value: result?.value } };
      } catch {
        return { fault: replayAnswerNotice(call, "has an answer that does not decode") };
      }
    }
    case "row-hold": {
      if (has(answer, "decline")) return { step: { kind: "cancel" } };
      const operationId = question.hold.operationId;
      if (!has(answer, "confirm")) return unfit;
      return operationId === null ? unfit : { step: { kind: "confirm", operationId } };
    }
    case "preview": {
      if (!has(answer, "preview")) return unfit;
      const pool = answer.preview as {
        readonly consent?: boolean;
        readonly choices?: Readonly<Record<string, unknown>>;
        readonly renames?: Readonly<Record<string, unknown>>;
      };
      const shape = question.shape;
      const pick = (ids: readonly string[], from: Readonly<Record<string, unknown>> | undefined) =>
        ids.every((id) => from !== undefined && Object.hasOwn(from, id))
          ? Object.fromEntries(ids.map((id) => [id, from![id]]))
          : null;
      const choices =
        shape !== undefined && "misfits" in shape
          ? pick(
              shape.misfits.map(({ id }) => id),
              pool.choices,
            )
          : {};
      const renames =
        shape !== undefined && "renameQuestions" in shape
          ? pick(
              shape.renameQuestions.map(({ id }) => id),
              pool.renames,
            )
          : {};
      const command =
        choices === null || renames === null
          ? null
          : answerPreviewCommand(question, {
              ...(question.admission === undefined || pool.consent === undefined
                ? {}
                : { consent: pool.consent }),
              choices: choices as never,
              renames: renames as never,
            });
      return command === null
        ? { fault: replayAnswerNotice(call, "has no recorded answer to its question") }
        : { step: { kind: "preview", command } };
    }
  }
}

/** What the answerer reads and calls; `replay-mode.ts` wires the panel's. */
export interface ReplayAnswerPorts {
  readonly channel: QuestionChannel;
  /** A Helm command to the replay's conversation (`answer_preview`, `confirm_operation`). */
  command(command: HelmCommandV1): Promise<HelmCommandResult>;
  /** A control command (a preview question's `asked` and `answered`). */
  control(command: ReplayCommand): void;
  /** Stops the replay with `notice` (D4). */
  stop(notice: string): void;
  decode(encoded: string): unknown;
  /** A mount id for a channel call: the answerer mounts no form. */
  mountId(): string;
  /** The question ids handled on this page: each is answered once, whichever panel sees it. */
  readonly handled: Set<string>;
  /** The held question ids, in the order they opened, at each change. */
  held(questionIds: readonly string[]): void;
}

/** What the answerer acts on, read again on every change. */
export interface ReplayAnswerInput {
  readonly view: ReplayViewV1 | null;
  /** The open conversation's open questions (`HelmState.openQuestions`). */
  readonly questions: readonly HelmQuestion[];
  /** The replay plays in this conversation now (replay mode's phase is `playing`, home `here`). */
  readonly active: boolean;
  readonly paused: boolean;
  readonly speed: number;
  /** Autoplay is off: a dialog opening now waits for `release`. */
  readonly hold: boolean;
}

/** Whether a refused preview answer is only a race: a newer question replaced it. */
function replaced(result: HelmCommandResult): boolean {
  if (result.ok || result.failure.kind !== "diagnostic") return false;
  return result.failure.diagnostic.repair?.params?.reason === "changed";
}

/** Whether the step was taken; false is a refusal, which stops the replay. */
async function run(
  ports: ReplayAnswerPorts,
  question: HelmQuestion,
  call: ReplayCallViewV1,
  step: ReplayAnswerStep,
): Promise<boolean> {
  const { channel } = ports;
  try {
    switch (step.kind) {
      case "submit":
        return (await channel.submit(question.questionId, ports.mountId(), step.value)).ok;
      case "skip":
        await channel.skip(question.questionId, ports.mountId());
        return true;
      case "cancel":
        await channel.cancel(question.questionId, ports.mountId());
        return true;
      case "confirm": {
        const result = await ports.command({
          type: "confirm_operation",
          operationId: step.operationId,
        });
        return (
          result.ok &&
          (result.response.data as { status?: unknown } | undefined)?.status === "saved"
        );
      }
      case "preview": {
        const result = await ports.command(step.command);
        const posted = { call: call.id, question: question.questionId };
        // Replaced: it needs no answer, and the newer question is posted as it opens.
        if (replaced(result)) {
          ports.control({ answered: posted });
          return true;
        }
        const taken =
          result.ok &&
          (result.response.data as { status?: unknown } | undefined)?.status === "taken";
        if (!taken) return false;
        const { choices, renames, consent } = step.command;
        ports.control({
          answered: {
            ...posted,
            ...(choices === undefined ? {} : { choices: Object.keys(choices) }),
            ...(renames === undefined ? {} : { renames: Object.keys(renames) }),
            ...(consent === undefined ? {} : { consent: true }),
          },
        });
        return true;
      }
    }
  } catch (error) {
    // Closed before the answer landed (a Stop, or answered elsewhere): nothing to refuse.
    return error instanceof QuestionClosedError;
  }
}

/**
 * The answerer: `update` with each change of its input; `dispose` cancels the waits. Below the
 * DOM, over `ports`, and timers `schedule` (`setTimeout` by default).
 */
export function createReplayAnswerer(
  ports: ReplayAnswerPorts,
  schedule: (run: () => void, ms: number) => () => void = (task, ms) => {
    const timer = setTimeout(task, ms);
    return () => clearTimeout(timer);
  },
) {
  let input: ReplayAnswerInput | null = null;
  let stopped = false;
  /** The answers whose delay ended, in the order their questions opened, waiting to run. */
  const due: { question: HelmQuestion; call: ReplayCallViewV1; step: ReplayAnswerStep }[] = [];
  const cancels = new Set<() => void>();
  /** The answers waiting for `release`, in the order their questions opened. */
  const held: { question: HelmQuestion; call: ReplayCallViewV1; step: ReplayAnswerStep }[] = [];
  const reportHeld = (): void => ports.held(held.map((entry) => entry.question.questionId));
  /** The steps run one at a time, so the service sees them in order. */
  let running: Promise<void> = Promise.resolve();

  const stop = (notice: string): void => {
    if (stopped) return;
    stopped = true;
    for (const cancel of cancels) cancel();
    cancels.clear();
    due.length = 0;
    if (held.length > 0) {
      held.length = 0;
      reportHeld();
    }
    ports.stop(notice);
  };

  /** Runs the due answers; while paused only the misfit answers, which the save waits on. */
  const drain = (): void => {
    if (stopped || input === null || !input.active) return;
    const paused = input.paused;
    const ready = due.filter((entry) => paused === false || entry.question.kind === "preview");
    if (ready.length === 0) return;
    due.splice(0, due.length, ...due.filter((entry) => !ready.includes(entry)));
    for (const next of ready) {
      running = running.then(async () => {
        if (stopped) return;
        if (!(await run(ports, next.question, next.call, next.step)))
          stop(replayAnswerNotice(next.call, "could not be answered as recorded"));
      });
    }
  };

  return {
    update(next: ReplayAnswerInput): void {
      input = next;
      const { view } = next;
      if (stopped || view === null || !next.active || view.state.stopped) return;
      for (const question of next.questions) {
        if (question.sessionId !== view.state.conversation) continue;
        if (ports.handled.has(question.questionId)) continue;
        ports.handled.add(question.questionId);
        const call = replayCallFor(view, question.toolCallId);
        const found = replayAnswerStep(call, question, ports.decode);
        if ("fault" in found) return stop(found.fault);
        const entry = { question, call: call!, step: found.step };
        if (question.kind === "preview")
          ports.control({ asked: { call: entry.call.id, question: question.questionId } });
        if (next.hold && question.kind !== "preview") {
          held.push(entry);
          reportHeld();
          continue;
        }
        const delay = replayAnswerDelayMs(question, next.speed);
        if (delay === 0) {
          due.push(entry);
          continue;
        }
        const cancel = schedule(() => {
          cancels.delete(cancel);
          due.push(entry);
          drain();
        }, delay);
        cancels.add(cancel);
      }
      drain();
    },
    /** Play or a held form's Submit: the held answers run, once the replay is not paused. */
    release(): void {
      if (stopped || held.length === 0) return;
      due.push(...held.splice(0));
      reportHeld();
      drain();
    },
    dispose(): void {
      for (const cancel of cancels) cancel();
      cancels.clear();
      stopped = true;
    },
  };
}
export type ReplayAnswerer = ReturnType<typeof createReplayAnswerer>;
