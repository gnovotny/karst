import { withOpenQuestions } from "./helpers/open-questions";
import { describe, expect, it, vi } from "vitest";
import { resolveResultType } from "@karst/nf-transform";
import { decodeOperationResult, encodeOperationResult } from "@karst/server-operation";
import {
  conversationQuestionAsk,
  createProgramQuestions,
  ProgramQuestionError,
  type ProgramQuestionResult,
  type QuestionConversationV1,
  type TemplateFormCreatedV1,
  type TemplateFormRequestV1,
} from "../src/program-questions";
import { createProgramLifetimes } from "../src/program-lifetimes";
import { programTargetAdmission, projectChatTargetScope } from "../src/agent-composition";
import type { ToolInvocationContextV1 } from "@karst/authoring-surface/tool-invocation-context-v1";
import type { HelmProgramQuestion } from "@karst/chat/protocol";
import { ownProgramId } from "@karst/authoring-surface/program-id";
import { resultTypeModules } from "../../nf-transform/test/support/result-type-modules";

const id = ownProgramId("refund-form");
const context = { sessionId: "conversation-a", toolCallId: "tool-a" };
const encode = (value: unknown): string => {
  const result = encodeOperationResult(value);
  if (!result.ok) throw new Error("test codec value refused");
  return result.encoded;
};
const tick = async () => {
  for (let n = 0; n < 12; n++) await Promise.resolve();
};
/** Both question tools in `conversation` (`undefined`: no live conversation holds the attachment). */
const questionTools = (
  questions: ReturnType<typeof createProgramQuestions>,
  conversation: QuestionConversationV1 | undefined,
) =>
  conversationQuestionAsk<{ readonly toolCallId?: string }>({
    questions: () => questions,
    conversation: async () => conversation,
  });
/** `creator`: the conversation recorded as having created the form. */
function fixture(
  durable = false,
  creator: string | undefined = context.sessionId,
  runChanges: string[] = [],
) {
  const lifetimes = createProgramLifetimes({ durable: { open: async () => null } });
  if (!durable) lifetimes.start(id);
  let source = "export interface Answer { amount: number; when: Date }";
  const events: string[] = [];
  /** Each `result` lowered, in order. */
  const lowered: string[] = [];
  const questions = withOpenQuestions(
    createProgramQuestions({
      programExists: async (programId) => programId === id && (durable || lifetimes.has(id)),
      ownerOf: () => null,
      lower: (result) => {
        lowered.push(result);
        return resolveResultType(result, resultTypeModules({ "src/refund.ts": source }));
      },
      endEphemeral: async (programId) => {
        if (lifetimes.has(ownProgramId(programId)))
          await lifetimes.end(ownProgramId(programId), "released");
      },
      isEphemeral: () => !durable,
      creatingConversation: async () => creator,
      // The runner's notice: the run's open count, as the runner reads it on each change.
      runQuestionsChanged: (runId) => {
        runChanges.push(`${runId}:${String(questions.runCount(runId))}`);
      },
    }),
  );
  questions.subscribe((change) => events.push(change.action.type));
  lifetimes.subscribe((change) => questions.programEnded(change.programId));
  return {
    questions,
    lifetimes,
    events,
    lowered,
    edit: (text: string) => {
      source = text;
    },
  };
}

