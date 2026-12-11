// Next-step ideas (`docs/specs/helm.md#next-step-ideas`): the turn reading over
// `turnActivity`, the context, the parse, the never-throwing call over a fake port, its log note,
// and the model table against Pi's offline catalog. No test spends a model token.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  augmentClassifierPrompt,
  classifierContextBlock,
} from "@karst/chat/classifier-context-block";
import { appendPageContextBlock, pageContextBlock } from "@karst/chat/page-context-block";
import { HELM_CLASSIFIER_CUSTOM_TYPE, type HelmQuestion } from "@karst/chat/protocol";
import type {
  HelmAssistantMessage,
  HelmMessage,
  HelmNestedToolCall,
  HelmPart,
  HelmToolPart,
  HelmUserMessage,
} from "@karst/chat/state";

import { piAgentDirectoryPaths } from "../src/classifier-stores.js";
import { helmConfigurationPaths } from "../src/helm-configuration.js";
import { createPiModelRuntime } from "../src/pi-service-operations.js";
import {
  askNextSteps,
  NEXT_STEP_MODELS,
  NEXT_STEPS_PROMPT,
  nextStepContext,
  nextStepNote,
  notAdmitted,
  parseNextSteps,
  readNextStepTurn,
  type NextStepContext,
  type NextStepOutcome,
  type NextStepReading,
  type NextStepRequest,
  type NextStepsModels,
  type NextStepTurnInput,
} from "../src/next-steps.js";

/** The cheap models the table names: the tests follow the table, not a release. */
const cheap = (provider: string): string =>
  NEXT_STEP_MODELS.find((entry) => entry.provider === provider)!.model;
const CODEX_CHEAP = cheap("openai-codex");
const OPENAI_CHEAP = cheap("openai");

// ---------------------------------------------------------------------------------------------
// Builders: the shapes of `packages/chat/test/activity-model.test.ts`
// ---------------------------------------------------------------------------------------------

let ordinal = 0;
function nextKey(): string {
  ordinal += 1;
  return `m${String(ordinal)}`;
}

type PartSpec = (messageKey: string, index: number) => HelmPart;

function text(value: string): PartSpec {
  return (key, index) => ({ kind: "text", key: `${key}:${index}`, text: value, final: true });
}

let callOrdinal = 0;
type ToolFields = Partial<Omit<HelmToolPart, "kind" | "key">>;

function callOf(toolName: string, fields: ToolFields = {}): Omit<HelmToolPart, "kind" | "key"> {
  callOrdinal += 1;
  return {
    toolCallId: `call-${String(callOrdinal)}`,
    toolName,
    status: "completed",
    argsText: fields.args === undefined ? "" : JSON.stringify(fields.args),
    ...fields,
  };
}

function tool(toolName: string, fields: ToolFields = {}): PartSpec {
  const call = callOf(toolName, fields);
  return (key, index) => ({ kind: "tool", key: `${key}:${index}`, ...call });
}

function user(value: string): HelmUserMessage {
  const key = nextKey();
  return { role: "user", key, timestamp: ordinal * 1000, parts: [text(value)(key, 0)] };
}

function assistant(
  parts: readonly PartSpec[],
  stopReason: HelmAssistantMessage["stopReason"] = "stop",
  provider = "openai-codex",
): HelmAssistantMessage {
  const key = nextKey();
  return {
    role: "assistant",
    key,
    timestamp: ordinal * 1000,
    parts: parts.map((spec, index) => spec(key, index)),
    provider,
    model: "gpt-6",
    stopReason,
  };
}

/** An MCP tool result as the Karst Pi extension hands it to Helm. */
function mcp(toolName: string, value: Record<string, unknown>): ToolFields["result"] {
  const content = [{ type: "text", text: JSON.stringify(value) }];
  return {
    content,
    details: { mcpTool: toolName, result: { content, structuredContent: value } },
  } as never;
}

const hex = "0".repeat(32);
const projectBasis = {
  kind: "project",
  snapshot: {
    revision: 3,
    accepted: { acceptedRevisionId: `apr2_b3:${hex}`, acceptedRecordId: `aprr3_b3:${hex}` },
    head: { sessionId: "session", walEpoch: "epoch", seq: 7, projectId: `npr2_b3:${hex}` },
    derivationContextId: `dc1_b3:${hex}`,
  },
};

function diagnostic(code: string) {
  return { code, fault: "user", message: `${code}: problem` };
}

