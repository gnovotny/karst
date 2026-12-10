// @vitest-environment jsdom
// Transcript text, classifier answer outcomes and trace decoding: the logic under the transcript's rendering.
import { describe, expect, test } from "vitest";
import {
  PI_EXITED_MID_MESSAGE,
  type HelmAssistantMessage,
  type HelmAssistantRetry,
  type HelmMessage,
  type HelmUserMessage,
} from "../src/state";
import { stopNotes, stopNoteText } from "../src/activity-model";
import { codedText, hostContexts, noticeText, outcomeDiagnosticText } from "../src/transcript";
import { classifierAnswerOutcome } from "../src/classifier-question-form";
import { contextEntriesOrigin } from "../src/classifier-trace";
import { augmentClassifierPrompt, classifierContextBlock } from "../src/classifier-context-block";
import { appendPageContextBlock, pageContextBlock } from "../src/page-context-block";
import { ownHelmClassifierTraceV1, type JsonValue } from "../src/protocol";

let ordinal = 0;
function reply(
  stopReason: HelmAssistantMessage["stopReason"],
  errorMessage?: string,
  retry?: HelmAssistantRetry,
): HelmAssistantMessage {
  ordinal += 1;
  return {
    role: "assistant",
    key: `m${String(ordinal)}`,
    timestamp: ordinal,
    parts: [],
    provider: "openai",
    model: "gpt",
    stopReason,
    ...(errorMessage === undefined ? {} : { errorMessage }),
    ...(retry === undefined ? {} : { retry }),
  };
}
const ask: HelmUserMessage = { role: "user", key: "u", timestamp: 0, parts: [] };
const DROPPED = "Connection error.: EIO: i/o error (Error: Hyper: channel closed)";
const retry = (attempt: number, outcome?: "cancelled"): HelmAssistantRetry => ({
  attempt,
  maxAttempts: 3,
  delayMs: 2000,
  ...(outcome === undefined ? {} : { outcome }),
});

const ask2: HelmUserMessage = { role: "user", key: "u2", timestamp: 0, parts: [] };
const FAILED = "\u26a0\ufe0e";
const RETRY = "\u21bb";

/** Each assistant message's line, `-` where it shows none, read with OpenAI's label. */
function lines(messages: readonly HelmMessage[], live = false): string[] {
  const notes = stopNotes(messages, live);
  return messages.flatMap((message) => {
    if (message.role !== "assistant") return [];
    const note = notes.get(message.key);
    if (note === undefined) return ["-"];
    const { mark, text } = stopNoteText(note, "OpenAI");
    return [mark === null ? text : `${mark} ${text}`];
  });
}