describe("conversation question registry and await_program", () => {
  it.each([
    [{ programId: id }, "KST_QUESTION_REQUEST_INVALID"],
    [{ programId: "unknown", result: "number" }, "KST_PROGRAM_HEAD_CONFLICT"],
    [{ programId: id, result: "Unknown" }, "KST_RESULT_TYPE_UNSUPPORTED"],
    [{ programId: id, result: "number", extra: true }, "KST_QUESTION_REQUEST_INVALID"],
    [{ programId: id, result: "number", props: { submit: 1 } }, "KST_QUESTION_REQUEST_INVALID"],
    [{ programId: id, result: "number", props: { cancel: null } }, "KST_QUESTION_REQUEST_INVALID"],
    [{ programId: id, result: "number", props: { callback() {} } }, "KST_QUESTION_REQUEST_INVALID"],
    [{ programId: id, result: "number", props: null }, "KST_QUESTION_REQUEST_INVALID"],
    [
      { programId: id, result: "number", props: new Date("2026-10-08T14:30:00Z") },
      "KST_QUESTION_REQUEST_INVALID",
    ],
    [{ programId: id, result: "number", placement: null }, "KST_QUESTION_REQUEST_INVALID"],
    [{ programId: id, result: "number", props: [] }, "KST_QUESTION_REQUEST_INVALID"],
    [{ programId: id, result: "number", placement: { name: "" } }, "KST_QUESTION_REQUEST_INVALID"],
    [
      { programId: id, result: "number", placement: { name: "é".repeat(65) } },
      "KST_QUESTION_REQUEST_INVALID",
    ],
  ])("refuses invalid request %# before opening a question", async (args, code) => {
    const { questions } = fixture();
    await expect(questions.ask(args, context)).rejects.toMatchObject({ code });
    expect(questions.open(context.sessionId)).toEqual([]);
  });

  it("keeps a rejected answer open and returns exact paths, then transports a Date answer", async () => {
    const { questions, lifetimes, events } = fixture();
    const when = new Date("2026-10-08T14:30:00Z");
    const held = questions.ask(
      { programId: id, result: "{ amount: number; when: Date }", props: { when } },
      context,
    );
    await tick();
    const question = questions.open(context.sessionId)[0] as HelmProgramQuestion;
    expect(decodeOperationResult(question.propsEncoded)).toMatchObject({
      ok: true,
      value: { when },
    });
    expect(questions.submit(question.questionId, encode({ amount: "40", when }))).toEqual({
      ok: false,
      issues: [{ path: ["amount"], expected: "number" }],
    });
    expect(questions.count(id)).toBe(1);
    expect(questions.submit(question.questionId, encode({ amount: 40, when }))).toEqual({
      ok: true,
    });
    const answered = await held;
    expect(answered).toEqual({ status: "answered", value: { amount: 40, when } });
    if (answered.status === "answered")
      expect((answered.value as { when: Date }).when).toBeInstanceOf(Date);
    await tick();
    expect(lifetimes.has(id)).toBe(false);
    expect(events).toEqual(["question-opened", "question-resolved"]);
    expect(questions.submit(question.questionId, encode({ amount: 50, when }))).toMatchObject({
      ok: false,
      closed: true,
      diagnostic: { code: "KST_QUESTION_CLOSED" },
    });
  });

  it("freezes an imported contract at registration despite later project edits", async () => {
    const { questions, edit } = fixture(true);
    const held = questions.ask({ programId: id, result: 'import("src/refund").Answer' }, context);
    await tick();
    const question = questions.open(context.sessionId)[0]!;
    edit("export type Answer = { amount: string; when: Date }");
    const when = new Date("2026-10-08T14:30:00Z");
    expect(questions.submit(question.questionId, encode({ amount: "40", when }))).toMatchObject({
      ok: false,
      issues: [{ path: ["amount"], expected: "number" }],
    });
    expect(questions.submit(question.questionId, encode({ amount: 40, when }))).toEqual({
      ok: true,
    });
    expect(await held).toEqual({ status: "answered", value: { amount: 40, when } });
  });

  it("holds past 300 seconds with no timer and resolves parallel questions independently", async () => {
    vi.useFakeTimers();
    try {
      const { questions, lifetimes } = fixture();
      const a = questions.ask({ programId: id, result: "number" }, context);
      // One chat question per conversation: the second waits in a dialog.
      const b = questions.ask(
        { programId: id, result: "string", placement: "dialog" },
        { ...context, toolCallId: "tool-b" },
      );
      await tick();
      await vi.advanceTimersByTimeAsync(301_000);
      const [qa, qb] = questions.open(context.sessionId);
      expect(questions.count(id)).toBe(2);
      questions.submit(qa!.questionId, encode(40));
      expect(await a).toEqual({ status: "answered", value: 40 });
      await tick();
      expect(lifetimes.has(id)).toBe(true);
      questions.cancel(qb!.questionId);
      expect(await b).toEqual({ status: "cancelled", reason: "user" });
      await tick();
      expect(lifetimes.has(id)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["abort-first", "submit-first", "discard-first", "submit-before-discard"])(
    "settles once under %s",
    async (race) => {
      const { questions, lifetimes, events } = fixture();
      const controller = new AbortController();
      const held = questions.ask({ programId: id, result: "number" }, context, controller.signal);
      await tick();
      const question = questions.open(context.sessionId)[0]!;
      if (race === "abort-first") {
        controller.abort();
        questions.submit(question.questionId, encode(40));
      }
      if (race === "submit-first") {
        questions.submit(question.questionId, encode(40));
        controller.abort();
      }
      if (race === "discard-first") {
        await lifetimes.end(id, "discarded");
        questions.submit(question.questionId, encode(40));
      }
      if (race === "submit-before-discard") {
        questions.submit(question.questionId, encode(40));
        await lifetimes.end(id, "discarded");
      }
      expect(await held).toEqual(
        race.startsWith("submit")
          ? { status: "answered", value: 40 }
          : { status: "cancelled", reason: race === "abort-first" ? "aborted" : "program-ended" },
      );
      expect(events.filter((event) => event === "question-resolved")).toHaveLength(1);
    },
  );

  it("the first tab's valid submission or cancellation wins", async () => {
    const { questions } = fixture(true);
    const held = questions.ask({ programId: id, result: "number" }, context);
    await tick();
    const question = questions.open(context.sessionId)[0]!;
    expect(questions.submit(question.questionId, encode(1))).toEqual({ ok: true });
    expect(questions.submit(question.questionId, encode(2))).toMatchObject({
      ok: false,
      closed: true,
    });
    expect(questions.cancel(question.questionId)).toMatchObject({ ok: false, closed: true });
    expect(await held).toEqual({ status: "answered", value: 1 });
  });

  it("reserves a named placement globally and frees it on resolution", async () => {
    const { questions } = fixture(true);
    const held = questions.ask(
      { programId: id, result: "number", placement: { name: "refund" } },
      context,
    );
    await tick();
    for (const sessionId of [context.sessionId, "conversation-b"])
      await expect(
        questions.ask(
          { programId: id, result: "number", placement: { name: "refund" } },
          { ...context, sessionId },
        ),
      ).rejects.toMatchObject({ code: "KST_QUESTION_PLACEMENT_OCCUPIED" });
    expect(questions.named(null, "refund")?.programId).toBe(id);
    questions.cancel(questions.named(null, "refund")!.questionId);
    await held;
    expect(questions.named(null, "refund")).toBeUndefined();
  });

  it("keys a named placement on the question's owner: one owner's busy name leaves another's free", async () => {
    const owners = new Map([
      ["form-ada", "user-ada"],
      ["form-ada-2", "user-ada"],
      ["form-bob", "user-bob"],
    ]);
    const questions = withOpenQuestions(
      createProgramQuestions({
        programExists: async () => true,
        ownerOf: (programId) => owners.get(programId) ?? null,
        lower: resolveResultType,
        endEphemeral: () => undefined,
        isEphemeral: () => false,
        creatingConversation: async () => undefined,
      }),
    );
    const changes: unknown[] = [];
    questions.subscribe((change) =>
      changes.push([
        change.action.type,
        change.question.kind === "program" ? change.question.programId : null,
        change.ownerUserId,
      ]),
    );
    const asked = (programId: string, toolCallId: string) =>
      questions.ask(
        { programId, result: "number", placement: { name: "refund" } },
        { ...context, toolCallId },
      );
    const held = [asked("form-project", "a"), asked("form-ada", "b"), asked("form-bob", "c")];
    await vi.waitFor(() => expect(changes).toHaveLength(3));
    expect(questions.named(null, "refund")?.programId).toBe("form-project");
    expect(questions.named("user-ada", "refund")?.programId).toBe("form-ada");
    expect(questions.named("user-bob", "refund")?.programId).toBe("form-bob");
    // A member with no question of their own does not see the project's.
    expect(questions.named("user-cid", "refund")).toBeUndefined();
    await expect(asked("form-ada-2", "d")).rejects.toMatchObject({
      code: "KST_QUESTION_PLACEMENT_OCCUPIED",
    });

    questions.cancel(questions.named("user-ada", "refund")!.questionId);
    await held[1];
    expect(questions.named("user-ada", "refund")).toBeUndefined();
    expect(questions.named(null, "refund")?.programId).toBe("form-project");
    expect(changes).toEqual([
      ["question-opened", "form-project", null],
      ["question-opened", "form-ada", "user-ada"],
      ["question-opened", "form-bob", "user-bob"],
      ["question-resolved", "form-ada", "user-ada"],
    ]);
    questions.close();
    await Promise.allSettled(held);
  });

  it("mount stop and authoring with no settled revision report form-failed once", async () => {
    const { questions } = fixture(true);
    const held = questions.ask({ programId: id, result: "number" }, context);
    await tick();
    const question = questions.open(context.sessionId)[0]!;
    const diagnostic = {
      code: "KST_QUESTION_FORM_FAILED",
      fault: "user" as const,
      message: "Mount stopped",
      repair: { id: "repair-question-form", params: { reason: "mount-stopped" } },
    };
    expect(questions.fail(question.questionId, diagnostic)).toEqual({ ok: true });
    expect(questions.fail(question.questionId, diagnostic)).toMatchObject({
      ok: false,
      closed: true,
    });
    expect(await held).toEqual({ status: "cancelled", reason: "form-failed", diagnostic });
    const authoring = questions.ask({ programId: id, result: "number" }, context);
    await tick();
    questions.authoringFailed(id);
    expect(await authoring).toMatchObject({
      status: "cancelled",
      reason: "form-failed",
      diagnostic: { code: "KST_QUESTION_FORM_FAILED" },
    });
  });

  it("refuses admission suspended at its last existence check when the previous last question ends", async () => {
    let checks = 0;
    let resume!: (exists: boolean) => void;
    let end!: () => void;
    const questions = withOpenQuestions(
      createProgramQuestions({
        programExists: async () => {
          if (++checks === 4)
            return await new Promise<boolean>((resolve) => {
              resume = resolve;
            });
          return true;
        },
        ownerOf: () => null,
        lower: resolveResultType,
        endEphemeral: () =>
          new Promise<void>((resolve) => {
            end = resolve;
          }),
        creatingConversation: async () => context.sessionId,
      }),
    );
    const first = questions.ask({ programId: id, result: "number" }, context);
    await tick();
    const second = questions.ask(
      { programId: id, result: "number" },
      { ...context, toolCallId: "tool-b" },
    );
    await tick();
    questions.cancel(questions.open(context.sessionId)[0]!.questionId);
    await first;
    resume(true);
    await expect(second).rejects.toMatchObject({
      code: "KST_QUESTION_REQUEST_INVALID",
      repair: { params: { reason: "form-ending" } },
    });
    expect(questions.count(id)).toBe(0);
    end();
    await tick();
  });

  it("remembers an external end in the microtask gap after its final existence check", async () => {
    const lifetimes = createProgramLifetimes({ durable: { open: async () => null } });
    lifetimes.start(id);
    let checks = 0;
    const questions = withOpenQuestions(
      createProgramQuestions({
        ownerOf: () => null,
        programExists: async () => {
          const exists = lifetimes.has(id);
          if (++checks === 2)
            queueMicrotask(() => {
              lifetimes.discardUnsettled(id);
            });
          return exists;
        },
        lower: resolveResultType,
        endEphemeral: () => undefined,
        isEphemeral: () => lifetimes.has(id),
        creatingConversation: async () => context.sessionId,
      }),
    );
    lifetimes.subscribe((change) => questions.programEnded(change.programId));
    const held = questions.ask({ programId: id, result: "number" }, context).then(
      (value) => ({ value }),
      (error) => ({ error: error.code }),
    );
    try {
      await tick();
      expect(checks).toBe(2);
      expect(lifetimes.has(id)).toBe(false);
      expect(questions.count(id)).toBe(0);
      expect(questions.open(context.sessionId)).toEqual([]);
      expect(await held).toEqual({ error: "KST_PROGRAM_ENDED" });
    } finally {
      questions.close();
      await held;
    }
  });

  it("a Stop before the question registers opens and announces nothing, and ends the form its creator asked with", async () => {
    const { questions, lifetimes, events } = fixture();
    const controller = new AbortController();
    controller.abort();
    expect(
      await questions.ask({ programId: id, result: "number" }, context, controller.signal),
    ).toEqual({ status: "cancelled", reason: "aborted" });
    expect(questions.open(context.sessionId)).toEqual([]);
    expect(events).toEqual([]);
    await tick();
    expect(lifetimes.has(id)).toBe(false);
  });

  it("restart discards its registry without delivering a synthetic tool result", async () => {
    const { questions } = fixture();
    let result: ProgramQuestionResult | undefined;
    void questions.ask({ programId: id, result: "number" }, context).then(
      (value) => {
        result = value;
      },
      () => undefined,
    );
    await tick();
    expect(questions.count(id)).toBe(1);
    questions.close();
    await tick();
    expect(questions.count(id)).toBe(0);
    expect(result).toBeUndefined();
  });

  /** await_program in `conversation` (`undefined`: no live conversation holds the attachment), without a bound program. */
  const asker = (
    questions: ReturnType<typeof fixture>["questions"],
    conversation: QuestionConversationV1 | undefined,
  ) => questionTools(questions, conversation).awaitProgram;

  it.each([
    ["panel", "workspace", "workspace"],
    ["app", "dialog", "dialog"],
    ["app", { name: "refund" }, { name: "refund" }],
    ["app", undefined, "chat"],
  ] as const)(
    "a %s-origin turn asks placement %j in the conversation holding the attachment",
    async (origin, placement, expected) => {
      const { questions } = fixture(true);
      const held = asker(questions, { conversationId: "chat-a", origin, ownerUserId: null })(
        { programId: id, result: "number", ...(placement === undefined ? {} : { placement }) },
        { toolCallId: "tool-a" },
      );
      await tick();
      expect(questions.open("chat-a")).toEqual([
        expect.objectContaining({ sessionId: "chat-a", toolCallId: "tool-a", placement: expected }),
      ]);
      expect(questions.submit(questions.open("chat-a")[0]!.questionId, encode(7))).toEqual({
        ok: true,
      });
      expect(await held).toEqual({ status: "answered", value: 7 });
    },
  );

  it("refuses workspace from an app-origin turn KST_QUESTION_REQUEST_INVALID placement, and an attachment without a live conversation or tool-call identity KST_QUESTION_HOST_UNAVAILABLE conversation-scope, before registering", async () => {
    const { questions, events } = fixture(true);
    await expect(
      asker(questions, { conversationId: "chat-a", origin: "app", ownerUserId: null })(
        { programId: id, result: "number", placement: "workspace" },
        { toolCallId: "tool-a" },
      ),
    ).rejects.toMatchObject({
      code: "KST_QUESTION_REQUEST_INVALID",
      repair: { id: "fix-question-request", params: { reason: "placement" } },
    });
    await expect(
      asker(questions, undefined)({ programId: id, result: "number" }, { toolCallId: "tool-a" }),
    ).rejects.toMatchObject({
      code: "KST_QUESTION_HOST_UNAVAILABLE",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason: "conversation-scope" } },
    });
    await expect(
      asker(questions, { conversationId: "chat-a", origin: "panel", ownerUserId: null })(
        { programId: id, result: "number" },
        {},
      ),
    ).rejects.toMatchObject({
      code: "KST_QUESTION_HOST_UNAVAILABLE",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason: "conversation-scope" } },
    });
    expect(questions.open("chat-a")).toEqual([]);
    expect(events).toEqual([]);
  });

  it.each([
    ["chat-a", false],
    ["chat-b", true],
  ] as const)(
    "an answer ends an ephemeral form only when the asking conversation created it (creator %s)",
    async (creator, survives) => {
      const { questions, lifetimes } = fixture(false, creator);
      const held = asker(questions, { conversationId: "chat-a", origin: "app", ownerUserId: null })(
        { programId: id, result: "number" },
        { toolCallId: "tool-a" },
      );
      await tick();
      expect(questions.submit(questions.open("chat-a")[0]!.questionId, encode(5))).toEqual({
        ok: true,
      });
      expect(await held).toEqual({ status: "answered", value: 5 });
      await tick();
      expect(lifetimes.has(id)).toBe(survives);
    },
  );
});