/** A source-target result (`SourceTargetResultV1`) on the project. */
function targetResult(status: string, extra: Record<string, unknown> = {}) {
  return {
    revision: 1,
    target: { kind: "project" },
    basis: projectBasis,
    status,
    draft: { generation: 1, dirty: status !== "saved", invalidated: false },
    diagnostics: [],
    ...(status === "saved" ? { savedBasis: projectBasis } : {}),
    ...extra,
  };
}

function edit(toolName: string, status: string, extra: Record<string, unknown> = {}): PartSpec {
  return tool(toolName, {
    args: toolName === "apply_patch" ? { patch: "*** Begin Patch" } : {},
    result: mcp(toolName, targetResult(status, extra)),
  });
}

/** `application_write` as `applicationWriteToolResultV1` serves it: the envelope and `entries`. */
function applicationWrite(status: string): PartSpec {
  return tool("application_write", {
    args: { operations: [{ kind: "area.create", slug: "billing", name: "Billing" }] },
    result: mcp(
      "application_write",
      targetResult(status, {
        entries: [{ index: 0, outcome: "changed", created: ["area:billing"] }],
      }),
    ),
  });
}

function dryRunPatch(): PartSpec {
  return tool("apply_patch", {
    args: { patch: "", dryRun: true },
    result: mcp("apply_patch", { outcome: "previewed", changed: { updated: ["src/app.tsx"] } }),
  });
}

function bash(row: Record<string, unknown>): PartSpec {
  return tool("bash", {
    args: { script: "false" },
    result: mcp("bash", {
      revision: 1,
      target: { kind: "project" },
      basis: projectBasis,
      draftBasis: projectBasis,
      draft: { generation: 1, dirty: false, invalidated: false },
      diagnostics: { items: [], omittedCount: 0 },
      outcome: "ran",
      rows: [{ stdout: "", stderr: "", exitCode: 0, truncated: false, ...row }],
    }),
  });
}

function classifierMessage(turnId: string): HelmMessage {
  const key = nextKey();
  return {
    role: "custom",
    key,
    timestamp: ordinal * 1000,
    parts: [],
    customType: HELM_CLASSIFIER_CUSTOM_TYPE,
    display: true,
    details: {
      format: 3,
      startedAt: 0,
      turnId,
      mode: "chat",
      route: "classifier-only",
      request: "make the title red",
      outcome: { next: "done", summary: "Done." },
      trace: null,
    },
  };
}

function question(toolCallId: string): HelmQuestion {
  return {
    kind: "program",
    questionId: `q-${toolCallId}`,
    toolCallId,
    sessionId: "s",
    programId: "p",
    propsEncoded: "{}",
    placement: "chat",
  };
}

function read(
  messages: readonly HelmMessage[],
  input: Partial<NextStepTurnInput> = {},
): NextStepReading {
  return readNextStepTurn({
    messages,
    openQuestions: [],
    classifierWaiting: null,
    classifierTurn: null,
    aborted: false,
    since: 0,
    ...input,
  });
}

const reply = text("The Tasks page now has a due date.");
const eligible = { kind: "eligible", provider: "openai-codex" };

// ---------------------------------------------------------------------------------------------
// Turn reading (plan section 3)
// ---------------------------------------------------------------------------------------------

