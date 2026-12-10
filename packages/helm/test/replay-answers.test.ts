// Replay mode's recorded answers below the DOM (`replay-answers.ts`): the step each question kind
// takes from its call's answer, and the answerer's delay, speed, pause, order and stops, over fake
// channels and a hand-run scheduler.
import { describe, expect, test } from "vitest";

import type { HelmCommandResult } from "@karst/chat/binding";
import {
  decodeQuestionValue,
  QuestionClosedError,
  type QuestionChannel,
} from "@karst/chat/program-question";
import type { HelmCommandV1, HelmQuestion } from "@karst/chat/protocol";
import type { ReplayCallViewV1, ReplayControlCommandV1, ReplayViewV1 } from "@karst/chat/replay";
import {
  createReplayAnswerer,
  replayAnswerDelayMs,
  replayAnswerStep,
  type ReplayAnswerInput,
} from "../src/panel/replay-answers";
import { encodeOperationResult } from "../../server-operation/src/index";

const ANSWERS = [{ question: "Which colour?", selected: ["Blue"], custom: "" }];
const call = (
  id: string,
  callId: string,
  tool: string,
  answer?: ReplayCallViewV1["answer"],
): ReplayCallViewV1 => ({ id, callId, turn: 1, tool, ...(answer === undefined ? {} : { answer }) });

const VIEW: ReplayViewV1 = {
  revision: 4,
  loadId: "load-1",
  prompts: ["p"],
  turns: [{ kind: "prompt" }],
  calls: [
    call("t1.s1", "call_t1_m1_c1", "ask_questions", { answers: ANSWERS }),
    call("t1.s2", "call_t1_m1_c2", "ask_questions", { skipped: true }),
    call("t1.s3", "call_t1_m2_c1", "source_edit", {
      preview: {
        consent: true,
        choices: { "enum/t/f/a": { action: "map-value", to: "b" } },
        renames: { "rename/field/t/x": { action: "unrelated" } },
      },
    }),
    call("t1.s4", "call_t1_m3_c1", "data_remove", { confirm: true }),
    call("t1.s5", "call_t1_m3_c2", "data_update", { decline: true }),
    call("t1.s6", "call_t1_m4_c1", "await_program", { value: { n: 1 } }),
    call("t1.s7", "call_t1_m4_c2", "await_program", { cancelled: true }),
    call("t1.s8", "call_t1_m5_c1", "source_read"),
  ],
  model: null,
  name: null,
  onDivergence: "stop",
  holdBefore: [],
  state: {
    speed: 2,
    paused: false,
    stopped: false,
    checkedThrough: null,
    held: [],
    conversation: "c1",
  },
};
const byId = (id: string) => VIEW.calls.find((entry) => entry.id === id)!;
const tail = (id: string) => `${byId(id).callId}|fc_x`;

const choices = (questionId: string, id: string): HelmQuestion => ({
  kind: "choices",
  questionId,
  toolCallId: tail(id),
  sessionId: "c1",
  questions: [{ question: "Which colour?", options: [{ label: "Blue" }] }],
  placement: "chat",
});
const program = (questionId: string, id: string): HelmQuestion => ({
  kind: "program",
  questionId,
  toolCallId: tail(id),
  sessionId: "c1",
  programId: "p",
  propsEncoded: "",
  placement: "chat",
});
const rowHold = (questionId: string, id: string): HelmQuestion =>
  ({
    kind: "row-hold",
    questionId,
    toolCallId: tail(id),
    sessionId: "c1",
    placement: "chat",
    hold: { operationId: "op-1" },
  }) as unknown as HelmQuestion;
const preview = (
  questionId: string,
  shape: "misfits" | "renames" | "none",
  admission = true,
): HelmQuestion =>
  ({
    kind: "preview",
    questionId,
    toolCallId: tail("t1.s3"),
    sessionId: "c1",
    placement: "chat",
    ...(admission
      ? { admission: { reasons: ["r"], allowed: [], asked: [], more: 0, total: 1 } }
      : {}),
    ...(shape === "misfits"
      ? { shape: { misfits: [{ id: "enum/t/f/a" }], prefilledChoices: {} } }
      : shape === "renames"
        ? { shape: { renameQuestions: [{ id: "rename/field/t/x" }], renames: {} } }
        : {}),
  }) as unknown as HelmQuestion;
const decode = (encoded: string): unknown => JSON.parse(encoded.slice(encoded.indexOf("\n") + 1));