describe("ask_questions: choices questions", () => {
  const DIRECTION = {
    question: "Which direction?",
    why: "It sets the palette",
    options: [
      { label: "Warm", description: "Earth tones", recommended: true },
      { label: "Editorial" },
      { label: "Minimal" },
    ],
  };
  const PAGES = {
    question: "Which pages?",
    options: [{ label: "Home" }, { label: "About" }],
    allow_multiple: true,
  };
  const NAME = { question: "What is it called?" };
  const chat = { conversationId: "chat-a", origin: "app", ownerUserId: null } as const;
  const asked = (
    questions: ReturnType<typeof fixture>["questions"],
    args: Record<string, unknown>,
    toolCallId = "tool-q",
    conversation: QuestionConversationV1 = chat,
    signal?: AbortSignal,
  ) => questionTools(questions, conversation).askQuestions(args, { toolCallId }, signal);
  const answer = (selected: readonly string[], custom = "", question = DIRECTION.question) => ({
    question,
    selected,
    custom,
  });

  it("answers with option labels and custom text, and opens one chat question with no program", async () => {
    const { questions, events } = fixture(true);
    const held = asked(questions, { questions: [DIRECTION, PAGES, NAME] });
    await tick();
    const [question] = questions.open("chat-a");
    expect(question).toEqual({
      kind: "choices",
      questionId: expect.any(String),
      toolCallId: "tool-q",
      sessionId: "chat-a",
      questions: [DIRECTION, PAGES, NAME],
      placement: "chat",
    });
    expect(
      questions.submit(
        question!.questionId,
        encode([
          answer(["Warm"]),
          answer(["Home", "About"], "", PAGES.question),
          answer([], "  Karst  ", NAME.question),
        ]),
      ),
    ).toEqual({ ok: true });
    expect(await held).toEqual({
      status: "answered",
      answers: [
        { question: DIRECTION.question, selected: ["Warm"], custom: "" },
        { question: PAGES.question, selected: ["Home", "About"], custom: "" },
        // Ruling 13: selected stays an array, empty when only custom text was given.
        { question: NAME.question, selected: [], custom: "Karst" },
      ],
    });
    expect(events).toEqual(["question-opened", "question-resolved"]);
    expect(questions.open("chat-a")).toEqual([]);
  });

  it("skips with Use your defaults; the first answer wins across tabs and later ones get KST_QUESTION_CLOSED", async () => {
    const { questions } = fixture(true);
    const held = asked(questions, { questions: [DIRECTION] });
    await tick();
    const id = questions.open("chat-a")[0]!.questionId;
    expect(questions.skip(id)).toEqual({ ok: true });
    for (const late of [questions.skip(id), questions.submit(id, encode([answer(["Warm"])]))])
      expect(late).toMatchObject({
        ok: false,
        closed: true,
        diagnostic: { code: "KST_QUESTION_CLOSED" },
      });
    expect(await held).toEqual({ status: "skipped" });

    const second = asked(questions, { questions: [DIRECTION] }, "tool-r");
    await tick();
    const next = questions.open("chat-a")[0]!.questionId;
    expect(questions.submit(next, encode([answer(["Minimal"])]))).toEqual({ ok: true });
    expect(questions.skip(next)).toMatchObject({
      closed: true,
      diagnostic: { code: "KST_QUESTION_CLOSED" },
    });
    expect(await second).toEqual({
      status: "answered",
      answers: [{ question: DIRECTION.question, selected: ["Minimal"], custom: "" }],
    });
  });

  it.each([
    ["an extra argument", { questions: [NAME], placement: "dialog" }],
    ["no questions", { questions: [] }],
    ["six questions", { questions: [1, 2, 3, 4, 5, 6].map((n) => ({ question: `Q${n}?` })) }],
    [
      "six options",
      {
        questions: [
          { question: "Q?", options: [1, 2, 3, 4, 5, 6].map((n) => ({ label: `O${n}` })) },
        ],
      },
    ],
    ["an empty option list", { questions: [{ question: "Q?", options: [] }] }],
    ["a 241-character question", { questions: [{ question: "q".repeat(241) }] }],
    [
      "a 161-character option",
      { questions: [{ question: "Q?", options: [{ label: "o".repeat(161) }] }] },
    ],
    ["a 301-character why", { questions: [{ question: "Q?", why: "w".repeat(301) }] }],
    [
      "a 301-character description",
      { questions: [{ question: "Q?", options: [{ label: "A", description: "d".repeat(301) }] }] },
    ],
    ["a blank question", { questions: [{ question: "   " }] }],
    ["a duplicate question", { questions: [{ question: "Name?" }, { question: " name? " }] }],
    [
      "a duplicate option",
      { questions: [{ question: "Q?", options: [{ label: "Warm" }, { label: "WARM" }] }] },
    ],
    [
      "a second recommended option",
      {
        questions: [
          {
            question: "Q?",
            options: [
              { label: "A", recommended: true },
              { label: "B", recommended: true },
            ],
          },
        ],
      },
    ],
    [
      "no options with allow_custom false",
      { questions: [{ question: "Q?", allow_custom: false }] },
    ],
    ["an unknown question key", { questions: [{ question: "Q?", multiple: true }] }],
    [
      "an unknown option key",
      { questions: [{ question: "Q?", options: [{ label: "A", value: 1 }] }] },
    ],
    ["a non-boolean flag", { questions: [{ question: "Q?", allow_multiple: "yes" }] }],
  ])(
    "refuses %s KST_QUESTION_REQUEST_INVALID arguments before registering",
    async (_name, args) => {
      const { questions, events } = fixture(true);
      await expect(asked(questions, args)).rejects.toMatchObject({
        name: "ProgramQuestionError",
        code: "KST_QUESTION_REQUEST_INVALID",
        repair: { id: "fix-question-request", params: { reason: "arguments" } },
      });
      expect(questions.open("chat-a")).toEqual([]);
      expect(events).toEqual([]);
    },
  );

  it.each([
    ["a selection outside the options", [answer(["Brutalist"])], [0, "selected", 0]],
    ["two selections without allow_multiple", [answer(["Warm", "Minimal"])], [0, "selected"]],
    ["a repeated selection", [answer(["Warm", "Warm"])], [0, "selected"]],
    ["custom text with a selection", [answer(["Warm"], "teal")], [0, "custom"]],
    ["1,001 characters of custom text", [answer([], "c".repeat(1001))], [0, "custom"]],
    ["another question's text", [answer(["Warm"], "", "Which colour?")], [0, "question"]],
    ["a missing answer", [], []],
    ["an answer missing custom", [{ question: DIRECTION.question, selected: ["Warm"] }], [0]],
  ])("keeps the question open on %s", async (_name, value, path) => {
    const { questions } = fixture(true);
    const held = asked(questions, { questions: [DIRECTION] });
    await tick();
    const id = questions.open("chat-a")[0]!.questionId;
    expect(questions.submit(id, encode(value))).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.objectContaining({ path })]),
    });
    expect(questions.open("chat-a")).toHaveLength(1);
    expect(questions.skip(id)).toEqual({ ok: true });
    expect(await held).toEqual({ status: "skipped" });
  });

  it("refuses custom text where the question takes none, and accepts 1,000 characters where it does", async () => {
    const { questions } = fixture(true);
    const closedQuestion = { question: "Pick one", options: [{ label: "A" }], allow_custom: false };
    const held = asked(questions, { questions: [closedQuestion, NAME] });
    await tick();
    const id = questions.open("chat-a")[0]!.questionId;
    const custom = "c".repeat(1000);
    expect(
      questions.submit(
        id,
        encode([answer([], "x", "Pick one"), answer([], custom, NAME.question)]),
      ),
    ).toMatchObject({ ok: false, issues: [{ path: [0, "custom"] }] });
    expect(
      questions.submit(
        id,
        encode([answer(["A"], "", "Pick one"), answer([], custom, NAME.question)]),
      ),
    ).toEqual({ ok: true });
    expect(await held).toMatchObject({ status: "answered", answers: [{}, { custom }] });
  });

  it("refuses a route action its kind does not take KST_QUESTION_REQUEST_INVALID action, leaving either question open", async () => {
    const { questions } = fixture(true);
    const choices = asked(questions, { questions: [NAME] });
    const form = questions.ask(
      { programId: id, result: "number", placement: "dialog" },
      { sessionId: "chat-a", toolCallId: "tool-form" },
    );
    await tick();
    const choice = questions.open("chat-a").find((row) => row.kind === "choices");
    const program = questions.open("chat-a").find((row) => row.kind === "program");
    const action = {
      ok: false,
      diagnostic: {
        code: "KST_QUESTION_REQUEST_INVALID",
        repair: { params: { reason: "action" } },
      },
    };
    expect(questions.cancel(choice!.questionId)).toMatchObject(action);
    expect(
      questions.fail(choice!.questionId, {
        code: "KST_QUESTION_FORM_FAILED",
        fault: "user",
        message: "stopped",
        repair: { id: "repair-question-form", params: {} },
      }),
    ).toMatchObject(action);
    expect(questions.skip(program!.questionId)).toMatchObject(action);
    expect(questions.open("chat-a")).toHaveLength(2);
    questions.skip(choice!.questionId);
    questions.cancel(program!.questionId);
    expect(await choices).toEqual({ status: "skipped" });
    expect(await form).toEqual({ status: "cancelled", reason: "user" });
  });

  it("holds one open chat question per conversation across both tools KST_QUESTION_REQUEST_INVALID question-open", async () => {
    const { questions } = fixture(true);
    const tools = questionTools(questions, chat);
    const open = {
      code: "KST_QUESTION_REQUEST_INVALID",
      repair: { params: { reason: "question-open" } },
    };
    const first = asked(questions, { questions: [NAME] });
    await tick();
    await expect(asked(questions, { questions: [DIRECTION] }, "tool-2")).rejects.toMatchObject(
      open,
    );
    await expect(
      tools.awaitProgram({ programId: id, result: "number" }, { toolCallId: "tool-3" }),
    ).rejects.toMatchObject(open);
    // Other placements and other conversations are not the conversation's chat question.
    const dialog = tools.awaitProgram(
      { programId: id, result: "number", placement: "dialog" },
      { toolCallId: "tool-4" },
    );
    const elsewhere = asked(questions, { questions: [NAME] }, "tool-5", {
      conversationId: "chat-b",
      origin: "panel",
      ownerUserId: null,
    });
    await tick();
    expect(questions.open("chat-a")).toHaveLength(2);
    expect(questions.open("chat-b")).toHaveLength(1);
    questions.skip(questions.open("chat-a").find((row) => row.kind === "choices")!.questionId);
    expect(await first).toEqual({ status: "skipped" });

    // An open chat-placement await_program refuses a later ask_questions the same way.
    const form = tools.awaitProgram({ programId: id, result: "number" }, { toolCallId: "tool-6" });
    await tick();
    await expect(asked(questions, { questions: [NAME] }, "tool-7")).rejects.toMatchObject(open);
    // Parallel calls of one turn: only one registers.
    const other = { conversationId: "chat-c", origin: "app", ownerUserId: null } as const;
    const parallel = [
      asked(questions, { questions: [NAME] }, "tool-8", other),
      asked(questions, { questions: [NAME] }, "tool-9", other),
    ];
    await expect(Promise.race(parallel)).rejects.toMatchObject(open);
    expect(questions.open("chat-c")).toHaveLength(1);
    questions.close();
    await Promise.allSettled([form, dialog, elsewhere, ...parallel]);
  });

  it("a typed message replies to the conversation's chat question of either kind; a dialog question keeps waiting; an ephemeral form ends", async () => {
    const { questions, events } = fixture(true);
    const tools = questionTools(questions, chat);
    const choices = asked(questions, { questions: [DIRECTION] });
    const dialog = tools.awaitProgram(
      { programId: id, result: "number", placement: "dialog" },
      { toolCallId: "tool-d" },
    );
    await tick();
    expect(await questions.reply("chat-b", "warm")).toBe(false);
    expect(await questions.reply("chat-a", "warm, please")).toBe(true);
    expect(await choices).toEqual({ status: "replied", text: "warm, please" });
    expect(events).toEqual(["question-opened", "question-opened", "question-resolved"]);
    expect(await questions.reply("chat-a", "and the dialog?")).toBe(false);
    expect(questions.open("chat-a")).toMatchObject([{ placement: "dialog" }]);
    questions.cancel(questions.open("chat-a")[0]!.questionId);
    expect(await dialog).toEqual({ status: "cancelled", reason: "user" });

    // An ephemeral form its conversation created ends after its replied question.
    const ephemeral = fixture(false, chat.conversationId);
    const form = questionTools(ephemeral.questions, chat).awaitProgram(
      { programId: id, result: "number" },
      { toolCallId: "tool-c" },
    );
    await tick();
    expect(await ephemeral.questions.reply("chat-a", "12, I think")).toBe(true);
    expect(await form).toEqual({ status: "replied", text: "12, I think" });
    await tick();
    expect(ephemeral.lifetimes.has(id)).toBe(false);
  });

  it("a reply request checks and records in one step: a Stop issued after it finds the question answered, one issued before it leaves nothing to answer", async () => {
    // Helm's reply and Stop reach authoring in the order Helm sent them; neither can land between
    // the other's check and its record, whenever Helm reads the answer.
    const { questions } = fixture(true);
    const first = asked(questions, { questions: [DIRECTION] }, "tool-r1");
    await tick();
    const reply = questions.reply("chat-a", "warm");
    questions.abortConversation("chat-a");
    expect(await reply).toBe(true);
    expect(await first).toEqual({ status: "replied", text: "warm" });

    const second = asked(questions, { questions: [DIRECTION] }, "tool-r2");
    await tick();
    questions.abortConversation("chat-a");
    const late = questions.reply("chat-a", "cold");
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    expect(await late).toBe(false);
    expect(questions.open("chat-a")).toEqual([]);
  });

  it("of two reply requests issued together the first takes the question and the second is refused", async () => {
    const { questions } = fixture(true);
    const held = asked(questions, { questions: [DIRECTION] }, "tool-r");
    await tick();
    const first = questions.reply("chat-a", "warm");
    const second = questions.reply("chat-a", "cold");
    expect([await first, await second]).toEqual([true, false]);
    expect(await held).toEqual({ status: "replied", text: "warm" });
  });

  it("a Stop removes the question and ends the call with no result", async () => {
    const { questions, events } = fixture(true);
    const controller = new AbortController();
    const held = asked(questions, { questions: [NAME] }, "tool-q", chat, controller.signal);
    await tick();
    const id = questions.open("chat-a")[0]!.questionId;
    controller.abort();
    await expect(held).rejects.toMatchObject({ name: "AbortError" });
    expect(questions.open("chat-a")).toEqual([]);
    expect(events).toEqual(["question-opened", "question-resolved"]);
    expect(questions.skip(id)).toMatchObject({ closed: true });
  });

  it("refuses an attachment without a live conversation or tool-call identity KST_QUESTION_HOST_UNAVAILABLE conversation-scope", async () => {
    const { questions } = fixture(true);
    for (const [conversation, context] of [
      [undefined, { toolCallId: "tool-q" }],
      [chat, {}],
    ] as const)
      await expect(
        questionTools(questions, conversation).askQuestions({ questions: [NAME] }, context),
      ).rejects.toMatchObject({
        code: "KST_QUESTION_HOST_UNAVAILABLE",
        fault: "system",
        repair: { id: "report-system-fault", params: { reason: "conversation-scope" } },
        message: expect.stringContaining("ask_questions"),
      });
    expect(questions.open("chat-a")).toEqual([]);
  });
});