describe("turn reading", () => {
  test("a clean turn that saved is eligible, on the last assistant message's provider", () => {
    expect(read([user("add due dates"), assistant([edit("apply_patch", "saved"), reply])])).toEqual(
      eligible,
    );
    // A mid-run switch: the last message's provider pays.
    expect(
      read([
        user("add due dates"),
        assistant([edit("apply_patch", "saved")], "toolUse", "anthropic"),
        assistant([reply], "stop", "google"),
      ]),
    ).toEqual({ kind: "eligible", provider: "google" });
  });

  test("application_write with its served result shape is a save", () => {
    expect(read([user("add billing"), assistant([applicationWrite("saved"), reply])])).toEqual(
      eligible,
    );
    expect(read([user("add billing"), assistant([applicationWrite("refused"), reply])])).toEqual({
      kind: "clear",
    });
  });

  test("a nested call with no result neither holds the turn open nor counts as a save", () => {
    const child: HelmNestedToolCall = {
      ...callOf("apply_patch", { args: { patch: "*** Begin Patch" } }),
      toolCallId: "parent/1",
      parentToolCallId: "parent",
      summaryOnly: true,
    };
    const codemode = (nested: readonly HelmNestedToolCall[]) =>
      tool("codemode", {
        toolCallId: "parent",
        result: { content: [{ type: "text", text: "done" }] },
        nestedCalls: nested,
      });
    expect(read([user("go"), assistant([codemode([child]), reply])])).toEqual({ kind: "keep" });
    expect(
      read([user("go"), assistant([codemode([child]), edit("source_edit", "saved"), reply])]),
    ).toEqual(eligible);
  });

  test("an invalid app observation followed by a successful retry leaves a saved turn eligible", () => {
    const invalid = tool("app_observe", {
      args: { route: "/" },
      result: mcp("app_observe", {
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            fault: "user",
            message: "app_observe argument intent is required",
            repair: {
              id: "fix-source-request",
              params: { reason: "request-shape", field: "intent" },
            },
          },
        ],
      }),
    });
    const observed = tool("app_observe", {
      args: { route: "/", intent: "Check the home page" },
      result: mcp("app_observe", { outcome: "ok", ended: "completed", page: { route: "/" } }),
    });
    expect(
      read([
        user("Build a pond site"),
        assistant([edit("source_edit", "saved"), invalid, observed, reply]),
      ]),
    ).toEqual(eligible);
  });

  test("a refusal followed by a save of its path is eligible", () => {
    expect(
      read([
        user("go"),
        assistant([
          edit("apply_patch", "refused", {
            paths: ["src/a.tsx"],
            diagnostics: [diagnostic("KST_TEST_UNKNOWN")],
          }),
          edit("source_edit", "saved", { paths: ["src/a.tsx"] }),
          reply,
        ]),
      ]),
    ).toEqual(eligible);
  });

  test("a refusal on a.tsx followed by a save of b.tsx stays open and clears", () => {
    expect(
      read([
        user("go"),
        assistant([
          edit("apply_patch", "refused", {
            paths: ["src/a.tsx"],
            diagnostics: [diagnostic("KST_TEST_UNKNOWN")],
          }),
          edit("source_edit", "saved", { paths: ["src/b.tsx"] }),
          reply,
        ]),
      ]),
    ).toEqual({ kind: "clear" });
  });

  test("an application_write Pi's argument check refused, then saved by the corrected call, is eligible", () => {
    // Messages 67-70 of the 2026-11-20 task tracker run, trimmed: the first call names its JSX
    // parent by a `decl:` id, Pi's argument check refuses it (a tool error, the body as text,
    // empty `details`), and the corrected call with no `target` argument saves revision 8.
    const operation = (parent: string | Readonly<Record<string, string>>) => ({
      kind: "instance.create",
      template: { library: "RecordKanban" },
      fills: { collection: { kind: "literal", value: "task" } },
      placement: { kind: "jsx", parent, placement: { kind: "last" } },
    });
    const metadata = { title: "Add task kanban board" };
    const refusal = {
      revision: 1,
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          fault: "user",
          message:
            "application_write argument operations[0].placement.parent must be of type object",
          repair: {
            id: "fix-source-request",
            params: {
              component: "application_write",
              reason: "request-shape",
              field: "operations[0].placement.parent",
              expected: "object",
            },
          },
        },
      ],
    };
    const messages = [
      user("add kanban board"),
      assistant(
        [
          tool("application_write", {
            args: {
              operations: [operation("decl:routes/tasks/all/index#TaskCollectionPage")],
              metadata,
            },
            status: "error",
            result: {
              content: [{ type: "text", text: JSON.stringify(refusal) }],
              details: {},
            } as never,
          }),
        ],
        "toolUse",
      ),
      assistant(
        [
          tool("application_write", {
            args: {
              operations: [
                operation({
                  kind: "component",
                  path: "src/routes/tasks/all/index.tsx",
                  name: "TaskCollectionPage",
                }),
              ],
              metadata,
            },
            result: mcp(
              "application_write",
              targetResult("saved", {
                entries: [{ index: 0, outcome: "changed", name: "TaskRecordKanban" }],
              }),
            ),
          }),
        ],
        "toolUse",
      ),
      assistant([text("The task list now has a kanban board.")]),
    ];
    expect(read(messages)).toEqual(eligible);
  });

  describe("a save's rendered", () => {
    const rendered = (value: Record<string, unknown>) =>
      edit("source_edit", "saved", { paths: ["src/app.tsx"], rendered: value });
    const notServed = rendered({
      outcome: "not-observed",
      reason: "not-served",
      held: { code: "KST_AUTHORING_STOPPED", message: "Delivery held." },
    });
    const shown = rendered({
      outcome: "shown",
      pages: [{ route: "/", update: "in-place", shows: ["src/app.tsx"], failures: [] }],
    });

    test("a run whose last save was not served clears; a later served save makes it eligible", () => {
      expect(read([user("go"), assistant([shown, notServed, reply])])).toEqual({ kind: "clear" });
      expect(read([user("go"), assistant([notServed, shown, reply])])).toEqual(eligible);
    });

    test("a save the page failed on clears", () => {
      const failed = rendered({ outcome: "failed", serverFailures: [{ entry: "a", text: "b" }] });
      expect(read([user("go"), assistant([failed, reply])])).toEqual({ kind: "clear" });
    });

    test("a failed save followed only by a timeout save clears", () => {
      const failed = rendered({ outcome: "failed", serverFailures: [{ entry: "a", text: "b" }] });
      const timeout = rendered({ outcome: "not-observed", reason: "timeout" });
      expect(read([user("go"), assistant([failed, timeout, reply])])).toEqual({ kind: "clear" });
    });

    test.each(["no-page", "timeout", "no-component"])(
      "a not-observed %s save is eligible",
      (reason) => {
        expect(
          read([user("go"), assistant([rendered({ outcome: "not-observed", reason }), reply])]),
        ).toEqual(eligible);
      },
    );

    test("a partly-shown save is eligible", () => {
      expect(
        read([user("go"), assistant([rendered({ outcome: "partly-shown", pages: [] }), reply])]),
      ).toEqual(eligible);
    });
  });

  test("a dry run followed by a save is eligible; a dry run alone keeps old ideas", () => {
    expect(
      read([user("go"), assistant([dryRunPatch(), edit("apply_patch", "saved"), reply])]),
    ).toEqual(eligible);
    expect(read([user("go"), assistant([dryRunPatch(), reply])])).toEqual({ kind: "keep" });
  });

  test("an answer-only turn keeps old ideas", () => {
    expect(read([user("what does it do?"), assistant([text("It lists tasks.")])])).toEqual({
      kind: "keep",
    });
  });

  test("a bash that exits 1 after a save stays eligible unless it lost writes", () => {
    expect(
      read([user("go"), assistant([edit("apply_patch", "saved"), bash({ exitCode: 1 }), reply])]),
    ).toEqual(eligible);
    expect(
      read([
        user("go"),
        assistant([
          edit("apply_patch", "saved"),
          bash({ exitCode: 1, discardedPaths: ["src/app.tsx"] }),
          reply,
        ]),
      ]),
    ).toEqual({ kind: "clear" });
  });

  test("a turn whose last message stopped toolUse clears, though its icon reads done", () => {
    expect(read([user("go"), assistant([edit("apply_patch", "saved")], "toolUse")])).toEqual({
      kind: "clear",
    });
  });

  test.each([
    ["error", "provider failed"],
    ["aborted", undefined],
    ["length", undefined],
  ] as const)("a last message that stopped %s clears", (stopReason, errorMessage) => {
    const failed = { ...assistant([reply], stopReason), errorMessage };
    expect(
      read([user("go"), assistant([edit("apply_patch", "saved")], "toolUse"), failed]),
    ).toEqual({ kind: "clear" });
  });

  test("a failed attempt Pi retried does not clear a turn that then saved", () => {
    const failed = { ...assistant([], "error"), errorMessage: "provider failed" };
    expect(
      read([user("go"), failed, assistant([edit("apply_patch", "saved"), reply])]),
    ).toMatchObject({ kind: "eligible" });
  });

  test("a run that answered a follow-up after its stop reply is read as a whole", () => {
    const refused = assistant([
      edit("apply_patch", "refused", { diagnostics: [diagnostic("KST_TEST_UNKNOWN")] }),
      text("I could not finish the due date field."),
    ]);
    const savedFirst = assistant([edit("apply_patch", "saved"), reply]);
    const answer = assistant([reply]);
    const run = (first: HelmMessage) => [user("go"), first, user("and then?"), answer];
    expect(read(run(refused))).toEqual({ kind: "clear" });
    expect(read(run(savedFirst))).toMatchObject({ kind: "eligible" });
    // From the follow-up on, only the answer belongs to the run: nothing saved, nothing open.
    expect(read(run(savedFirst), { since: 2 })).toEqual({ kind: "keep" });
  });

  test("an aborted settle clears a turn that otherwise reads eligible", () => {
    expect(
      read([user("go"), assistant([edit("apply_patch", "saved"), reply])], { aborted: true }),
    ).toEqual({ kind: "clear" });
  });

  test("an open question clears", () => {
    const asked = callOf("ask_program");
    const messages = [
      user("go"),
      assistant([
        edit("apply_patch", "saved"),
        (key, index) => ({ kind: "tool", key: `${key}:${index}`, ...asked }),
        reply,
      ]),
    ];
    expect(read(messages, { openQuestions: [question(asked.toolCallId)] })).toEqual({
      kind: "clear",
    });
  });

  test("a classifier turn clears, recorded or running", () => {
    const saved = [user("go"), assistant([edit("apply_patch", "saved"), reply])];
    expect(read([...saved, classifierMessage("t1")])).toEqual({ kind: "clear" });
    expect(
      read(saved, {
        classifierTurn: { turnId: "t2", mode: "chat", stage: "running" },
      }),
    ).toEqual({ kind: "clear" });
  });

  test("no turn, or a request with no answer, clears", () => {
    expect(read([])).toEqual({ kind: "clear" });
    expect(read([user("go")])).toEqual({ kind: "clear" });
  });
});