describe("stop notes", () => {
  test("a Stop reads as stopped, and Pi's exit or a cut-off keeps its reason", () => {
    expect(lines([ask, reply("aborted", "stream ended early")])).toEqual(["Stopped"]);
    expect(lines([ask, reply("aborted", PI_EXITED_MID_MESSAGE)])).toEqual([
      `stopped: aborted — ${PI_EXITED_MID_MESSAGE}`,
    ]);
    expect(lines([ask, reply("length")])).toEqual(["stopped: length"]);
    expect(lines([ask, reply("toolUse"), reply("stop")])).toEqual(["-", "-"]);
  });

  test("an error with no retry reads as its sentence, its raw text kept as the detail", () => {
    const failed = [ask, reply("error", DROPPED)];
    expect(lines(failed)).toEqual([`${FAILED} Connection to OpenAI dropped.`]);
    expect([...stopNotes(failed, false).values()]).toEqual([
      { kind: "failed", error: "connection", provider: "openai", detail: DROPPED, attempts: 1 },
    ]);
    expect(lines([ask, reply("error")])).toEqual([`${FAILED} OpenAI returned an error.`]);
  });

  test("a scheduled retry is neutral while the turn runs, and stays while its attempt streams", () => {
    const line = `${RETRY} Connection to OpenAI dropped. Retrying in 2 s (attempt 1 of 3)…`;
    expect(lines([ask, reply("error", DROPPED, retry(1))], true)).toEqual([line]);
    expect(lines([ask, reply("error", DROPPED, retry(1)), reply("pending")], true)).toEqual([
      line,
      "-",
    ]);
  });

  test("a failure Pi said it will retry is neutral before the retry is scheduled", () => {
    const willRetry = { ...reply("error", DROPPED), willRetry: true as const };
    expect(lines([ask, willRetry], true)).toEqual([
      `${RETRY} Connection to OpenAI dropped. Retrying…`,
    ]);
    // The turn ended without the retry: a failure.
    expect(lines([ask, willRetry], false)).toEqual([`${FAILED} Connection to OpenAI dropped.`]);
    // A Stop before Pi scheduled it.
    const cancelled = { ...willRetry, willRetry: "cancelled" as const };
    expect(lines([ask, cancelled], false)).toEqual(["Stopped"]);
    expect(lines([ask, cancelled], true)).toEqual(["Stopped"]);
  });

  test("a retry that worked folds the errors before it into one muted line", () => {
    expect(
      lines([ask, reply("error", DROPPED, retry(1)), reply("toolUse"), reply("stop")]),
    ).toEqual([`${RETRY} Connection to OpenAI dropped. Retried, attempt 1 of 3 worked.`, "-", "-"]);
    expect(
      lines([
        ask,
        reply("error", DROPPED, retry(1)),
        reply("error", "529 overloaded", retry(2)),
        reply("stop"),
      ]),
    ).toEqual(["-", `${RETRY} OpenAI is overloaded. Retried, attempt 2 of 3 worked.`, "-"]);
  });

  test("retries that ran out read as one failure that gave up after every attempt", () => {
    expect(
      lines([
        ask,
        reply("error", DROPPED, retry(1)),
        reply("error", DROPPED, retry(2)),
        reply("error", DROPPED, retry(3)),
        reply("error", DROPPED),
      ]),
    ).toEqual(["-", "-", "-", `${FAILED} Connection to OpenAI dropped. Gave up after 4 attempts.`]);
    expect(
      lines([ask, reply("error", "401 expired", retry(1)), reply("error", "401 expired")]),
    ).toEqual([
      "-",
      `${FAILED} OpenAI refused the login. Gave up after 2 attempts. Sign in again in Settings.`,
    ]);
  });

  test("a retry the turn ended before reads as a failure, not as still retrying", () => {
    expect(lines([ask, reply("error", DROPPED, retry(1))], false)).toEqual([
      `${FAILED} Connection to OpenAI dropped.`,
    ]);
  });

  test("a chain whose last attempt stopped or was cut off reads as that attempt", () => {
    expect(lines([ask, reply("error", DROPPED, retry(1, "cancelled"))])).toEqual(["Stopped"]);
    expect(lines([ask, reply("error", DROPPED, retry(1)), reply("aborted")])).toEqual([
      "-",
      "Stopped",
    ]);
    expect(lines([ask, reply("error", DROPPED, retry(1)), reply("length")])).toEqual([
      "-",
      "stopped: length",
    ]);
  });

  test("a retry never reaches into the next turn", () => {
    // A Stop during the wait, then the next turn fails on its own: its first attempt.
    expect(
      lines([ask, reply("error", DROPPED, retry(1, "cancelled")), ask2, reply("error", "400 bad")]),
    ).toEqual(["Stopped", `${FAILED} OpenAI returned an error.`]);
    // A retry that produced no attempt is not recovered by the next turn's answer.
    expect(lines([ask, reply("error", DROPPED, retry(1)), ask2, reply("stop")])).toEqual([
      `${FAILED} Connection to OpenAI dropped.`,
      "-",
    ]);
    // Only the last turn runs.
    expect(lines([ask, reply("error", DROPPED, retry(1)), ask2, reply("pending")], true)).toEqual([
      `${FAILED} Connection to OpenAI dropped.`,
      "-",
    ]);
  });

  test("a cancelled retry never extends the chain", () => {
    expect(
      lines([ask, reply("error", DROPPED, retry(1, "cancelled")), reply("error", "400 bad")]),
    ).toEqual(["Stopped", `${FAILED} OpenAI returned an error.`]);
  });

  test("without a provider label it names the model provider", () => {
    const [note] = stopNotes([ask, reply("error", "429 Too Many Requests")], false).values();
    expect(stopNoteText(note!, null)).toEqual({
      mark: FAILED,
      text: "The model provider is rate limiting requests.",
    });
  });
});