describe("bound-program questions: runs and forms", () => {
  const invocation = (
    toolCallId: string,
  ): ToolInvocationContextV1 & { readonly toolCallId: string } => ({
    revision: 1,
    transport: "mcp",
    invocationId: `ati1_b3:${"c".repeat(32)}`,
    attachment: { revision: 1, client: "pi", key: "program-chat" },
    toolCallId,
  });
  /**
   * await_program in the program chat of `board` during `run` (null: a chat turn); `creators` records who
   * created which program, which the program target policy admits.
   */
  const asker = (
    questions: ReturnType<typeof fixture>["questions"],
    run: { readonly runId: string; readonly interactive: boolean } | null,
    origin: "app" | "panel" = "app",
    creators: Readonly<Record<string, string>> = { [id]: "program-chat" },
  ) => {
    const admit = programTargetAdmission({
      programId: "board",
      projectSource: true,
      creatingConversation: async (programId) => creators[programId],
    });
    return conversationQuestionAsk<ToolInvocationContextV1>({
      questions: () => questions,
      conversation: async () => ({ conversationId: "program-chat", origin, ownerUserId: null }),
      boundProgram: { programId: "board", run: () => run },
      admit: (programId, context) =>
        admit({ kind: "program", programId }, context, "await_program"),
    }).awaitProgram;
  };

  it("refuses a non-interactive run KST_QUESTION_REQUEST_INVALID non-interactive and workspace in any run KST_QUESTION_REQUEST_INVALID placement, before registering", async () => {
    const { questions, events } = fixture(true);
    await expect(
      asker(
        questions,
        { runId: "run-1", interactive: false },
        "panel",
      )({ programId: id, result: "number" }, invocation("tool-run")),
    ).rejects.toMatchObject({
      code: "KST_QUESTION_REQUEST_INVALID",
      repair: { id: "fix-question-request", params: { reason: "non-interactive" } },
      message: expect.stringContaining(
        "repair and retry runs never ask, and a generate run asks only when started with onAsk or interactive",
      ),
    });
    // A run has no turn origin: workspace refuses even when the panel started the latest turn.
    await expect(
      asker(
        questions,
        { runId: "run-1", interactive: true },
        "panel",
      )({ programId: id, result: "number", placement: "workspace" }, invocation("tool-run")),
    ).rejects.toMatchObject({
      code: "KST_QUESTION_REQUEST_INVALID",
      repair: { params: { reason: "placement" } },
    });
    expect(questions.open("program-chat")).toEqual([]);
    expect(events).toEqual([]);
  });

  it("refuses ask_questions in a non-interactive run KST_QUESTION_REQUEST_INVALID non-interactive; an interactive run's carries its run id", async () => {
    const runChanges: string[] = [];
    const { questions, events } = fixture(true, context.sessionId, runChanges);
    const tools = (run: { readonly runId: string; readonly interactive: boolean }) =>
      conversationQuestionAsk<ToolInvocationContextV1>({
        questions: () => questions,
        conversation: async () => ({
          conversationId: "program-chat",
          origin: "app",
          ownerUserId: null,
        }),
        boundProgram: { programId: "board", run: () => run },
      }).askQuestions;
    const args = { questions: [{ question: "Which layout?", options: [{ label: "Grid" }] }] };
    await expect(
      tools({ runId: "run-1", interactive: false })(args, invocation("tool-run")),
    ).rejects.toMatchObject({
      code: "KST_QUESTION_REQUEST_INVALID",
      repair: { params: { reason: "non-interactive" } },
    });
    expect(events).toEqual([]);
    const held = tools({ runId: "run-2", interactive: true })(args, invocation("tool-run"));
    await tick();
    const [question] = questions.open("program-chat");
    expect(question).toMatchObject({ kind: "choices", placement: "chat", runId: "run-2" });
    expect(questions.runCount("run-2")).toBe(1);
    expect(questions.skip(question!.questionId)).toEqual({ ok: true });
    expect(await held).toEqual({ status: "skipped" });
    expect(runChanges).toEqual(["run-2:1", "run-2:0"]);
  });

  it("answers a form on a program the chat cannot reach as the scope's refusal, registering nothing", async () => {
    const { questions, events } = fixture(true);
    const scope = projectChatTargetScope(() => "user-ada");
    const ask = conversationQuestionAsk<ToolInvocationContextV1>({
      questions: () => questions,
      conversation: async () => ({
        conversationId: "dev-chat",
        origin: "panel",
        ownerUserId: null,
      }),
      admit: (programId, context) =>
        scope.admit({ kind: "program", programId }, context, "await_program"),
    }).awaitProgram;
    const refused = await ask({ programId: id, result: "number" }, invocation("tool-author")).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ProgramQuestionError);
    expect(refused).toMatchObject({
      code: "KST_PROGRAM_HEAD_CONFLICT",
      repair: { id: "refresh-program-head", params: { programId: id } },
    });
    expect(events).toEqual([]);
  });

  it("refuses its own program and a program another conversation created as forms KST_TARGET_OUTSIDE_PROGRAM_GRANT target-not-granted", async () => {
    const { questions, events, lifetimes } = fixture(false, "app-chat");
    const ask = asker(questions, null, "app", { [id]: "app-chat" });
    for (const programId of ["board", id]) {
      await expect(
        ask({ programId, result: "number" }, invocation("tool-form")),
      ).rejects.toMatchObject({
        name: "ProgramQuestionError",
        code: "KST_TARGET_OUTSIDE_PROGRAM_GRANT",
        repair: {
          id: "use-program-conversation-tools",
          params: {
            reason: "target-not-granted",
            programId: "board",
            tool: "await_program",
            target: { kind: "program", programId },
          },
        },
      });
    }
    expect(questions.open("program-chat")).toEqual([]);
    expect(events).toEqual([]);
    expect(lifetimes.has(id)).toBe(true);
  });

  it.each(["chat", "dialog", { name: "refund" }] as const)(
    "an interactive run's %j question carries its run id and notifies the runner on open and resolve",
    async (placement) => {
      const runChanges: string[] = [];
      const { questions } = fixture(true, context.sessionId, runChanges);
      const held = asker(questions, { runId: "run-1", interactive: true })(
        { programId: id, result: "number", placement },
        invocation("tool-run"),
      );
      await tick();
      const [question] = questions.open("program-chat");
      expect(question).toMatchObject({
        sessionId: "program-chat",
        toolCallId: "tool-run",
        placement,
        runId: "run-1",
      });
      expect(questions.runCount("run-1")).toBe(1);
      expect(questions.submit(question!.questionId, encode(4))).toEqual({ ok: true });
      expect(await held).toEqual({ status: "answered", value: 4 });
      expect(questions.runCount("run-1")).toBe(0);
      expect(runChanges).toEqual(["run-1:1", "run-1:0"]);
    },
  );

  it("a chat turn's question with a form it created carries no run id and notifies no runner", async () => {
    const runChanges: string[] = [];
    const { questions } = fixture(true, context.sessionId, runChanges);
    const held = asker(questions, null)(
      { programId: id, result: "number" },
      invocation("tool-chat"),
    );
    await tick();
    expect(questions.open("program-chat")[0]).not.toHaveProperty("runId");
    questions.cancel(questions.open("program-chat")[0]!.questionId);
    expect(await held).toEqual({ status: "cancelled", reason: "user" });
    expect(runChanges).toEqual([]);
  });
});