describe("the step of each question kind", () => {
  test("a dialog takes its call's answer through its channel", () => {
    expect(replayAnswerStep(byId("t1.s1"), choices("q", "t1.s1"), decode)).toEqual({
      step: { kind: "submit", value: ANSWERS },
    });
    expect(replayAnswerStep(byId("t1.s2"), choices("q", "t1.s2"), decode)).toEqual({
      step: { kind: "skip" },
    });
    expect(replayAnswerStep(byId("t1.s6"), program("q", "t1.s6"), decode)).toEqual({
      step: { kind: "submit", value: { n: 1 } },
    });
    expect(replayAnswerStep(byId("t1.s7"), program("q", "t1.s7"), decode)).toEqual({
      step: { kind: "cancel" },
    });
    expect(replayAnswerStep(byId("t1.s4"), rowHold("q", "t1.s4"), decode)).toEqual({
      step: { kind: "confirm", operationId: "op-1" },
    });
    expect(replayAnswerStep(byId("t1.s5"), rowHold("q", "t1.s5"), decode)).toEqual({
      step: { kind: "cancel" },
    });
  });

  test("an await_program value with codec bytes submits the decoded result's value", () => {
    // Real codec bytes in each value domain: a Date (dated), an undefined field (optional), JSON.
    for (const value of [{ at: new Date(0) }, { at: new Date(0), note: undefined }, { n: 1 }]) {
      const encoded = encodeOperationResult({ status: "answered", value });
      if (!encoded.ok) throw new Error("not encoded");
      const recorded = call("t1.s6", "call_t1_m4_c1", "await_program", {
        value: JSON.parse(JSON.stringify(value)) as unknown,
        encoded: encoded.encoded,
      });
      const found = replayAnswerStep(recorded, program("q", "t1.s6"), decodeQuestionValue);
      expect(found).toEqual({ step: { kind: "submit", value } });
      const submitted = "step" in found && found.step.kind === "submit" ? found.step.value : null;
      expect(Object.keys(submitted as object)).toEqual(Object.keys(value));
    }
    const broken = call("t1.s6", "call_t1_m4_c1", "await_program", {
      value: {},
      encoded: "karst.server-operation.v1/value/dated\n[",
    });
    expect(replayAnswerStep(broken, program("q", "t1.s6"), decodeQuestionValue)).toEqual({
      fault: "Replay stopped: step t1.s6 (await_program) has an answer that does not decode.",
    });
  });

  test("a misfit question takes consent when it asks admission and each listed id's answer", () => {
    expect(replayAnswerStep(byId("t1.s3"), preview("e:1", "misfits"), decode)).toEqual({
      step: {
        kind: "preview",
        command: {
          type: "answer_preview",
          questionId: "e:1",
          consent: true,
          choices: { "enum/t/f/a": { action: "map-value", to: "b" } },
        },
      },
    });
    expect(replayAnswerStep(byId("t1.s3"), preview("e:2", "renames", false), decode)).toEqual({
      step: {
        kind: "preview",
        command: {
          type: "answer_preview",
          questionId: "e:2",
          renames: { "rename/field/t/x": { action: "unrelated" } },
        },
      },
    });
    // A listed misfit the recording holds no choice for.
    const fewer = call("t1.s3", "call_t1_m2_c1", "source_edit", { preview: { consent: true } });
    expect(replayAnswerStep(fewer, preview("e:3", "misfits"), decode)).toEqual({
      fault: "Replay stopped: step t1.s3 (source_edit) has no recorded answer to its question.",
    });
    // Admission asked, no consent recorded.
    const noConsent = call("t1.s3", "call_t1_m2_c1", "source_edit", {
      preview: { choices: { "enum/t/f/a": { action: "keep-one" } } },
    });
    expect(replayAnswerStep(noConsent, preview("e:4", "misfits"), decode)).toHaveProperty("fault");
  });

  test("no call, no answer or an answer of another kind is a fault naming the step", () => {
    expect(replayAnswerStep(undefined, choices("q", "t1.s1"), decode)).toEqual({
      fault: "Replay stopped: a question matches no recorded step.",
    });
    expect(replayAnswerStep(byId("t1.s8"), choices("q", "t1.s8"), decode)).toEqual({
      fault: "Replay stopped: step t1.s8 (source_read) has no recorded answer.",
    });
    expect(replayAnswerStep(byId("t1.s4"), choices("q", "t1.s4"), decode)).toEqual({
      fault: "Replay stopped: step t1.s4 (data_remove) has an answer of another kind.",
    });
  });

  test("a dialog waits 1.5 s divided by the speed; a misfit question none", () => {
    expect(replayAnswerDelayMs(choices("q", "t1.s1"), 2)).toBe(750);
    expect(replayAnswerDelayMs(rowHold("q", "t1.s4"), 4)).toBe(375);
    expect(replayAnswerDelayMs(preview("e:1", "misfits"), 1)).toBe(0);
  });
});

