import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type { QuestionChannel } from "./program-question";
import type { HelmChoicesQuestion } from "./protocol";
import {
  QuestionCard,
  QuestionResolution,
  QuestionsContext,
  type HelmQuestions,
} from "./questions";
import type { HelmToolCall } from "./state";

const meta = { title: "Helm/Question bubble" } satisfies Meta;

export default meta;

const QUESTIONS = [
  {
    question: "Which auth approach should we use?",
    why: "Sign-in for the desktop app and the web client.",
    options: [
      {
        label: "Session cookies",
        description: "Best fit for the desktop session.",
        recommended: true,
      },
      { label: "JWT bearer", description: "Useful for clients that manage their own token." },
      { label: "OAuth only", description: "Require an external identity provider." },
    ],
  },
  {
    question: "Where should local development secrets live?",
    options: [{ label: "Environment file" }, { label: "System keychain" }],
  },
  { question: "How should we release the change?" },
];

const OPEN: HelmChoicesQuestion = {
  kind: "choices",
  questionId: "q1",
  toolCallId: "ask1",
  sessionId: "s1",
  questions: QUESTIONS,
  placement: "chat",
};

const channel: QuestionChannel = {
  submit: () => new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 600)),
  cancel: async () => {},
  fail: async () => {},
  skip: () => new Promise((resolve) => setTimeout(resolve, 400)),
};

const context: HelmQuestions = {
  open: () => [OPEN],
  applicationAccess: true,
  channel,
};

// Helm stories get only the classes the UI stylesheet scanned; the frames are inline.
const frame = { width: "420px", padding: "12px" } as const;

/** An open `ask_questions` call in Helm's chat: the form in its question bubble. */
export const Open: StoryObj<typeof meta> = {
  render: () => (
    <div style={frame}>
      <QuestionsContext value={context}>
        <QuestionCard toolCallId="ask1" />
      </QuestionsContext>
    </div>
  ),
};

function answered(result: unknown): HelmToolCall {
  const content = [{ type: "text", text: JSON.stringify(result) }];
  return {
    toolCallId: "ask1",
    toolName: "ask_questions",
    status: "completed",
    args: { questions: QUESTIONS },
    argsText: "",
    result: {
      content,
      details: { mcpTool: "ask_questions", result: { content, structuredContent: result } },
    },
  } as unknown as HelmToolCall;
}

/** The call's row once answered: the summary, a skipped question marked. */
export const Answered: StoryObj<typeof meta> = {
  render: () => (
    <div style={frame}>
      <QuestionResolution
        part={answered({
          status: "answered",
          answers: [
            { question: QUESTIONS[0]!.question, selected: ["Session cookies"], custom: "" },
            { question: QUESTIONS[1]!.question, selected: ["Environment file"], custom: "" },
            { question: QUESTIONS[2]!.question, selected: [], custom: "" },
          ],
        })}
      />
    </div>
  ),
};

/** The call's row after "Use your defaults". */
export const Defaults: StoryObj<typeof meta> = {
  render: () => (
    <div style={frame}>
      <QuestionResolution part={answered({ status: "skipped" })} />
    </div>
  ),
};