describe("await_program template forms", () => {
  const chat = { conversationId: "chat-a", origin: "app", ownerUserId: null } as const;
  const RESULT = "{ name: string }";
  const FORM = { template: "Form", result: RESULT } as const;
  /**
   * await_program in `chat` whose template forms create `created` (the fixture's form by default),
   * logging each create and discard; `during` runs inside the create.
   */
  function tools(
    questions: ReturnType<typeof fixture>["questions"],
    created: TemplateFormCreatedV1 = { status: "created", programId: id },
    during?: () => void,
    run: { readonly runId: string; readonly interactive: boolean } | null = null,
  ) {
    const log: string[] = [];
    const ask = conversationQuestionAsk<{ readonly toolCallId?: string }>({
      questions: () => questions,
      conversation: async () => chat,
      boundProgram: { programId: "board", run: () => run },
      templateForms: {
        ownerOf: () => null,
        create: async (request: TemplateFormRequestV1) => {
          log.push(`create ${request.template} ${JSON.stringify(request.fills)}`);
          during?.();
          return created;
        },
        discard: async (programId) => {
          log.push(`discard ${programId}`);
        },
      },
    }).awaitProgram;
    return { ask, log };
  }

  it("asks with the form it created, injecting nothing into fills and lowering result once", async () => {
    const { questions, lifetimes, lowered } = fixture(false, chat.conversationId);
    const { ask, log } = tools(questions);
    const held = ask(
      { ...FORM, fills: { labels: { kind: "literal", value: [] } }, placement: "dialog" },
      { toolCallId: "tool-a" },
    );
    await tick();
    const [question] = questions.open(chat.conversationId);
    expect(question).toMatchObject({ kind: "program", programId: id, placement: "dialog" });
    expect(log).toEqual([`create Form {"labels":{"kind":"literal","value":[]}}`]);
    expect(lowered).toEqual([RESULT]);
    expect(questions.submit(question!.questionId, encode({ name: "Ada" }))).toEqual({ ok: true });
    expect(await held).toEqual({ status: "answered", value: { name: "Ada" } });
    await tick();
    expect(lifetimes.has(id)).toBe(false);
  });

  it.each([
    [{ ...FORM, programId: id }, "KST_QUESTION_REQUEST_INVALID", "arguments"],
    [{ ...FORM, template: "Picker" }, "KST_QUESTION_REQUEST_INVALID", "arguments"],
    [{ ...FORM, extra: 1 }, "KST_QUESTION_REQUEST_INVALID", "arguments"],
    [{ ...FORM, result: "" }, "KST_QUESTION_REQUEST_INVALID", "arguments"],
    [{ ...FORM, props: {} }, "KST_QUESTION_REQUEST_INVALID", "props"],
    [
      { ...FORM, fills: { result: { kind: "literal", value: "number" } } },
      "KST_QUESTION_REQUEST_INVALID",
      "fills",
    ],
    [
      { ...FORM, fills: { definition: { kind: "literal", value: {} } } },
      "KST_QUESTION_REQUEST_INVALID",
      "fills",
    ],
    [{ ...FORM, fills: { labels: 1 } }, "KST_QUESTION_REQUEST_INVALID", "fills"],
    [{ ...FORM, fills: null }, "KST_QUESTION_REQUEST_INVALID", "fills"],
    [{ ...FORM, placement: { name: "" } }, "KST_QUESTION_REQUEST_INVALID", "arguments"],
    [{ ...FORM, result: "Unknown" }, "KST_RESULT_TYPE_UNSUPPORTED", "use-inline-result-type"],
  ])("refuses %j before creating a form", async (args, code, reason) => {
    const { questions, events } = fixture(true);
    const { ask, log } = tools(questions);
    const refused = await ask(args, { toolCallId: "tool-a" }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ProgramQuestionError);
    expect(refused).toMatchObject({ code });
    if (code === "KST_QUESTION_REQUEST_INVALID")
      expect(refused).toMatchObject({ repair: { params: { reason } } });
    expect(log).toEqual([]);
    expect(events).toEqual([]);
  });

  it("refuses a busy name, a second chat question and a non-interactive run before creating", async () => {
    const { questions } = fixture(true);
    const { ask, log } = tools(questions);
    const named = questions.ask(
      { programId: id, result: "number", placement: { name: "checkout" } },
      { sessionId: "chat-b", toolCallId: "tool-b" },
    );
    await tick();
    await expect(
      ask({ ...FORM, placement: { name: "checkout" } }, { toolCallId: "tool-a" }),
    ).rejects.toMatchObject({ code: "KST_QUESTION_PLACEMENT_OCCUPIED" });
    const own = questions.ask(
      { programId: id, result: "number" },
      {
        sessionId: chat.conversationId,
        toolCallId: "tool-c",
      },
    );
    await tick();
    await expect(ask(FORM, { toolCallId: "tool-a" })).rejects.toMatchObject({
      code: "KST_QUESTION_REQUEST_INVALID",
      repair: { params: { reason: "question-open" } },
    });
    await expect(
      tools(questions, undefined, undefined, { runId: "run-1", interactive: false }).ask(FORM, {
        toolCallId: "tool-a",
      }),
    ).rejects.toMatchObject({
      code: "KST_QUESTION_REQUEST_INVALID",
      repair: { params: { reason: "non-interactive" } },
    });
    expect(log).toEqual([]);
    questions.close();
    await Promise.allSettled([named, own]);
  });

  it("returns a fill or gate refusal with every diagnostic and opens nothing", async () => {
    const { questions, events } = fixture(true);
    const refused: TemplateFormCreatedV1 = {
      status: "refused",
      diagnostics: [
        { code: "KST_FORM_FIELD_PATH_INCOMPATIBLE", fault: "user", message: "no field missing" },
        { code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED", fault: "user", message: "slot" },
      ],
    };
    const { ask, log } = tools(questions, refused);
    expect(await ask(FORM, { toolCallId: "tool-a" })).toEqual(refused);
    expect(log).toHaveLength(1);
    expect(events).toEqual([]);
  });

  it("discards the form it created when the ask refuses after the create", async () => {
    const { questions, events } = fixture(true);
    const { ask, log } = tools(questions, { status: "created", programId: "gone-form" });
    await expect(ask(FORM, { toolCallId: "tool-a" })).rejects.toMatchObject({
      code: "KST_PROGRAM_HEAD_CONFLICT",
    });
    expect(log.slice(1)).toEqual(["discard gone-form"]);
    expect(events).toEqual([]);
  });

  it("a Stop during the create opens no form and ends the form it created", async () => {
    const { questions, lifetimes, events } = fixture(false, chat.conversationId);
    const controller = new AbortController();
    const { ask, log } = tools(questions, undefined, () => controller.abort());
    expect(await ask(FORM, { toolCallId: "tool-a" }, controller.signal)).toEqual({
      status: "cancelled",
      reason: "aborted",
    });
    expect(events).toEqual([]);
    expect(questions.open(chat.conversationId)).toEqual([]);
    await tick();
    expect(lifetimes.has(id)).toBe(false);
    expect(log).toHaveLength(1);
  });
});