const OK = (data: unknown): HelmCommandResult =>
  ({
    ok: true,
    response: { id: "r", ok: true, command: "x", data },
  }) as unknown as HelmCommandResult;
const REFUSED = (reason: string): HelmCommandResult =>
  ({
    ok: false,
    failure: {
      kind: "diagnostic",
      requestId: null,
      command: "answer_preview",
      diagnostic: { code: "KST_PREVIEW_ANSWER_NOT_RECORDED", repair: { params: { reason } } },
    },
  }) as unknown as HelmCommandResult;

/** An answerer over recording fakes; `tasks` are its scheduled waits, run by hand. */
function answerer(
  options: {
    readonly submit?: () => Promise<{ ok: boolean }>;
    readonly command?: (command: HelmCommandV1) => HelmCommandResult;
  } = {},
) {
  const log: unknown[] = [];
  const stops: string[] = [];
  const tasks: { ms: number; run: () => void; cancelled: boolean }[] = [];
  const channel: QuestionChannel = {
    submit: async (id, _mount, value) => {
      log.push(["submit", id, value]);
      const result = (await options.submit?.()) ?? { ok: true };
      return result.ok ? { ok: true } : { ok: false, issues: [] };
    },
    skip: async (id) => void log.push(["skip", id]),
    cancel: async (id) => void log.push(["cancel", id]),
    fail: async (id) => void log.push(["fail", id]),
  };
  const handled = new Set<string>();
  const held: (readonly string[])[] = [];
  const instance = createReplayAnswerer(
    {
      channel,
      command: async (command) => {
        log.push(["command", command]);
        return (
          options.command?.(command) ??
          OK({ status: command.type === "answer_preview" ? "taken" : "saved" })
        );
      },
      control: (command: ReplayControlCommandV1) => void log.push(["control", command]),
      stop: (notice) => void stops.push(notice),
      decode,
      mountId: () => "m",
      handled,
      held: (ids) => void held.push(ids),
    },
    (run, ms) => {
      const task = { ms, run, cancelled: false };
      tasks.push(task);
      return () => {
        task.cancelled = true;
      };
    },
  );
  const input = (next: Partial<ReplayAnswerInput>): ReplayAnswerInput => ({
    view: VIEW,
    questions: [],
    active: true,
    paused: false,
    speed: 2,
    hold: false,
    ...next,
  });
  const runDue = async () => {
    for (const task of tasks.splice(0)) if (!task.cancelled) task.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const idle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { instance, log, stops, tasks, handled, held, input, runDue, idle };
}

describe("the answerer", () => {
  test("with Autoplay off a dialog waits for release, not its delay; a misfit question does not", async () => {
    const run = answerer();
    run.instance.update(
      run.input({
        questions: [choices("q1", "t1.s1"), preview("e:1", "misfits")],
        hold: true,
      }),
    );
    await run.idle();
    expect(run.tasks).toEqual([]);
    expect(run.held).toEqual([["q1"]]);
    // The misfit question went at once; the dialog waits.
    expect(run.log.filter((entry) => (entry as unknown[])[0] === "submit")).toEqual([]);
    run.instance.release();
    await run.idle();
    expect(run.held).toEqual([["q1"], []]);
    expect(run.log.filter((entry) => (entry as unknown[])[0] === "submit")).toEqual([
      ["submit", "q1", ANSWERS],
    ]);
  });

  test("a released hold still waits while paused", async () => {
    const run = answerer();
    run.instance.update(
      run.input({ questions: [choices("q1", "t1.s1")], hold: true, paused: true }),
    );
    run.instance.release();
    await run.idle();
    expect(run.log).toEqual([]);
    run.instance.update(run.input({ questions: [choices("q1", "t1.s1")], hold: true }));
    await run.idle();
    expect(run.log).toEqual([["submit", "q1", ANSWERS]]);
  });

  test("answers each dialog once after its delay at the speed, in the order they opened", async () => {
    const run = answerer();
    const open = [choices("q1", "t1.s1"), rowHold("q2", "t1.s4")];
    run.instance.update(run.input({ questions: open, speed: 4 }));
    expect(run.tasks.map(({ ms }) => ms)).toEqual([375, 375]);
    expect(run.log).toEqual([]);
    // The same questions again (a re-render, the other panel) schedule nothing.
    run.instance.update(run.input({ questions: open, speed: 4 }));
    expect(run.tasks).toHaveLength(2);
    await run.runDue();
    await run.idle();
    expect(run.log).toEqual([
      ["submit", "q1", ANSWERS],
      ["command", { type: "confirm_operation", operationId: "op-1" }],
    ]);
    expect(run.stops).toEqual([]);
  });

  test("a delay that ends while paused waits for Play; a misfit question is answered at once, paused", async () => {
    const run = answerer();
    run.instance.update(run.input({ questions: [choices("q1", "t1.s1")], paused: true }));
    await run.runDue();
    expect(run.log).toEqual([]);
    run.instance.update(
      run.input({
        questions: [choices("q1", "t1.s1"), preview("e:1", "misfits")],
        paused: true,
      }),
    );
    await run.idle();
    // At once: the save waits for it. Posted as it opens and once taken, with the ids it gave.
    expect(run.log).toEqual([
      ["control", { asked: { call: "t1.s3", question: "e:1" } }],
      [
        "command",
        {
          type: "answer_preview",
          questionId: "e:1",
          consent: true,
          choices: { "enum/t/f/a": { action: "map-value", to: "b" } },
        },
      ],
      [
        "control",
        { answered: { call: "t1.s3", question: "e:1", choices: ["enum/t/f/a"], consent: true } },
      ],
    ]);
    run.instance.update(run.input({ questions: [choices("q1", "t1.s1")], paused: false }));
    await run.idle();
    expect(run.log.at(-1)).toEqual(["submit", "q1", ANSWERS]);
  });

  test("acts only while active, in the replay's conversation, before a stop", async () => {
    const run = answerer();
    const other = { ...choices("q1", "t1.s1"), sessionId: "c2" };
    run.instance.update(run.input({ questions: [other] }));
    run.instance.update(run.input({ questions: [choices("q2", "t1.s1")], active: false }));
    run.instance.update(
      run.input({
        questions: [choices("q3", "t1.s1")],
        view: { ...VIEW, state: { ...VIEW.state, stopped: true } },
      }),
    );
    expect(run.tasks).toEqual([]);
    expect(run.handled.size).toBe(0);
  });

  test("a refused answer stops the replay once, naming the step, and cancels the waits", async () => {
    const run = answerer({ submit: async () => ({ ok: false }) });
    run.instance.update(run.input({ questions: [choices("q1", "t1.s1"), choices("q2", "t1.s2")] }));
    const [first] = run.tasks.splice(0, 1);
    first!.run();
    await run.idle();
    expect(run.stops).toEqual([
      "Replay stopped: step t1.s1 (ask_questions) could not be answered as recorded.",
    ]);
    expect(run.tasks.every(({ cancelled }) => cancelled)).toBe(true);
    run.instance.update(run.input({ questions: [choices("q3", "t1.s2")] }));
    expect(run.tasks.filter(({ cancelled }) => !cancelled)).toEqual([]);
  });

  test("a confirm that does not save, and a preview answer refused but not replaced, stop", async () => {
    const unsaved = answerer({ command: () => OK({ status: "confirmation-required" }) });
    unsaved.instance.update(unsaved.input({ questions: [rowHold("q1", "t1.s4")] }));
    await unsaved.runDue();
    await unsaved.idle();
    expect(unsaved.stops).toEqual([
      "Replay stopped: step t1.s4 (data_remove) could not be answered as recorded.",
    ]);
    const closed = answerer({ command: () => REFUSED("closed") });
    closed.instance.update(closed.input({ questions: [preview("e:1", "misfits")] }));
    await closed.idle();
    expect(closed.stops).toHaveLength(1);
    expect(closed.log.filter((entry) => (entry as unknown[])[0] === "control")).toEqual([
      ["control", { asked: { call: "t1.s3", question: "e:1" } }],
    ]);
    // A newer question replaced it: not a refusal; it is posted answered with no ids, and the
    // newer one is answered in turn.
    const changed = answerer({ command: () => REFUSED("changed") });
    changed.instance.update(changed.input({ questions: [preview("e:1", "misfits")] }));
    await changed.idle();
    expect(changed.stops).toEqual([]);
    expect(changed.log.at(-1)).toEqual([
      "control",
      { answered: { call: "t1.s3", question: "e:1" } },
    ]);
  });

  test("a question that closed before its answer landed is not a refusal", async () => {
    const run = answerer({
      submit: async () => {
        throw new QuestionClosedError();
      },
    });
    run.instance.update(run.input({ questions: [choices("q1", "t1.s1")] }));
    await run.runDue();
    await run.idle();
    expect(run.stops).toEqual([]);
  });

  test("a question with no recorded answer stops at once", () => {
    const run = answerer();
    run.instance.update(run.input({ questions: [choices("q1", "t1.s8")] }));
    expect(run.stops).toEqual(["Replay stopped: step t1.s8 (source_read) has no recorded answer."]);
    expect(run.tasks).toEqual([]);
  });
});