describe("transcript text", () => {
  test("prints a diagnostic code once", () => {
    expect(
      codedText({
        code: "KST_AGENT_ATTACHMENT_REFUSED",
        message: "KST_AGENT_ATTACHMENT_REFUSED: agent attachment held",
      }),
    ).toBe("KST_AGENT_ATTACHMENT_REFUSED: agent attachment held");
    expect(codedText({ code: "KST_HELM_COMMAND_REFUSED", message: "command refused" })).toBe(
      "KST_HELM_COMMAND_REFUSED: command refused",
    );
  });

  test("a classifier outcome shows its diagnostic once", () => {
    const diagnostic = {
      code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
      message: "KST_CLASSIFIER_REQUEST_UNCOVERED: Classifier request uncovered (leftover)",
    };
    expect(
      outcomeDiagnosticText({ summary: `Refused: ${diagnostic.message}`, diagnostic }),
    ).toBeNull();
    expect(outcomeDiagnosticText({ summary: "Refused.", diagnostic })).toBe(
      "KST_CLASSIFIER_REQUEST_UNCOVERED: Classifier request uncovered (leftover)",
    );
    expect(outcomeDiagnosticText({ summary: "Done." })).toBeNull();
  });

  test("a context block's heading is Attached context, or Selected nodes when the person's nodes are all it holds", () => {
    const entry = (kind: "guidance" | "application-node") => ({
      kind,
      heading: "x (y)",
      excerpt: "",
    });
    expect(contextEntriesOrigin([entry("guidance")]).title).toBe("Attached context");
    expect(contextEntriesOrigin([entry("application-node")]).title).toBe("Selected nodes");
    expect(contextEntriesOrigin([entry("guidance"), entry("application-node")]).title).toBe(
      "Attached context",
    );
  });

  test("the activity view reads each user message's attached context, and skips messages without any", () => {
    const message = (key: string, ...texts: string[]): HelmUserMessage => ({
      role: "user",
      key,
      timestamp: 0,
      parts: texts.map((text, index) => ({
        kind: "text",
        key: `${key}:${index}`,
        text,
        final: true,
      })),
    });
    const guidance = classifierContextBlock([
      {
        kind: "guidance",
        title: "forms / validation",
        location: "forms",
        excerpt: "Use a schema.",
      },
    ]);
    const both = appendPageContextBlock(
      augmentClassifierPrompt("make it blue", guidance),
      pageContextBlock(["route /orders", "title Orders"]),
    );
    expect(
      hostContexts([
        message("m1", both),
        message("m2", "no blocks here"),
        message("m3", appendPageContextBlock("and wider", pageContextBlock(["route /"]))),
      ]),
    ).toEqual([
      {
        key: "m1:0",
        entries: [
          { kind: "guidance", heading: "forms / validation (forms)", excerpt: "Use a schema." },
        ],
      },
    ]);
  });

  test("attributes a browser failure to its client and candidate", () => {
    expect(
      noticeText({
        kind: "browser-client-state",
        browserClientId: "tab-a",
        projectId: "p",
        candidateVersionId: "candidate-2",
        cursor: { epoch: "e", seq: 12 },
        outcome: "held",
        runningVersionId: "candidate-1",
      }),
    ).toContain("held candidate candidate-2 at e:12; running candidate-1");
    expect(
      noticeText({
        kind: "browser-diagnostic",
        browserClientId: "tab-a",
        projectId: "p",
        versionId: "candidate-2",
        publicationRef: "publication-2",
        params: {},
        diagnostic: {
          code: "KST_ACTIVATION_TRANSACTION_FAILED",
          message: "KST_ACTIVATION_TRANSACTION_FAILED: installation failed",
          repair: { id: "inspect-source", params: { path: "src/App.tsx" } },
        },
      }),
    ).toContain(
      "Browser tab-a failed version candidate-2 (publication-2): KST_ACTIVATION_TRANSACTION_FAILED: installation failed Repair inspect-source",
    );
  });

  test("names a browser failure's page, component and cause, each quoted", () => {
    const params = {
      slot: "src/app.tsx#App",
      causeCode: "KST_INTERPRETED_FORM_UNSUPPORTED",
      causeMessage: 'String.replace is not "available"',
    };
    expect(
      noticeText({
        kind: "browser-diagnostic",
        browserClientId: "tab-a",
        projectId: "p",
        versionId: "candidate-2",
        publicationRef: "publication-2",
        page: "/stories",
        params,
        diagnostic: {
          code: "KST_AUTHORED_CODE_FAILED",
          message: "KST_AUTHORED_CODE_FAILED: authored component or node failed",
          repair: { id: "fix-node-body", params },
        },
      }),
    ).toContain(
      'Browser tab-a failed version candidate-2 (publication-2) on page "/stories": KST_AUTHORED_CODE_FAILED: authored component or node failed Component "src/app.tsx#App". Cause KST_INTERPRETED_FORM_UNSUPPORTED "String.replace is not \\"available\\"". Repair fix-node-body',
    );
  });
});