// ---------------------------------------------------------------------------------------------
// Context and parse
// ---------------------------------------------------------------------------------------------

const TOOL_SENTINEL = "TOOL_RESULT_SENTINEL_7731";
const HOST_SENTINEL = "HOST_BLOCK_SENTINEL_4410";
const PAGE_SENTINEL = "PAGE_BLOCK_SENTINEL_9022";

/** A saved turn whose request carries both host blocks and whose tools return sentinel text. */
function sensitiveConversation(): HelmMessage[] {
  const request = appendPageContextBlock(
    augmentClassifierPrompt(
      "Add a Tasks page with due dates",
      classifierContextBlock([
        { kind: "guidance", title: "Pages", location: "pages", excerpt: HOST_SENTINEL },
      ]),
    ),
    pageContextBlock([`heading ${PAGE_SENTINEL}`]),
  );
  return [
    user(request),
    assistant(
      [
        tool("source_read", {
          args: { selections: [{ path: "src/app.tsx" }] },
          result: mcp("source_read", {
            revision: 1,
            outcome: "read",
            target: { kind: "project" },
            basis: projectBasis,
            draftBasis: projectBasis,
            draft: { generation: 1, dirty: false, invalidated: false },
            diagnostics: [],
            nextCursor: null,
            rows: [
              {
                path: "src/app.tsx",
                contentHash: "h",
                startLine: 1,
                lineCount: 1,
                totalLines: 1,
                continues: false,
                text: TOOL_SENTINEL,
              },
            ],
          }),
        }),
        edit("apply_patch", "saved", { paths: ["src/app.tsx"], note: TOOL_SENTINEL }),
      ],
      "toolUse",
    ),
    assistant([text("The Tasks page now has a due date.")]),
  ];
}