describe("Classifier turns", () => {
  test("a classifier_answer reply's data: none is accepted, issues return, a malformed ok reply is a refusal", () => {
    const ok = (data?: JsonValue) => ({
      ok: true as const,
      response: {
        id: "r1",
        ok: true as const,
        command: "classifier_answer" as const,
        ...(data === undefined ? {} : { data }),
      },
    });
    const text = () => "refused";
    expect(classifierAnswerOutcome(ok(), text)).toEqual({ kind: "accepted" });
    expect(
      classifierAnswerOutcome(
        ok({ accepted: false, issues: [{ path: ["name"], expected: "a name" }] }),
        text,
      ),
    ).toEqual({ kind: "issues", issues: [{ path: ["name"], expected: "a name" }] });
    expect(classifierAnswerOutcome(ok({ accepted: true }), text)).toMatchObject({
      kind: "refused",
      message: expect.stringContaining("malformed"),
    });
    expect(
      classifierAnswerOutcome(
        {
          ok: false,
          failure: {
            kind: "transport",
            requestId: null,
            command: "classifier_answer",
            message: "down",
          },
        } as never,
        text,
      ),
    ).toEqual({ kind: "refused", message: "refused" });
  });

  /** A controller trace: a spell fix and a tie, used, ignored and unasked questions, a slot tie and a save. */
  const TRACE = {
    format: 1,
    spelling: {
      enabled: true,
      changes: [{ word: "archve", replacement: "archive", reason: "only close match" }],
      asked: 1,
      failed: false,
      ties: ["tabel"],
    },
    spans: { count: 12, omitted: 0, numbers: 0, dates: 0 },
    constructions: [
      { id: "c0", label: "RecordList of projects" },
      { id: "c1", label: "RecordList of tasks" },
    ],
    requests: [
      {
        purpose: "classifier-spelling",
        questions: 1,
        estimatedTokens: 120,
        usage: { inputTokens: 100, outputTokens: 2 },
      },
      { purpose: "classifier-round-1", questions: 5, estimatedTokens: 2400, usage: null },
    ],
    questions: [
      {
        id: "q1",
        group: "kind",
        label: "request kind",
        type: "choice",
        used: true,
        answer: {
          options: 2,
          top: [
            { key: "new", label: "new", probability: 0.97 },
            { key: "unsupported", label: "unsupported", probability: 0.03 },
          ],
        },
      },
      {
        id: "q2",
        group: "answer",
        label: "pending answer",
        type: "choice",
        used: true,
        answer: { options: 2, top: [{ key: "o0", label: "Archived", probability: 0.9 }] },
      },
      {
        id: "q3",
        group: "member",
        label: "RecordList of projects",
        type: "noul",
        answer: { yes: 0.95 },
        used: true,
      },
      {
        id: "q5",
        group: "c0",
        label: "filter",
        type: "choice",
        used: true,
        answer: {
          options: 4,
          top: [
            { key: "o1", label: 'status is "archived"', probability: 0.82 },
            { key: "o0", label: "none", probability: 0.1 },
          ],
        },
      },
      {
        id: "q9",
        group: "c1",
        label: "title",
        type: "choice",
        used: false,
        answer: { options: 3, top: [{ key: "o0", label: "the field label", probability: 0.6 }] },
      },
      { id: "q10", group: "c1", label: "detail", type: "choice", used: false },
    ],
    questionCount: 12,
    selected: ["c0"],
    interpretations: ["RecordList of projects", '  filter: status is "archived"'],
    problems: [
      {
        kind: "tie",
        question: "q7",
        label: "rowAction/value",
        required: true,
        options: [
          { key: "o0", label: "archived" },
          { key: "o1", label: "active" },
        ],
      },
    ],
    reviews: [
      {
        round: 1,
        verdict: "done",
        questions: [
          {
            id: "r1",
            group: "review",
            label: "leftover after build",
            type: "choice",
            used: true,
            answer: { options: 3, top: [{ key: "nothing", label: "nothing", probability: 0.9 }] },
          },
        ],
      },
    ],
    placement: { kind: "component", path: "karst-programs/demo/Main.tsx", name: "Main" },
    result: {
      status: "saved",
      templates: [{ name: "RecordList_k0123456789", covered: true }],
      diagnostics: [],
      draft: { generation: 2, dirty: false, invalidated: false },
    },
    outcome: "done",
  };
  /** Anything that names a credential: the key itself or a field or header that would carry it. */
  const KEY_LIKE = /sk-classifier-secret|api[-_]?key|authorization|bearer/iu;

  test("no key in any trace: the decoder admits no extra field", () => {
    expect(() => ownHelmClassifierTraceV1({ ...TRACE, apiKey: "sk-classifier-secret" })).toThrow(
      /apiKey is an extra key/u,
    );
    expect(() =>
      ownHelmClassifierTraceV1({
        ...TRACE,
        requests: [
          { ...TRACE.requests[0], headers: { authorization: "Bearer sk-classifier-secret" } },
        ],
      }),
    ).toThrow(/headers is an extra key/u);
    expect(JSON.stringify(ownHelmClassifierTraceV1(TRACE))).not.toMatch(KEY_LIKE);
  });

  const skippedBase = () => ({
    asked: false,
    skipped: "helm-picks",
    nodes: 0,
    questions: 0,
    yes: [],
    yesCount: 0,
  });
  test("a trace's scope decodes exactly: why it was skipped or fell back, and yes nodes bounded by 32 and by their count", () => {
    const scope = {
      asked: true,
      nodes: 8,
      questions: 8,
      yes: ["collection:tasks", "route:/tasks"],
      yesCount: 2,
      closure: 8,
      widened: { reason: "dynamic-component", node: "decl:panel#PanelPage" },
    };
    expect(ownHelmClassifierTraceV1({ ...TRACE, scope }).scope).toEqual(scope);
    const fallback = {
      asked: false,
      fallback: { reason: "refused", code: "KST_WORKING_DRAFT_PENDING" },
      nodes: 0,
      questions: 0,
      yes: [],
      yesCount: 0,
    };
    expect(ownHelmClassifierTraceV1({ ...TRACE, scope: fallback }).scope).toEqual(fallback);
    const replay = { ...fallback, fallback: { reason: "replay" } };
    expect(ownHelmClassifierTraceV1({ ...TRACE, scope: replay }).scope).toEqual(replay);
    const page = {
      ...skippedBase(),
      page: { via: "graph", widened: { reason: "dynamic-component", node: "decl:panel#Panel" } },
    };
    expect(ownHelmClassifierTraceV1({ ...TRACE, scope: page }).scope).toEqual(page);
    expect(() =>
      ownHelmClassifierTraceV1({ ...TRACE, scope: { ...page, page: { via: "guess" } } }),
    ).toThrow(/page\.via/u);
    const skipped = {
      asked: false,
      skipped: "over-cap",
      nodes: 40,
      questions: 0,
      yes: [],
      yesCount: 0,
    };
    expect(ownHelmClassifierTraceV1({ ...TRACE, scope: skipped }).scope).toEqual(skipped);
    const decode = (value: Record<string, unknown>) => () =>
      ownHelmClassifierTraceV1({ ...TRACE, scope: value });
    expect(
      decode({
        ...scope,
        yes: Array.from({ length: 33 }, (_, index) => `collection:c${index}`),
        yesCount: 40,
      }),
    ).toThrow(/holds at most 32 nodes/u);
    expect(decode({ ...scope, yesCount: 1 })).toThrow(/holds at most yesCount nodes/u);
    expect(decode({ ...skipped, skipped: "tired" })).toThrow(/skipped/u);
    expect(
      decode({
        ...fallback,
        fallback: { reason: "refused", code: "KST_WORKING_DRAFT_PENDING", detail: "x" },
      }),
    ).toThrow(/detail is an extra key/u);
    expect(decode({ ...scope, nodeIds: [] })).toThrow(/nodeIds is an extra key/u);
  });
});