describe("context", () => {
  test("brief, recent messages before the reply, and the reply; no tool result or host block", () => {
    const context = nextStepContext(sensitiveConversation());
    expect(context.reply).toBe("The Tasks page now has a due date.");
    expect(context.text).toBe(
      [
        "Application brief: Add a Tasks page with due dates",
        "What the builder just did: The Tasks page now has a due date.",
      ].join("\n"),
    );
    for (const sentinel of [TOOL_SENTINEL, HOST_SENTINEL, PAGE_SENTINEL])
      expect(context.text).not.toContain(sentinel);
    expect(context.text).not.toContain("karst-");
  });

  test("keeps six recent messages, clips them and the reply, collapses whitespace", () => {
    const messages: HelmMessage[] = [user("the brief")];
    for (let index = 0; index < 8; index += 1)
      messages.push(user(`ask ${String(index)}`), assistant([text(`did   ${String(index)}`)]));
    messages.push(user("x".repeat(700)), assistant([text(`${"y".repeat(2_100)}\n\n`)]));
    const lines = nextStepContext(messages).text.split("\n");
    expect(lines[0]).toBe("Application brief: the brief");
    expect(lines[1]).toBe("Recent conversation:");
    expect(lines.slice(2, 8)).toEqual([
      "Builder: did 5",
      "User: ask 6",
      "Builder: did 6",
      "User: ask 7",
      "Builder: did 7",
      `User: ${"x".repeat(600)}…`,
    ]);
    expect(lines[8]).toBe(`What the builder just did: ${"y".repeat(2_000)}…`);
    expect(lines).toHaveLength(9);
  });

  test("the brief survives a conversation past the classifier's byte budget", () => {
    const messages: HelmMessage[] = [user("the brief")];
    for (let index = 0; index < 60; index += 1)
      messages.push(user("z".repeat(500)), assistant([text("w".repeat(500))]));
    expect(nextStepContext(messages).text.split("\n")[0]).toBe("Application brief: the brief");
  });
});

describe("parse", () => {
  test("one JSON object, optionally fenced", () => {
    const body = JSON.stringify({
      suggestions: [{ label: "Add task filters", prompt: "Add a filter for overdue tasks." }],
    });
    const expected = [{ label: "Add task filters", prompt: "Add a filter for overdue tasks." }];
    expect(parseNextSteps(body).ideas).toEqual(expected);
    expect(parseNextSteps(`\`\`\`json\n${body}\n\`\`\``).ideas).toEqual(expected);
    expect(parseNextSteps(`Here:\n${body}`).ideas).toEqual([]);
    expect(parseNextSteps("[]")).toEqual({ ideas: [], offered: 0 });
  });

  test("drops invalid, oversize and duplicate items, keeps the first three", () => {
    const parsed = parseNextSteps(
      JSON.stringify({
        suggestions: [
          { label: "x".repeat(33), prompt: "too long a label" },
          { label: "Prompt too long", prompt: "p".repeat(201) },
          { label: "No prompt" },
          "not an item",
          { label: "  Add   filters ", prompt: " Add a\nfilter. " },
          { label: "add filters", prompt: "A duplicate label." },
          { label: "x".repeat(32), prompt: "p".repeat(200) },
          { label: "Sort overdue first", prompt: "Sort overdue tasks first." },
          { label: "Group by due date", prompt: "Group tasks by due date." },
        ],
      }),
    );
    expect(parsed.offered).toBe(9);
    expect(parsed.ideas).toEqual([
      { label: "Add filters", prompt: "Add a filter." },
      { label: "x".repeat(32), prompt: "p".repeat(200) },
      { label: "Sort overdue first", prompt: "Sort overdue tasks first." },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// The call, over a fake port
// ---------------------------------------------------------------------------------------------

type Reply = Awaited<ReturnType<NextStepsModels["completeSimple"]>>;

function piReply(content: string, stopReason: Reply["stopReason"] = "stop"): Reply {
  return {
    role: "assistant",
    content: [{ type: "text", text: content }],
    api: "openai-codex-responses",
    provider: "openai-codex",
    model: CODEX_CHEAP,
    usage: {
      input: 1_200,
      output: 80,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 1_280,
      cost: { input: 0.00012, output: 0.00004, cacheRead: 0, cacheWrite: 0, total: 0.00016 },
    },
    stopReason,
    ...(stopReason === "stop" ? {} : { errorMessage: `PROVIDER_ERROR_SENTINEL ${TOOL_SENTINEL}` }),
    timestamp: 0,
  } as unknown as Reply;
}

const IDEAS_REPLY = JSON.stringify({
  suggestions: [
    { label: "Add task filters", prompt: "Add a filter for overdue tasks on the Tasks page." },
  ],
});

interface FakePort {
  readonly port: NextStepsModels;
  readonly calls: Parameters<NextStepsModels["completeSimple"]>[];
  created: number;
}

function fakePort(
  options: {
    readonly reply?: (signal: AbortSignal) => Promise<Reply>;
    readonly auth?: boolean;
    readonly catalog?: boolean;
  } = {},
): FakePort {
  const fake: FakePort = {
    calls: [],
    created: 0,
    port: {
      getModel: ((provider: string, id: string) =>
        options.catalog === false ? undefined : { provider, id }) as never,
      checkAuth: (async () => (options.auth === false ? undefined : { type: "oauth" })) as never,
      completeSimple: (async (...args: Parameters<NextStepsModels["completeSimple"]>) => {
        fake.calls.push(args);
        return (options.reply ?? (async () => piReply(IDEAS_REPLY)))(args[2]!.signal!);
      }) as never,
    },
  };
  return fake;
}

const cleanContext: NextStepContext = {
  text: "Application brief: tasks\nWhat the builder just did: Added due dates.",
  reply: "Added due dates.",
};

function ask(fake: FakePort, fields: Partial<NextStepRequest> = {}): Promise<NextStepOutcome> {
  return askNextSteps({
    enabled: true,
    reading: { kind: "eligible", provider: "openai-codex" },
    context: cleanContext,
    signal: new AbortController().signal,
    models: async () => {
      fake.created += 1;
      return fake.port;
    },
    ...fields,
  });
}

describe("askNextSteps", () => {
  test("a saved turn calls once with the plan's options and returns the ideas", async () => {
    const fake = fakePort();
    const outcome = await ask(fake);
    expect(outcome).toEqual({
      reason: "ideas",
      ideas: [
        { label: "Add task filters", prompt: "Add a filter for overdue tasks on the Tasks page." },
      ],
      call: {
        provider: "openai-codex",
        model: CODEX_CHEAP,
        stopReason: "stop",
        tokens: { input: 1_200, output: 80, cacheRead: 0, cacheWrite: 0 },
        costTotal: 0.00016,
        offered: 1,
      },
    });
    expect(fake.calls).toHaveLength(1);
    const [model, context, options] = fake.calls[0]!;
    expect(model).toEqual({ provider: "openai-codex", id: CODEX_CHEAP });
    expect(context.systemPrompt).toBe(NEXT_STEPS_PROMPT);
    expect(context.messages).toEqual([
      { role: "user", content: cleanContext.text, timestamp: expect.any(Number) },
    ]);
    expect(options).toMatchObject({
      maxTokens: 500,
      maxRetries: 0,
      cacheRetention: "none",
      sessionId: expect.any(String),
      signal: expect.any(AbortSignal),
    });
  });

  test.each([
    ["setting-off", { enabled: false }, {}, []],
    ["not-clean", { reading: { kind: "clear" } }, {}, []],
    ["not-saved", { reading: { kind: "keep" } }, {}, null],
    ["no-listed-model", { reading: { kind: "eligible", provider: "amazon-bedrock" } }, {}, []],
    ["no-listed-model", {}, { catalog: false }, []],
    ["question", { context: { text: "…", reply: "Which colour do you want?" } }, {}, []],
    ["missing-key", {}, { auth: false }, []],
  ] as const)("%s makes no call", async (reason, fields, port, ideas) => {
    const fake = fakePort(port);
    const outcome = await ask(fake, fields as Partial<NextStepRequest>);
    expect(outcome).toEqual({ reason, ideas });
    expect(fake.calls).toHaveLength(0);
    const note = nextStepNote(outcome);
    if (reason === "setting-off") expect(note).toBeNull();
    else
      expect(note).toEqual({
        kind: "note",
        component: "next-steps",
        level: "info",
        message: reason,
        detail: { reason, ideas: ideas === null ? null : 0 },
      });
  });

  test("a saved run that failed a service gate notes the gate and clears", () => {
    expect(notAdmitted("no-subscriber")).toEqual({
      reason: "not-admitted",
      gate: "no-subscriber",
      ideas: [],
    });
    expect(nextStepNote(notAdmitted("no-subscriber"))).toEqual({
      kind: "note",
      component: "next-steps",
      level: "info",
      message: "not-admitted",
      detail: { reason: "not-admitted", ideas: 0, gate: "no-subscriber" },
    });
  });

  test("a turn that makes no call loads no Pi", async () => {
    const fake = fakePort();
    await ask(fake, { reading: { kind: "clear" } });
    await ask(fake, { context: { text: "…", reply: "Shall I?" } });
    expect(fake.created).toBe(0);
  });

  test("a non-stop reply is a failed call with its counts and no ideas", async () => {
    const fake = fakePort({ reply: async () => piReply(IDEAS_REPLY, "error") });
    const outcome = await ask(fake);
    expect(outcome).toMatchObject({
      reason: "call-failed",
      ideas: [],
      call: { stopReason: "error", costTotal: 0.00016, offered: 0 },
    });
    expect(nextStepNote(outcome)).toMatchObject({ level: "warn", message: "call-failed" });
  });

  test("a rejection, a failing port or credential read never throws", async () => {
    const rejecting = fakePort({ reply: async () => Promise.reject(new Error(TOOL_SENTINEL)) });
    expect(await ask(rejecting)).toEqual({ reason: "call-failed", ideas: [] });
    expect(
      await ask(fakePort(), { models: async () => Promise.reject(new Error("no pi")) }),
    ).toEqual({ reason: "call-failed", ideas: [] });
    const throwingAuth = fakePort();
    (throwingAuth.port as { checkAuth: unknown }).checkAuth = async () => {
      throw new Error("unreadable auth.json");
    };
    expect(await ask(throwingAuth)).toEqual({ reason: "missing-key", ideas: [] });
  });

  test("the timeout and the caller's signal each abort the call", async () => {
    const hanging = (signal: AbortSignal) =>
      new Promise<Reply>((resolve) =>
        signal.addEventListener("abort", () => resolve(piReply("", "aborted")), { once: true }),
      );
    const timed = await ask(fakePort({ reply: hanging }), { timeoutMs: 5 });
    expect(timed).toMatchObject({ reason: "call-failed", call: { stopReason: "aborted" } });

    const controller = new AbortController();
    const pending = ask(
      fakePort({
        reply: (signal) => {
          const answer = hanging(signal);
          controller.abort();
          return answer;
        },
      }),
      { signal: controller.signal },
    );
    expect(await pending).toMatchObject({ reason: "superseded", call: { stopReason: "aborted" } });
    expect(nextStepNote(await pending)).toMatchObject({ level: "info", message: "superseded" });

    const already = fakePort();
    expect(await ask(already, { signal: AbortSignal.abort() })).toEqual({
      reason: "superseded",
      ideas: [],
    });
    expect(already.calls).toHaveLength(0);
  });

  test("a reply with no usable item is no-ideas; oversize items are dropped", async () => {
    const empty = await ask(fakePort({ reply: async () => piReply('{"suggestions":[]}') }));
    expect(empty).toMatchObject({ reason: "no-ideas", ideas: [], call: { offered: 0 } });
    const oversize = await ask(
      fakePort({
        reply: async () =>
          piReply(JSON.stringify({ suggestions: [{ label: "x".repeat(40), prompt: "p" }] })),
      }),
    );
    expect(oversize).toMatchObject({ reason: "no-ideas", ideas: [], call: { offered: 1 } });
    expect(nextStepNote(oversize)).toMatchObject({ level: "info", message: "no-ideas" });
  });

  test("no prompt or note holds a tool result, a host block, reply text or provider error", async () => {
    const messages = sensitiveConversation();
    const reading = read(messages);
    expect(reading).toEqual(eligible);
    const sent: string[] = [];
    const notes: string[] = [];
    for (const replyOf of [
      async () => piReply(IDEAS_REPLY),
      async () => piReply(IDEAS_REPLY, "error"),
    ]) {
      const fake = fakePort({ reply: replyOf });
      const outcome = await ask(fake, { reading, context: nextStepContext(messages) });
      sent.push(JSON.stringify(fake.calls));
      notes.push(JSON.stringify(nextStepNote(outcome)));
    }
    for (const sentinel of [TOOL_SENTINEL, HOST_SENTINEL, PAGE_SENTINEL]) {
      for (const body of [...sent, ...notes]) expect(body).not.toContain(sentinel);
    }
    for (const note of notes) {
      expect(note).not.toContain("PROVIDER_ERROR_SENTINEL");
      expect(note).not.toContain("Add task filters");
      expect(note).not.toContain("due date");
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The table against Pi's catalog, offline
// ---------------------------------------------------------------------------------------------

describe("model table", () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  test("every row is a chat model in Pi's catalog at the table's prices", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-next-steps-"));
    roots.push(root);
    const projectRoot = join(root, "project");
    await mkdir(projectRoot, { recursive: true });
    const runtime = await createPiModelRuntime(
      helmConfigurationPaths(projectRoot, { HOME: join(root, "home") }),
    );
    for (const entry of NEXT_STEP_MODELS) {
      const model = runtime.getModel(entry.provider, entry.model);
      expect(model, `${entry.provider}/${entry.model}`).toBeDefined();
      expect([model!.cost.input, model!.cost.output], `${entry.provider}/${entry.model}`).toEqual([
        entry.input,
        entry.output,
      ]);
    }
    // `openai` also lists a classifier entry of the same id, priced 0 for output.
    expect(runtime.getModelOfType("classifier", "openai", OPENAI_CHEAP)?.cost.output).toBe(0);
    expect(Object.isFrozen(NEXT_STEP_MODELS)).toBe(true);
    expect(NEXT_STEP_MODELS.every((entry) => Object.isFrozen(entry))).toBe(true);
  });
});

describe("a login near expiry, offline", () => {
  const roots: string[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  // Pi refreshes an OAuth token with under five minutes left through the credential store's
  // `modify`, which Karst's read-only store refuses before the refresh runs.
  test("the call fails without a request, and auth.json is unchanged", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-next-steps-oauth-"));
    roots.push(root);
    const paths = piAgentDirectoryPaths(root);
    const auth = `${JSON.stringify({
      "openai-codex": {
        type: "oauth",
        access: "access-token",
        refresh: "refresh-token",
        expires: Date.now() + 60_000,
        accountId: "account",
      },
    })}\n`;
    await writeFile(paths.authPath, auth, { mode: 0o600 });
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network"));
    const runtime = await createPiModelRuntime(paths);
    expect(await runtime.checkAuth("openai-codex")).toMatchObject({ type: "oauth" });
    const model = runtime.getModel("openai-codex", CODEX_CHEAP);
    expect(model).toBeDefined();
    const reply = await runtime.completeSimple(
      model!,
      { messages: [{ role: "user", content: "Suggest", timestamp: Date.now() }] },
      { maxTokens: 500, maxRetries: 0, cacheRetention: "none", sessionId: "offline" },
    );
    expect(reply.stopReason).toBe("error");
    expect(reply.errorMessage).toContain("Credential store modify failed for openai-codex");
    expect(fetch).not.toHaveBeenCalled();
    expect(await readFile(paths.authPath, "utf8")).toBe(auth);
  });
});
