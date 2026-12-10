/**
 * The conversation driver and a trial's state machine against a fake local server standing in for
 * the gateway's `/__karst/conversations*` routes. No model, no Pi, no browser: the audit is a
 * scripted result per round.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before, beforeEach, describe, mock } from "node:test";

import { openConversation } from "./driver.mjs";
import { createCounters } from "./helpers.mjs";
import { dispatchSchedule } from "./host.mjs";
import { runTrial } from "./trial.mjs";

const FOOTGUNS = "### solid: What changed from 1.x (the AI footgun list)";

/**
 * What the service writes as Pi attaches to the conversation: the system prompt under
 * `.karst/logs/agent-prompts/<hex>.md` and an `agent attached` line naming its set and digest.
 * A `null` prompt writes a line that names none.
 */
function attach(project, instructionSet, prompt) {
  if (prompt === null) {
    const line = { conversation: "conv-1", preset: "standard", instructionSet };
    mkdirSync(join(project, ".karst", "logs"), { recursive: true });
    appendFileSync(
      join(project, ".karst", "logs", "activity.log"),
      `2026-11-24 10:00:00 ✓ agent attached ${JSON.stringify(line)}\n`,
    );
    return undefined;
  }
  const hex = createHash("sha256").update(prompt).digest("hex");
  const logs = join(project, ".karst", "logs");
  mkdirSync(join(logs, "agent-prompts"), { recursive: true });
  writeFileSync(join(logs, "agent-prompts", `${hex}.md`), prompt);
  const detail = {
    attachment: `paa1_${hex.slice(0, 8)}`,
    conversation: "conv-1",
    preset: "standard",
    instructionSet,
    prompt: `sha256:${hex}`,
  };
  appendFileSync(
    join(logs, "activity.log"),
    `2026-11-24 10:00:00 ✓ agent attached ${JSON.stringify(detail)}\n`,
  );
  return `sha256:${hex}`;
}

const COMMIT = "c".repeat(40);
const MODEL = "anthropic/some-model";
const CLIENT = "pbc1_fake";
/** The prefix of the client ids of the pages a trial opens. */
const PAGE_CLIENT = "pbc1_page";
const event = (value) => ({ kind: "event", incarnation: "i", seq: 1, event: value });
const action = (value) => ({ kind: "action", incarnation: "i", seq: 1, action: value });
const startFrame = event({ type: "agent_start" });
const settledFrame = event({ type: "agent_settled" });
/** Helm's `continuation` action, published in each settle's handler. */
const decided = (outcome, extra = {}) => action({ type: "continuation", outcome, ...extra });
const NONE = decided("none");

/**
 * A scripted turn is `agent_start`, a list of frames, then `settled` and `after` (default: Helm's
 * `none`) unless it says `hang`. A frame may instead be a `revision` (the head moves), an `end` (the stream
 * closes) or a function, which runs (a Pi restart attaching again, say). `start` attaches Pi with
 * `attachedSet` and `prompt`; the conversation's row names `rowSet`.
 */
function createGateway() {
  const state = {
    turns: [],
    sends: [],
    senders: [],
    commands: [],
    questionCancels: [],
    questionAnswers: [],
    submitReply: null,
    confirms: [],
    confirmStatus: "saved",
    previewAnswers: [],
    previewStatus: "taken",
    created: [],
    head: 0,
    stream: null,
    streamOpening: 0,
    model: MODEL,
    createReply: null,
    sendReply: null,
    headers: [],
    project: mkdtempSync(join(tmpdir(), "live-brief-project-")),
    rowSet: undefined,
    attachedSet: [],
    prompt: "# Karst\n",
    // The gateway's client grace (`PROJECT_BROWSER_CLIENT_GRACE_MS`, `gateway/feed-subscribers.ts`):
    // `null` keeps every client; else a client with no feed request for this long ends.
    clientGraceMs: null,
    graceTimers: new Map(),
    /** Client ids `/` mints in order; `CLIENT` once they run out. */
    nextClients: [],
    ended: new Set(),
    feedRequests: [],
    streamClient: null,
  };
  /** The gateway ends `clientId`: its conversation stream ends and its requests are refused. */
  const endClient = (clientId) => {
    state.ended.add(clientId);
    if (state.streamClient === clientId) {
      state.stream?.end();
      state.stream = null;
    }
  };
  /** A feed request, or the document's serve, restarts the client's grace. */
  const restartGrace = (clientId) => {
    clearTimeout(state.graceTimers.get(clientId));
    if (state.clientGraceMs === null) return;
    state.graceTimers.set(
      clientId,
      setTimeout(() => endClient(clientId), state.clientGraceMs),
    );
  };
  const write = (frame) => {
    state.stream?.write(
      `id: i.1\ndata: ${JSON.stringify({ conversationId: "conv-1", ...frame })}\n\n`,
    );
  };
  const playFrames = (frames) => {
    for (const step of frames) {
      if (typeof step === "function") step();
      else if (step === "revision") state.head += 1;
      else if (step === "end") {
        state.stream?.end();
        state.stream = null;
        return false;
      } else write(step);
    }
    return true;
  };
  const play = (script) => {
    if (script.delayMs !== undefined) {
      setTimeout(() => play({ ...script, delayMs: undefined }), script.delayMs);
      return;
    }
    if (!playFrames([startFrame, ...(script.frames ?? [])]) || script.hang === true) return;
    write(settledFrame);
    // A later task: the harness has seen the settle by the time the decision comes.
    setImmediate(() => playFrames(script.after ?? [NONE]));
  };
  const handlers = {
    start: () => {
      attach(state.project, state.attachedSet, state.prompt);
      return {};
    },
    get_state: () => ({
      data: {
        model: { provider: state.model.split("/")[0], id: state.model.split("/")[1] },
        thinkingLevel: "low",
      },
    }),
    send: (command) => {
      state.sends.push(command.message);
      if (state.sendReply !== null) return state.sendReply;
      setImmediate(() => play(state.turns.shift() ?? {}));
      return { data: { queued: false } };
    },
    cancel: () => {
      setImmediate(() => playFrames([settledFrame, NONE]));
      return {};
    },
    extension_ui_response: () => ({}),
    // The person's confirmation of a held row change, as the chat card sends it.
    confirm_operation: (command) => {
      state.confirms.push(command.operationId);
      return { data: { status: state.confirmStatus, diagnostics: [] } };
    },
    // The person's answer to a streamed save's preview question, as the chat card sends it.
    answer_preview: (command) => {
      const { type: _type, ...answer } = command;
      state.previewAnswers.push(answer);
      return { data: { status: state.previewStatus } };
    },
  };
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://fake");
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", () => {
      state.headers.push(request.headers);
      const reply = (value, status = 200) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(value));
      };
      const from = request.headers["x-karst-project-client"];
      if (from !== undefined && state.ended.has(from)) {
        response.writeHead(403, { "content-type": "text/plain" });
        return response.end("project-client-refused");
      }
      if (url.pathname === "/") {
        const minted = state.nextClients.shift() ?? CLIENT;
        restartGrace(minted);
        response.writeHead(200, { "content-type": "text/html" });
        response.end(
          `<html><script type="application/json" data-project-bootstrap>${JSON.stringify({ browserClientId: minted })}</script></html>`,
        );
      } else if (url.pathname === "/__karst/project/events") {
        // The page feed: asking is presence, whatever the answer.
        state.feedRequests.push(from);
        restartGrace(from);
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(": feed\n\n");
      } else if (url.pathname === "/__karst/conversations/events") {
        if (request.headers.accept !== "text/event-stream") return reply({}, 406);
        if (state.streamOpening > 0) {
          state.streamOpening -= 1;
          response.writeHead(404, { "content-type": "text/plain" });
          return response.end("project-helm-unavailable");
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(": heartbeat\n\n");
        response.write('event: history\ndata: {"kind":"status"}\n\n');
        state.stream = response;
        state.streamClient = from;
      } else if (url.pathname === "/__karst/conversations" && request.method === "GET") {
        if (request.headers["x-karst-project-client"] !== CLIENT) return reply({}, 403);
        // A row names its set only when it is not the project's.
        reply({
          sessions: [
            {
              id: "conv-1",
              ...(state.rowSet === undefined ? {} : { instructionSet: state.rowSet }),
            },
          ],
        });
      } else if (url.pathname === "/__karst/conversations") {
        const asked = JSON.parse(body);
        state.created.push(asked);
        if (state.createReply !== null) return reply(state.createReply);
        reply({ ok: true, conversationId: "conv-1" });
        setImmediate(() => write({ kind: "snapshot", incarnation: "i", seq: 0, state: {} }));
      } else if (url.pathname === "/__karst/conversations/conv-1/commands") {
        // The driver's own client, or a page's (`PAGE_CLIENT`) a message is sent from.
        const client = request.headers["x-karst-project-client"];
        if (client !== CLIENT && !client?.startsWith(PAGE_CLIENT)) return reply({}, 403);
        const { id, command } = JSON.parse(body);
        state.commands.push(command.type);
        if (command.type === "send") state.senders.push(client);
        const handled = handlers[command.type](command);
        if (handled.ok === false) return reply({ id, ...handled });
        reply({ id, ok: true, command: command.type, ...handled });
      } else if (url.pathname === "/__karst/history/commands") {
        const { query } = JSON.parse(body);
        const selector = {
          acceptedRevisionId: `rev-${state.head}`,
          acceptedRecordId: `rec-${state.head}`,
        };
        reply({
          revision: 1,
          outcome: "served",
          value:
            query.kind === "status"
              ? {
                  kind: "status",
                  status: {
                    latest: selector,
                    served: state.stale
                      ? { selector: { acceptedRevisionId: "old" } }
                      : { selector },
                  },
                }
              : {
                  kind: "revisions",
                  page: { entries: [{ sequence: state.head }], order: "newest-first" },
                },
        });
      } else if (/^\/__karst\/program\/questions\/[^/]+\/(cancel|skip)$/u.test(url.pathname)) {
        state.questionCancels.push({ path: url.pathname, body: JSON.parse(body) });
        reply({ ok: true });
      } else if (/^\/__karst\/program\/questions\/[^/]+\/submit$/u.test(url.pathname)) {
        // Helm's choices form answers here: `encodedValue` is the server-call codec's value domain.
        state.questionAnswers.push({ path: url.pathname, body: JSON.parse(body) });
        reply(state.submitReply ?? { ok: true });
      } else {
        reply({}, 404);
      }
    });
  });
  return { server, state, endClient };
}

const toolCall = (toolName, result, args = {}) => [
  event({ type: "tool_execution_start", toolCallId: `${toolName}-1`, toolName, args }),
  event({
    type: "tool_execution_end",
    toolCallId: `${toolName}-1`,
    toolName,
    isError: false,
    result: { content: [{ type: "text", text: JSON.stringify(result) }] },
  }),
];
const assistant = (stopReason = "stop", extra = {}) =>
  event({
    type: "message_end",
    message: {
      role: "assistant",
      stopReason,
      usage: { input: 100, output: 10, cacheRead: 5, cacheWrite: 1, cost: { total: 0.25 } },
      ...extra,
    },
  });

/** A follow-up turn that saves one revision, as an `ok` trial's must. */
const savingTurn = () => ({ frames: ["revision", assistant()] });

const brief = {
  id: "todo",
  prompt: "Build a simple todo app.",
  answer: "Use your judgement.",
  followUps: [
    {
      prompt: "Add a filter labelled Overdue only.",
      expect: "Overdue only",
      assertions: [{ path: "/", contains: "Renew" }],
    },
  ],
  buildAssertions: [{ path: "/", contains: "Renew" }],
};
/** `brief` with its one step changed by `step`. */
const withStep = (step) => ({ followUps: [{ ...brief.followUps[0], ...step }] });
/** A round's `expectFoundOn`: `label` found on `/`. */
const foundOn = (label = "Overdue only") => ({ expectFoundOn: { [label]: ["/"] } });
const cleanRound = (overrides = {}) => ({
  success: true,
  checkedPaths: ["/"],
  issues: [],
  truncation: null,
  unreadablePaths: [],
  expectFoundOn: {},
  assertions: [],
  consoleErrors: [],
  pageErrors: [],
  pages: {},
  ...overrides,
});

describe("a trial over the conversation routes", () => {
  let gateway;
  let baseUrl;

  before(async () => {
    gateway = createGateway();
    await new Promise((done) => gateway.server.listen(0, "127.0.0.1", done));
    baseUrl = `http://127.0.0.1:${gateway.server.address().port}/`;
  });
  after(async () => {
    gateway.server.closeAllConnections();
    await new Promise((done) => gateway.server.close(done));
    rmSync(gateway.state.project, { recursive: true, force: true });
  });
  beforeEach(() => {
    gateway.state.stream?.end();
    for (const timer of gateway.state.graceTimers.values()) clearTimeout(timer);
    rmSync(join(gateway.state.project, ".karst"), { recursive: true, force: true });
    Object.assign(gateway.state, {
      rowSet: undefined,
      attachedSet: [],
      prompt: "# Karst\n",
      turns: [],
      sends: [],
      senders: [],
      commands: [],
      questionCancels: [],
      questionAnswers: [],
      submitReply: null,
      confirms: [],
      confirmStatus: "saved",
      previewAnswers: [],
      previewStatus: "taken",
      created: [],
      head: 0,
      stream: null,
      model: MODEL,
      createReply: null,
      sendReply: null,
      stale: false,
      headers: [],
      clientGraceMs: null,
      graceTimers: new Map(),
      nextClients: [],
      ended: new Set(),
      feedRequests: [],
      streamClient: null,
    });
  });

  const trial = async ({
    rounds,
    budget = {},
    manifest = {},
    pages,
    arm = {},
    seedRows,
    briefOverrides = {},
    conversationOptions = {},
  }) => {
    const stops = [];
    const auditedAssertions = [];
    const auditedLabels = [];
    const seedReads = [];
    const starts = [];
    const result = await runTrial({
      trial: {
        id: "on.todo.1",
        arm: { id: "on", ref: "main", commit: COMMIT, ...arm },
        repetition: 1,
        block: 1,
        position: 2,
      },
      brief: {
        ...brief,
        ...(seedRows === undefined ? {} : { seeds: ["Renew"] }),
        ...briefOverrides,
      },
      manifest: {
        provider: { harness: "pi", model: MODEL, reasoning: "low" },
        budget: { maxToolCalls: 50, deadlineMs: 5_000, ...budget },
        ...manifest,
      },
      serveWaitMs: 0,
      deps: {
        startProject: async (options) => {
          starts.push(options);
          return {
            baseUrl,
            project: gateway.state.project,
            sourceDigest: "sha256:abc",
            stop: async () => stops.push("stopped"),
          };
        },
        openConversation: (options) =>
          openConversation({ ...options, cancelGraceMs: 200, ...conversationOptions }),
        audit: async ({ round, assertions, expected }) => {
          auditedAssertions.push(assertions);
          auditedLabels.push(expected);
          return rounds[round - 1];
        },
        seedRows: (project, seeds) => {
          seedReads.push({ project, seeds, audits: auditedAssertions.length });
          return seedRows;
        },
        ...(pages === undefined
          ? {}
          : {
              openPage: async (options) => {
                pages.push({ ...options, closed: false, sends: gateway.state.sends.length });
                const page = pages.at(-1);
                // Each page is its own document, with its own client id.
                return {
                  clientId: `${PAGE_CLIENT}-${String(pages.length)}`,
                  close: async () => {
                    page.closed = true;
                    page.closedAfterSends = gateway.state.sends.length;
                  },
                };
              },
            }),
      },
    });
    return { result, stops, starts, auditedAssertions, auditedLabels, seedReads };
  };
  const passed = (extra = {}) =>
    cleanRound({ assertions: [{ path: "/", contains: "Renew", passed: true }], ...extra });
  const landedRounds = () => [passed(), passed(foundOn())];

  test("drives the brief and the follow-up to one report with every counter", async () => {
    const { state } = gateway;
    state.turns = [
      {
        frames: [
          ...toolCall("template_search", { outcome: "served" }),
          ...toolCall(
            "application_write",
            { status: "saved" },
            {
              operations: [{ kind: "instance.create" }, { kind: "jsx.content.set" }],
            },
          ),
          ...toolCall("source_edit", {
            status: "refused",
            diagnostics: [{ code: "KST_FUEL_EXHAUSTED" }],
          }),
          "revision",
          assistant(),
        ],
      },
      {
        frames: [
          ...toolCall("apply_patch", { status: "saved" }),
          "revision",
          "revision",
          assistant(),
        ],
      },
    ];
    const { result, stops, auditedAssertions, auditedLabels } = await trial({
      rounds: landedRounds(),
    });

    assert.equal(result.status, "ok", result.reason);
    assert.deepEqual(result.landed, [true]);
    assert.equal(result.phase, "done");
    assert.equal(result.commit, COMMIT);
    assert.equal(result.sourceDigest, "sha256:abc");
    assert.equal(result.model, MODEL);
    assert.equal(result.briefId, "todo");
    assert.equal(result.arm.id, "on");
    assert.equal(result.refusedMutations, 1);
    assert.deepEqual(result.diagnostics, { KST_FUEL_EXHAUSTED: 1 });
    assert.equal(result.build.revisions, 1);
    assert.deepEqual(
      result.followUps.map(({ prompt, expect, revisions, dataConfirmations, servedLatest }) => ({
        prompt,
        expect,
        revisions,
        dataConfirmations,
        servedLatest,
      })),
      [
        {
          prompt: brief.followUps[0].prompt,
          expect: "Overdue only",
          revisions: 2,
          dataConfirmations: 0,
          servedLatest: true,
        },
      ],
    );
    assert.deepEqual(result.followUps[0].round, landedRounds()[1]);
    assert.equal(result.catalogOperations, 1);
    assert.equal(result.sourceEdits, 2);
    assert.equal(result.counters.templateReads, 1);
    assert.equal(result.totals.turns, 2);
    assert.equal(result.totals.tokens.input, 200);
    assert.equal(result.totals.toolCalls, 4);
    assert.deepEqual(stops, ["stopped"]);
    // A round asks for its own assertions.
    assert.deepEqual(auditedAssertions, [brief.buildAssertions, brief.followUps[0].assertions]);
    // Every round looks for every step's label.
    assert.deepEqual(auditedLabels, [["Overdue only"], ["Overdue only"]]);
    // The route is fixed, Pi starts and its model is read before the first token is spent.
    assert.deepEqual(state.created, [{ id: "live-brief-create", kind: "helm", route: "agent" }]);
    assert.deepEqual(state.commands, ["start", "get_state", "send", "send"]);
    assert.deepEqual(state.sends, [
      `${brief.prompt}\n\n${brief.answer}`,
      brief.followUps[0].prompt,
    ]);
    // With no page open, the driver's own client sends.
    assert.deepEqual(state.senders, [CLIENT, CLIENT]);
    assert.ok(state.headers.some((headers) => headers.origin === new URL(baseUrl).origin));
  });

  test("a model other than the manifest's stops the trial before anything is sent", async () => {
    gateway.state.model = "other/model";
    const { result, stops } = await trial({ rounds: [] });
    assert.equal(result.status, "inconclusive");
    assert.match(result.reason, /Pi runs other\/model, not the manifest's/u);
    assert.deepEqual(gateway.state.sends, []);
    assert.deepEqual(stops, ["stopped"]);
  });

  test("a brief with accounts starts its project with auth on, and the report records it", async () => {
    for (const [briefOverrides, accounts] of [
      [{}, false],
      [{ accounts: true }, true],
    ]) {
      gateway.state.turns = [{ frames: [assistant()] }, savingTurn()];
      gateway.state.sends = [];
      const { result, starts } = await trial({ rounds: landedRounds(), briefOverrides });
      assert.equal(result.status, "ok", result.reason);
      assert.deepEqual(starts, [{ accounts }]);
      assert.equal(result.accounts, accounts);
    }
  });

  test("a failed build spends no follow-up", async () => {
    gateway.state.turns = [{ frames: [assistant()] }];
    const { result } = await trial({
      rounds: [cleanRound({ success: false, issues: [{ path: "/", reason: "empty-main" }] })],
    });
    assert.equal(result.status, "failed");
    assert.match(result.reason, /audit failed after the build/u);
    assert.deepEqual(result.followUps, []);
    assert.equal(gateway.state.sends.length, 1);
  });

  test("a seeded brief reads the project's rows after the follow-up's audit; none fails it", async () => {
    for (const [seedRows, status] of [
      [false, "failed"],
      [true, "ok"],
      [null, "inconclusive"],
    ]) {
      gateway.state.turns = [{ frames: [assistant()] }, savingTurn()];
      gateway.state.sends = [];
      const { result, seedReads } = await trial({ rounds: landedRounds(), seedRows });
      assert.equal(result.status, status, result.reason);
      assert.equal(result.seedRows, seedRows);
      assert.deepEqual(seedReads, [
        { project: gateway.state.project, seeds: ["Renew"], audits: 2 },
      ]);
    }
    // A brief with no seeds reads none.
    gateway.state.turns = [{ frames: [assistant()] }, savingTurn()];
    const { result, seedReads } = await trial({ rounds: landedRounds() });
    assert.deepEqual([result.status, result.seedRows, seedReads], ["ok", null, []]);
  });

  test("a failed build assertion spends no follow-up", async () => {
    gateway.state.turns = [{ frames: [assistant()] }];
    const { result } = await trial({
      rounds: [cleanRound({ assertions: [{ path: "/", contains: "Renew", passed: false }] })],
    });
    assert.equal(result.status, "failed");
    assert.equal(gateway.state.sends.length, 1);
  });

  test("text there before the edit reports inconclusive through the whole trial", async () => {
    const already = passed(foundOn());
    gateway.state.turns = [{ frames: [assistant()] }, savingTurn()];
    const { result } = await trial({ rounds: [already, already] });
    assert.equal(result.status, "inconclusive");
    assert.deepEqual(result.landed, [null]);
  });

  test("a follow-up whose writes all fail saves no revision and fails the trial", async () => {
    // As in run 20261126T111918968Z-803944: the build saves, then every follow-up write is
    // refused while the audit still finds the expected text in main.
    const refused = (toolName) => [
      event({ type: "tool_execution_start", toolCallId: `${toolName}-2`, toolName, args: {} }),
      event({
        type: "tool_execution_end",
        toolCallId: `${toolName}-2`,
        toolName,
        isError: true,
        result: {
          content: [
            {
              type: "text",
              text: "pi-mcp-bridge: tool-call-failed: Recover the pending standard source invocation before another mutation",
            },
          ],
        },
      }),
    ];
    gateway.state.turns = [
      { frames: [...toolCall("application_write", { status: "saved" }), "revision", assistant()] },
      { frames: [...refused("application_write"), ...refused("recover_write"), assistant()] },
    ];
    const { result } = await trial({ rounds: landedRounds() });
    assert.deepEqual([result.build.revisions, result.followUps[0].revisions], [1, 0]);
    assert.deepEqual(result.landed, [true]);
    assert.equal(result.status, "failed");
    assert.equal(
      result.reason,
      "The follow-up saved no revision: the gate accepted none after it was sent.",
    );
  });

  /** An `ask_questions` call's question, asked in the chat. */
  const choices = (questionId, questions) =>
    action({
      type: "question-opened",
      question: {
        kind: "choices",
        questionId,
        toolCallId: `t-${questionId}`,
        sessionId: "conv-1",
        questions,
        placement: "chat",
      },
    });
  const NO_QUESTIONS = { asked: 0, answered: 0, recommended: 0, firstOption: 0, freeText: 0 };
  /** The answers a submit carried, decoded from the codec's value domain. */
  const submitted = (row) => {
    assert.deepEqual(Object.keys(row.body), ["mountId", "encodedValue"]);
    const [domain, json] = row.body.encodedValue.split("\n");
    assert.equal(domain, "karst.server-operation.v1/value");
    return JSON.parse(json);
  };

  // HUMAN 2026-11-27: an instruction set that asks is measured, so its questions get answers.
  test("ask_questions is answered as Helm's form: the recommended option, else the first, else the brief's answer", async () => {
    gateway.state.turns = [
      {
        frames: [
          choices("q 1", [
            {
              question: "Which layout?",
              options: [{ label: "List" }, { label: "Board", recommended: true }],
            },
            {
              question: "Which colours?",
              options: [{ label: "Warm" }, { label: "Cool" }],
              allow_multiple: true,
            },
            { question: "What is the business called?" },
          ]),
          "revision",
          assistant(),
        ],
      },
      {
        frames: [
          choices("q 2", [{ question: "Where?", options: [{ label: "Top" }, { label: "Side" }] }]),
          "revision",
          assistant(),
        ],
      },
    ];
    const { result } = await trial({ rounds: landedRounds() });
    assert.equal(result.status, "ok", result.reason);
    assert.deepEqual(
      gateway.state.questionAnswers.map((row) => row.path),
      ["/__karst/program/questions/q%201/submit", "/__karst/program/questions/q%202/submit"],
    );
    // The codec's canonical bytes, keys sorted: the service's closed decode accepts only these.
    assert.deepEqual(gateway.state.questionAnswers[1].body, {
      mountId: "chat",
      encodedValue:
        'karst.server-operation.v1/value\n[{"custom":"","question":"Where?","selected":["Top"]}]',
    });
    assert.deepEqual(submitted(gateway.state.questionAnswers[0]), [
      { custom: "", question: "Which layout?", selected: ["Board"] },
      { custom: "", question: "Which colours?", selected: ["Warm"] },
      { custom: brief.answer, question: "What is the business called?", selected: [] },
    ]);
    assert.deepEqual(gateway.state.questionCancels, []);
    assert.equal(result.questionsCancelled, 0);
    assert.deepEqual(result.build.questions, {
      asked: 1,
      answered: 1,
      recommended: 1,
      firstOption: 1,
      freeText: 1,
    });
    assert.deepEqual(result.followUps[0].questions, {
      asked: 1,
      answered: 1,
      recommended: 0,
      firstOption: 1,
      freeText: 0,
    });
    assert.deepEqual(result.questions, {
      asked: 2,
      answered: 2,
      recommended: 1,
      firstOption: 2,
      freeText: 1,
    });
  });

  test("an answer the service refuses is left to the defaults and counted cancelled", async () => {
    gateway.state.submitReply = { ok: false, issues: [{ path: [0], expected: "x" }] };
    gateway.state.turns = [
      {
        frames: [choices("q 1", [{ question: "Which?", options: [{ label: "A" }] }]), assistant()],
      },
      savingTurn(),
    ];
    const { result } = await trial({ rounds: landedRounds() });
    assert.equal(result.status, "ok", result.reason);
    assert.equal(gateway.state.questionAnswers.length, 1);
    assert.deepEqual(gateway.state.questionCancels, [
      { path: "/__karst/program/questions/q%201/skip", body: { mountId: "chat" } },
    ]);
    assert.equal(result.questionsCancelled, 1);
    assert.deepEqual(result.questions, { ...NO_QUESTIONS, asked: 1 });
  });

  test("an await_program question and a dialog are cancelled and counted, and the turn goes on", async () => {
    const question = {
      kind: "program",
      questionId: "q 1",
      toolCallId: "t",
      sessionId: "conv-1",
      programId: "p",
      propsEncoded: "{}",
      placement: "chat",
    };
    gateway.state.turns = [
      { frames: [action({ type: "question-opened", question }), assistant()] },
      {
        frames: [
          event({
            type: "extension_ui_request",
            id: "ui-1",
            method: "confirm",
            title: "t",
            message: "m",
          }),
          event({ type: "extension_ui_request", id: "ui-2", method: "notify", message: "fyi" }),
          "revision",
          assistant(),
        ],
      },
    ];
    const { result } = await trial({ rounds: landedRounds() });
    assert.equal(result.status, "ok", result.reason);
    assert.equal(result.questionsCancelled, 2);
    assert.deepEqual(gateway.state.questionCancels, [
      { path: "/__karst/program/questions/q%201/cancel", body: { mountId: "chat" } },
    ]);
    assert.deepEqual(gateway.state.questionAnswers, []);
    assert.ok(gateway.state.commands.includes("extension_ui_response"));
    assert.deepEqual(result.questions, NO_QUESTIONS);
  });

  /** A data tool's held row change, asked in the chat. */
  const rowHold = (questionId, operationId) =>
    action({
      type: "question-opened",
      question: {
        kind: "row-hold",
        questionId,
        toolCallId: "t",
        sessionId: "conv-1",
        placement: "chat",
        hold: { revision: 1, outcome: "confirmation-required", operationId },
      },
    });

  // Run 20261126T173309015Z-abb363, cafe-menu: marking the Oat flat white vegan overwrote a stored
  // false, the data tool asked for consent, and the cancelled hold failed the brief's follow-up.
  test("a confirmData brief's follow-up confirms a held row change; a build never does", async () => {
    gateway.state.turns = [
      { frames: [rowHold("q 1", "dbc1_build"), "revision", assistant()] },
      { frames: [rowHold("q 2", "dbc1_follow"), "revision", assistant()] },
    ];
    const { result } = await trial({
      rounds: landedRounds(),
      briefOverrides: withStep({ confirmData: true }),
    });
    assert.equal(result.status, "ok", result.reason);
    assert.deepEqual(gateway.state.confirms, ["dbc1_follow"]);
    assert.deepEqual(
      gateway.state.questionCancels.map((row) => row.path),
      ["/__karst/program/questions/q%201/cancel"],
    );
    assert.equal(result.dataConfirmations, 1);
    assert.equal(result.followUps[0].dataConfirmations, 1);
    assert.equal(result.questionsCancelled, 1);
  });

  // A data-only follow-up (a price kept in a row) saves no revision; its confirmed change is the proof.
  test("a confirmed data change stands in for the follow-up's revision", async () => {
    gateway.state.turns = [
      { frames: ["revision", assistant()] },
      { frames: [rowHold("q 1", "dbc1_price"), assistant()] },
    ];
    const { result } = await trial({
      rounds: landedRounds(),
      briefOverrides: withStep({ confirmData: true }),
    });
    assert.deepEqual([result.build.revisions, result.followUps[0].revisions], [1, 0]);
    assert.equal(result.status, "ok", result.reason);
  });

  /** A streamed save's `preview` question listing `misfits`, asked in the chat. */
  const misfitPreview = (questionId, ...misfits) =>
    action({
      type: "question-opened",
      question: {
        kind: "preview",
        questionId,
        toolCallId: "t",
        sessionId: "conv-1",
        placement: "chat",
        shape: { misfits, prefilledChoices: {} },
      },
    });
  /** An enum misfit of `value` whose rows may map to each of `to`, or be deleted. */
  const enumMisfit = (value, ...to) => ({
    id: `enum/volunteer/role/${encodeURIComponent(value)}`,
    kind: "enum",
    entity: "volunteer",
    field: "role",
    value,
    rows: 1,
    options: [
      ...to.map((name) => ({ action: "map-value", to: name, rows: 1 })),
      { action: "delete-rows", rows: 1 },
    ],
  });

  // Sweep10 hand-written.volunteer-rota: renaming "front desk" to "Reception" asked about the row
  // still holding "front desk"; the cancelled question left the rename unsaved. The brief names the
  // mapping (HUMAN 2026-11-29): a value the brief does not name is never mapped.
  const rename = { confirmData: true, mapMisfits: { "front desk": "Reception" } };
  test("a confirmData step maps each misfit its mapMisfits names; a build never does", async () => {
    const frontDesk = enumMisfit("front desk", "driver", "Reception");
    gateway.state.turns = [
      { frames: [misfitPreview("q 1", frontDesk), "revision", assistant()] },
      { frames: [misfitPreview("q 2", frontDesk), "revision", assistant()] },
    ];
    const { result } = await trial({ rounds: landedRounds(), briefOverrides: withStep(rename) });
    assert.equal(result.status, "ok", result.reason);
    assert.deepEqual(gateway.state.previewAnswers, [
      { questionId: "q 2", choices: { [frontDesk.id]: { action: "map-value", to: "Reception" } } },
    ]);
    assert.deepEqual(
      gateway.state.questionCancels.map((row) => row.path),
      ["/__karst/program/questions/q%201/cancel"],
    );
    const chosen = [{ misfit: frontDesk.id, to: "Reception" }];
    assert.deepEqual(result.misfitChoices, chosen);
    assert.deepEqual(result.followUps[0].misfitChoices, chosen);
    assert.equal(result.questionsCancelled, 1);
  });

  test("a misfit question cancels unless the step's mapMisfits names every misfit, asks nothing else, and is taken", async () => {
    const admission = {
      reasons: ["removes-authored-objects"],
      allowed: [],
      asked: [],
      more: 0,
      total: 1,
    };
    const cases = [
      // A misfit the map does not name, though an option is the step's label ("Overdue only"): a
      // label rule would have mapped editorial's "Waterways" stories to "Brookwatch".
      [rename, misfitPreview("q 1", enumMisfit("Waterways", "Overdue only", "Reception"))],
      // A partial match: one misfit is named, the other is not.
      [
        rename,
        misfitPreview(
          "q 2",
          enumMisfit("front desk", "Reception"),
          enumMisfit("packer", "Reception"),
        ),
      ],
      // The named value has no option of the mapped value.
      [rename, misfitPreview("q 3", enumMisfit("front desk", "driver"))],
      // A step without the map: the 2026-11-26 rule.
      [
        { confirmData: true },
        misfitPreview("q 4", enumMisfit("front desk", "Reception", "Overdue only")),
      ],
      // It also asks admission, which this rule does not answer.
      [
        rename,
        action({
          type: "question-opened",
          question: {
            ...misfitPreview("q 5", enumMisfit("front desk", "Reception")).action.question,
            admission,
          },
        }),
      ],
    ];
    for (const [step, ask] of cases) {
      Object.assign(gateway.state, { previewAnswers: [], questionCancels: [], head: 0 });
      gateway.state.turns = [
        { frames: ["revision", assistant()] },
        { frames: [ask, "revision", assistant()] },
      ];
      const { result } = await trial({ rounds: landedRounds(), briefOverrides: withStep(step) });
      const { questionId } = ask.action.question;
      assert.deepEqual(gateway.state.previewAnswers, [], questionId);
      assert.deepEqual(
        gateway.state.questionCancels.map((row) => row.path),
        [`/__karst/program/questions/${encodeURIComponent(questionId)}/cancel`],
      );
      assert.deepEqual(result.misfitChoices, []);
      assert.equal(result.questionsCancelled, 1);
    }
    // The service does not take the answer: the question is cancelled and nothing is recorded.
    Object.assign(gateway.state, {
      previewAnswers: [],
      questionCancels: [],
      head: 0,
      previewStatus: "refused",
    });
    gateway.state.turns = [
      { frames: ["revision", assistant()] },
      {
        frames: [
          misfitPreview("q 6", enumMisfit("front desk", "Reception")),
          "revision",
          assistant(),
        ],
      },
    ];
    const { result } = await trial({ rounds: landedRounds(), briefOverrides: withStep(rename) });
    assert.equal(gateway.state.previewAnswers.length, 1);
    assert.deepEqual(
      gateway.state.questionCancels.map((row) => row.path),
      ["/__karst/program/questions/q%206/cancel"],
    );
    assert.deepEqual(result.misfitChoices, []);
  });

  describe("several follow-ups", () => {
    const steps = {
      followUps: [
        {
          prompt: 'Add a filter labelled "Unfilled only".',
          expect: "Unfilled only",
        },
        {
          prompt: 'Rename "front desk" to "Reception" everywhere.',
          expect: "Reception",
          confirmData: true,
          assertions: [{ path: "/volunteers", contains: "front desk", absent: true }],
        },
        {
          prompt: 'Add a page at /print headed "Rota for the week".',
          expect: "Rota for the week",
          assertions: [{ path: "/print", contains: "Rota for the week" }],
        },
      ],
    };
    const labels = steps.followUps.map(({ expect }) => expect);
    /** A clean round on which `found` labels are in main. */
    const showing = (...found) =>
      passed({ expectFoundOn: Object.fromEntries(found.map((label) => [label, ["/"]])) });

    test("run in order in one conversation, each audited after it runs with its own checks", async () => {
      gateway.state.turns = [
        { frames: ["revision", assistant()] },
        { frames: [rowHold("q 1", "dbc1_one"), "revision", assistant()] },
        // The rename's held row change is confirmed: its step asked for it.
        { frames: [rowHold("q 2", "dbc1_two"), assistant()] },
        { frames: [rowHold("q 3", "dbc1_three"), "revision", "revision", assistant()] },
      ];
      const pages = [];
      const { result, auditedAssertions, auditedLabels, seedReads } = await trial({
        rounds: [passed(), showing(labels[0]), showing(labels[0], labels[1]), showing(...labels)],
        briefOverrides: steps,
        seedRows: true,
        pages,
      });
      assert.equal(result.status, "ok", result.reason);
      assert.equal(result.phase, "done");
      assert.deepEqual(gateway.state.sends, [
        `${brief.prompt}\n\n${brief.answer}`,
        ...steps.followUps.map(({ prompt }) => prompt),
      ]);
      // Each step's turn has its own page, opened after the step before it was audited.
      assert.deepEqual(
        pages.map((page) => [page.sends, page.closedAfterSends]),
        [
          [0, 1],
          [1, 2],
          [2, 3],
          [3, 4],
        ],
      );
      assert.deepEqual(auditedAssertions, [
        brief.buildAssertions,
        [],
        steps.followUps[1].assertions,
        steps.followUps[2].assertions,
      ]);
      assert.deepEqual(auditedLabels, [labels, labels, labels, labels]);
      // Only the step that asked for a data change confirms one; the others cancel theirs.
      assert.deepEqual(gateway.state.confirms, ["dbc1_two"]);
      assert.deepEqual(
        gateway.state.questionCancels.map((row) => row.path),
        ["/__karst/program/questions/q%201/cancel", "/__karst/program/questions/q%203/cancel"],
      );
      assert.deepEqual(
        result.followUps.map((step) => [
          step.expect,
          step.revisions,
          step.dataConfirmations,
          step.servedLatest,
        ]),
        [
          ["Unfilled only", 1, 0, true],
          ["Reception", 0, 1, true],
          ["Rota for the week", 2, 0, true],
        ],
      );
      assert.deepEqual(result.landed, [true, true, true]);
      assert.equal(result.dataConfirmations, 1);
      assert.equal(result.build.revisions, 1);
      // The seeds are read once, after the last step's audit.
      assert.deepEqual(
        seedReads.map(({ audits }) => audits),
        [4],
      );
    });

    test("a failed step stops the later ones", async () => {
      gateway.state.turns = [
        { frames: ["revision", assistant()] },
        { frames: ["revision", assistant()] },
        { frames: ["revision", assistant()] },
      ];
      // The second step's label never reaches main.
      const { result, auditedAssertions, seedReads } = await trial({
        rounds: [passed(), showing(labels[0]), showing(labels[0]), showing(...labels)],
        briefOverrides: steps,
        seedRows: true,
      });
      assert.equal(result.status, "failed");
      assert.equal(result.reason, `No page's main contains "Reception" after follow-up 2.`);
      assert.equal(gateway.state.sends.length, 3);
      assert.equal(result.followUps.length, 2);
      assert.equal(auditedAssertions.length, 3);
      assert.deepEqual(result.landed, [true, false]);
      // A stopped trial still reads its seeds after the last step it ran.
      assert.deepEqual(
        seedReads.map(({ audits }) => audits),
        [3],
      );
    });

    test("a step that saves nothing stops the later ones", async () => {
      gateway.state.turns = [{ frames: ["revision", assistant()] }, { frames: [assistant()] }];
      const { result } = await trial({
        rounds: [passed(), showing(labels[0])],
        briefOverrides: steps,
      });
      assert.equal(result.status, "failed");
      assert.equal(
        result.reason,
        "Follow-up 1 saved no revision: the gate accepted none after it was sent.",
      );
      assert.equal(gateway.state.sends.length, 2);
      assert.equal(result.followUps.length, 1);
    });
  });

  test("a confirmation that does not save cancels the question, and so does a brief without confirmData", async () => {
    gateway.state.confirmStatus = "unavailable";
    gateway.state.turns = [
      { frames: ["revision", assistant()] },
      { frames: [rowHold("q 1", "dbc1_x"), "revision", assistant()] },
    ];
    const refused = await trial({
      rounds: landedRounds(),
      briefOverrides: withStep({ confirmData: true }),
    });
    assert.deepEqual(gateway.state.confirms, ["dbc1_x"]);
    assert.deepEqual(
      gateway.state.questionCancels.map((row) => row.path),
      ["/__karst/program/questions/q%201/cancel"],
    );
    assert.equal(refused.result.dataConfirmations, 0);
    assert.equal(refused.result.questionsCancelled, 1);

    Object.assign(gateway.state, { confirms: [], questionCancels: [], head: 0 });
    gateway.state.turns = [
      { frames: ["revision", assistant()] },
      { frames: [rowHold("q 2", "dbc1_y"), "revision", assistant()] },
    ];
    const { result } = await trial({ rounds: landedRounds() });
    assert.deepEqual(gateway.state.confirms, []);
    assert.equal(result.dataConfirmations, 0);
    assert.equal(result.questionsCancelled, 1);
  });

  test("the tool budget cancels the turn and fails the trial", async () => {
    gateway.state.turns = [
      {
        frames: [
          ...toolCall("source_read", {}),
          ...toolCall("source_list", {}),
          ...toolCall("source_search", {}),
        ],
        hang: true,
      },
    ];
    const { result } = await trial({ rounds: [cleanRound()], budget: { maxToolCalls: 2 } });
    assert.equal(result.status, "failed");
    assert.match(result.reason, /ended as budget-exceeded/u);
    assert.ok(gateway.state.commands.includes("cancel"));
    assert.equal(result.counters.toolCalls, 3);
    assert.equal(gateway.state.sends.length, 1);
  });

  test("the deadline cancels the turn and fails the trial", async () => {
    gateway.state.turns = [{ frames: [], hang: true }];
    const { result } = await trial({ rounds: [cleanRound()], budget: { deadlineMs: 50 } });
    assert.equal(result.status, "failed");
    assert.match(result.reason, /ended as deadline/u);
    assert.ok(gateway.state.commands.includes("cancel"));
  });

  test("an interrupted run ends its trial", async () => {
    gateway.state.turns = [{ frames: [], hang: true }];
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error("interrupted")), 20);
    const result = await runTrial({
      trial: { id: "x", arm: { id: "on", ref: "main", commit: COMMIT }, repetition: 1 },
      brief,
      manifest: {
        provider: { harness: "pi", model: MODEL, reasoning: "low" },
        budget: { maxToolCalls: 5, deadlineMs: 60_000 },
      },
      signal: stop.signal,
      serveWaitMs: 0,
      deps: {
        startProject: async () => ({
          baseUrl,
          project: gateway.state.project,
          sourceDigest: "sha256:abc",
          stop: async () => {},
        }),
        openConversation: (options) => openConversation(options),
        audit: async () => cleanRound(),
      },
    });
    assert.notEqual(result.status, "ok");
    assert.equal(result.turns[0].outcome, "deadline");
  });

  test("Pi's exit is inconclusive and its code is counted", async () => {
    gateway.state.turns = [
      {
        frames: [
          action({
            type: "ended",
            exitCode: 1,
            signal: null,
            diagnostic: { code: "KST_HELM_SESSION_ENDED", message: "Pi exited" },
          }),
        ],
        hang: true,
      },
    ];
    const { result } = await trial({ rounds: [cleanRound()] });
    assert.equal(result.status, "inconclusive");
    assert.match(result.reason, /ended as session-ended.*KST_HELM_SESSION_ENDED/u);
    assert.deepEqual(result.diagnostics, { KST_HELM_SESSION_ENDED: 1 });
  });

  test("a provider error on the turn is inconclusive", async () => {
    gateway.state.turns = [{ frames: [assistant("error", { errorMessage: "rate limited" })] }];
    const { result } = await trial({ rounds: [cleanRound()] });
    assert.equal(result.status, "inconclusive");
    assert.match(result.reason, /ended as error: rate limited/u);
  });

  test("a project still opening is waited for, as a browser's channel does", async () => {
    gateway.state.streamOpening = 2;
    const conversation = await openConversation({
      baseUrl,
      counters: createCounters(),
      maxToolCalls: 10,
      openingRetryMs: 1,
    });
    assert.equal(gateway.state.streamOpening, 0);
    await conversation.close();
  });

  test("a project that never finishes opening names that", async () => {
    gateway.state.streamOpening = Number.MAX_SAFE_INTEGER;
    await assert.rejects(
      openConversation({
        baseUrl,
        counters: createCounters(),
        maxToolCalls: 10,
        openingTimeoutMs: 5,
        openingRetryMs: 1,
      }),
      /did not finish opening/u,
    );
    gateway.state.streamOpening = 0;
  });

  test("a lost stream is inconclusive", async () => {
    gateway.state.turns = [{ frames: ["end"] }];
    const { result } = await trial({ rounds: [cleanRound()] });
    assert.equal(result.status, "inconclusive");
    assert.match(result.reason, /ended as stream-lost/u);
  });

  test("the driver's own client outlives the gateway's client grace", async () => {
    // Run 20261127T150010480Z-bab75f: the gateway ended the harness's client 10 minutes after its
    // document was served, since it never asked for a feed; its conversation stream ended mid-turn.
    gateway.state.clientGraceMs = 150;
    gateway.state.turns = [{ delayMs: 500, frames: [assistant()] }, savingTurn()];
    const { result } = await trial({
      rounds: landedRounds(),
      conversationOptions: { presenceMs: 10 },
    });
    assert.equal(result.status, "ok", result.reason);
    assert.equal(gateway.state.ended.size, 0);
    assert.ok(gateway.state.feedRequests.length > 0);
    assert.ok(gateway.state.feedRequests.every((client) => client === CLIENT));
  });

  test("the presence asks stop when the conversation closes or fails to open", async () => {
    const { state } = gateway;
    // Counted as sent, so an ask still in flight at the close does not count against it.
    let asks = 0;
    const fetchImpl = (url, init) => {
      if (new URL(url).pathname === "/__karst/project/events") asks += 1;
      return fetch(url, init);
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
    const open = () =>
      openConversation({
        baseUrl,
        counters: createCounters(),
        maxToolCalls: 10,
        presenceMs: 5,
        fetchImpl,
      });
    const conversation = await open();
    await settle();
    assert.ok(asks > 0);
    await conversation.close();
    const closed = asks;
    await settle();
    assert.equal(asks, closed);
    state.createReply = { ok: false, error: "refused" };
    await assert.rejects(open(), /conversation create refused/u);
    const failed = asks;
    await settle();
    assert.equal(asks, failed);
  });

  test("a stream lost with its client reads history as a fresh client and names the cause", async () => {
    gateway.state.nextClients = [CLIENT, "pbc1_fresh"];
    gateway.state.turns = [{ frames: [() => gateway.endClient(CLIENT)], hang: true }];
    const { result } = await trial({ rounds: [cleanRound()] });
    assert.equal(result.status, "inconclusive");
    assert.match(result.reason, /The build turn ended as stream-lost: /u);
    assert.match(result.reason, /ended the harness's client \(project-client-refused\)/u);
    assert.ok(
      gateway.state.headers.some((headers) => headers["x-karst-project-client"] === "pbc1_fresh"),
    );
  });

  test("a refused send is inconclusive and names its failure", async () => {
    gateway.state.sendReply = {
      ok: false,
      failure: { kind: "diagnostic", code: "KST_AGENT_ATTACHMENT_REFUSED" },
    };
    const { result } = await trial({ rounds: [cleanRound()] });
    assert.equal(result.status, "inconclusive");
    assert.match(result.reason, /send-refused.*KST_AGENT_ATTACHMENT_REFUSED/u);
  });

  test("a queued send is inconclusive: the turn would not be this message's", async () => {
    gateway.state.sendReply = { data: { queued: true } };
    const { result } = await trial({ rounds: [cleanRound()] });
    assert.equal(result.status, "inconclusive");
    assert.match(result.reason, /send-queued/u);
  });

  test("a revision never served is inconclusive", async () => {
    gateway.state.stale = true;
    gateway.state.turns = [{ frames: [assistant()] }];
    const { result } = await trial({ rounds: [passed()] });
    assert.equal(result.status, "inconclusive");
    assert.match(result.reason, /not served after the build/u);
    assert.equal(gateway.state.sends.length, 1);
  });

  test("a refused create is inconclusive and stops the service", async () => {
    gateway.state.createReply = { ok: false, error: { code: "KST_HELM_CLIENT_UNAVAILABLE" } };
    const { result, stops } = await trial({ rounds: [] });
    assert.equal(result.status, "inconclusive");
    assert.match(result.reason, /conversation create refused.*KST_HELM_CLIENT_UNAVAILABLE/u);
    assert.deepEqual(stops, ["stopped"]);
  });

  // The arm check: the trial proves it ran its arm's instruction set and prompt, or is invalid.
  // Its options in any order: the row, the attached lines and the create hold them sorted.
  const variant = { instructionSet: ["probing", "prepared"], promptMarker: FOOTGUNS };
  const arms = {
    arms: [
      { id: "off", ref: "main" },
      { id: "on", ref: "main", ...variant },
    ],
  };
  /** The service of a variant arm: its row, its attached lines and its prompt hold the set. */
  const serveVariant = (prompt = `# Karst\n\n${FOOTGUNS}\n\n- Use createSignal.\n`) =>
    Object.assign(gateway.state, {
      rowSet: ["prepared", "probing"],
      attachedSet: ["prepared", "probing"],
      prompt,
    });

  test("the create carries the set, and a trial that proves its arm records the proof", async () => {
    const digest = `sha256:${createHash("sha256").update(serveVariant().prompt).digest("hex")}`;
    gateway.state.turns = [{ frames: [assistant()] }, savingTurn()];
    const { result } = await trial({ rounds: landedRounds(), arm: variant, manifest: arms });
    assert.equal(result.status, "ok", result.reason);
    assert.deepEqual(gateway.state.created, [
      {
        id: "live-brief-create",
        kind: "helm",
        route: "agent",
        instructionSet: ["prepared", "probing"],
      },
    ]);
    assert.equal(result.armCheck, null);
    assert.deepEqual(result.arm.instructionSet, ["prepared", "probing"]);
    assert.deepEqual(result.promptDigests, [digest]);
    assert.equal(result.conversationId, "conv-1");
    assert.deepEqual([result.block, result.position], [1, 2]);
  });

  test("a conversation on another set is invalid and sends no turn", async () => {
    serveVariant();
    gateway.state.rowSet = undefined;
    const { result, stops } = await trial({ rounds: [], arm: variant, manifest: arms });
    assert.equal(result.status, "invalid");
    assert.equal(result.armCheck, "snapshot-set");
    assert.match(result.reason, /runs default, not the arm's prepared,probing/u);
    assert.deepEqual(gateway.state.sends, []);
    assert.deepEqual(stops, ["stopped"]);
  });

  test("an attached line with another set is invalid and sends no turn", async () => {
    serveVariant();
    gateway.state.attachedSet = ["prepared"];
    const { result } = await trial({ rounds: [], arm: variant, manifest: arms });
    assert.equal(result.status, "invalid");
    assert.equal(result.armCheck, "attached-set");
    assert.deepEqual(gateway.state.sends, []);
  });

  test("a prompt without the arm's marker is invalid and sends no turn", async () => {
    serveVariant("# Karst\n\nRetrieve topic solid's footgun list.\n");
    const { result } = await trial({ rounds: [], arm: variant, manifest: arms });
    assert.equal(result.status, "invalid");
    assert.equal(result.armCheck, "prompt-marker");
    assert.equal(result.promptDigests.length, 1);
    assert.deepEqual(gateway.state.sends, []);
  });

  test("an attached line that names no prompt is invalid and sends no turn", async () => {
    serveVariant(null);
    const { result } = await trial({ rounds: [], arm: variant, manifest: arms });
    assert.equal(result.status, "invalid");
    assert.equal(result.armCheck, "prompt-file");
    assert.match(result.reason, /names no prompt/u);
    assert.deepEqual(gateway.state.sends, []);
  });

  test("a prompt with the other arm's marker is invalid", async () => {
    gateway.state.prompt = `# Karst\n\n${FOOTGUNS}\n`;
    const { result } = await trial({ rounds: [], arm: { id: "off" }, manifest: arms });
    assert.equal(result.status, "invalid");
    assert.equal(result.armCheck, "other-marker");
    assert.match(result.reason, /holds arm on's marker/u);
    assert.deepEqual(gateway.state.sends, []);
  });

  test("a later attached line with another set ends the trial invalid before the follow-up", async () => {
    serveVariant();
    // Pi restarts during the build and attaches on the project's set.
    const restart = () => attach(gateway.state.project, [], "# Karst\n");
    gateway.state.turns = [{ frames: [restart, assistant()] }, { frames: [assistant()] }];
    const { result, auditedAssertions } = await trial({
      rounds: landedRounds(),
      arm: variant,
      manifest: arms,
    });
    assert.equal(result.status, "invalid");
    assert.equal(result.armCheck, "attached-set");
    assert.match(result.reason, /carries default, not prepared,probing/u);
    assert.equal(gateway.state.sends.length, 1);
    assert.deepEqual(auditedAssertions, []);
    // The spend before the check is still recorded.
    assert.equal(result.totals.turns, 1);
  });

  test("each turn has its own page, sends as it and closes with the turn", async () => {
    const continued = [
      decided("starting", {
        details: { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 },
      }),
      startFrame,
      assistant(),
      settledFrame,
      NONE,
    ];
    gateway.state.turns = [{ frames: [assistant()], after: continued }, savingTurn()];
    const pages = [];
    const { result } = await trial({ rounds: landedRounds(), pages });
    assert.equal(result.status, "ok", result.reason);
    assert.deepEqual(
      result.turns.map((turn) => turn.kind),
      ["build", "continuation", "follow-up"],
    );
    // Each message is the open page's, as Helm sends it, so the service runs the turn's app
    // requests there. The service starts a continuation in its turn's sender: nothing is sent.
    assert.deepEqual(gateway.state.senders, [`${PAGE_CLIENT}-1`, `${PAGE_CLIENT}-2`]);
    assert.deepEqual(
      pages.map(({ baseUrl: url, conversationId, closed, sends, closedAfterSends }) => ({
        url,
        conversationId,
        closed,
        sends,
        closedAfterSends,
      })),
      [
        { url: baseUrl, conversationId: "conv-1", closed: true, sends: 0, closedAfterSends: 1 },
        { url: baseUrl, conversationId: "conv-1", closed: true, sends: 1, closedAfterSends: 2 },
      ],
    );
  });

  // Automatic continuations after a sent turn.
  /** A build turn followed by `after`, then a plain follow-up; both rounds pass. */
  const afterBuild = async (after, budget = {}) => {
    gateway.state.stream?.end();
    Object.assign(gateway.state, {
      turns: [{ frames: [assistant()], after }, savingTurn()],
      sends: [],
      senders: [],
      commands: [],
      created: [],
      head: 0,
      stream: null,
      createReply: null,
      sendReply: null,
    });
    const rounds = landedRounds();
    const heads = [];
    const result = await runTrial({
      trial: { id: "x", arm: { id: "on", ref: "main", commit: COMMIT }, repetition: 1 },
      brief,
      manifest: {
        provider: { harness: "pi", model: MODEL, reasoning: "low" },
        budget: { maxToolCalls: 50, deadlineMs: 5_000, ...budget },
      },
      serveWaitMs: 0,
      deps: {
        startProject: async () => ({
          baseUrl,
          project: gateway.state.project,
          sourceDigest: "sha256:abc",
          stop: async () => {},
        }),
        openConversation: (options) => openConversation({ ...options, cancelGraceMs: 200 }),
        audit: async ({ round }) => {
          heads.push(gateway.state.head);
          return rounds[round - 1];
        },
      },
    });
    return { result, heads };
  };
  const starting = (count, kind = "plan") =>
    decided("starting", { details: { v: 1, kind, triggerTurn: true, count, limit: 3 } });
  /** One continuation Helm starts: its decision, its turn and its settle. */
  const continuation = (count, frames = [assistant()]) => [
    starting(count),
    startFrame,
    ...frames,
    settledFrame,
  ];
  const summary = (turns) =>
    turns.map(({ kind, outcome, error, decision, details }) => ({
      kind,
      outcome,
      error,
      decision,
      ...(details === undefined ? {} : { count: details.count }),
    }));

  test("waits for a continuation and records it as its own turn", async () => {
    const { result, heads } = await afterBuild([
      ...continuation(1, [
        ...toolCall("apply_patch", { status: "saved" }),
        "revision",
        assistant(),
      ]),
      NONE,
    ]);
    assert.equal(result.status, "ok", result.reason);
    assert.deepEqual(summary(result.turns), [
      { kind: "build", outcome: "finished", error: null, decision: "starting" },
      { kind: "continuation", outcome: "finished", error: null, decision: "none", count: 1 },
      { kind: "follow-up", outcome: "finished", error: null, decision: "none" },
    ]);
    assert.deepEqual(result.turns[1].details, { kind: "plan", count: 1, limit: 3 });
    // The build is audited after its continuation's revision; its tokens and calls are the trial's.
    assert.deepEqual(heads, [1, 2]);
    assert.equal(result.build.revisions, 1);
    assert.equal(result.totals.turns, 3);
    assert.equal(result.totals.tokens.input, 300);
    assert.equal(result.sourceEdits, 1);
    assert.equal(result.build.continuations.length, 1);
  });

  test(
    "ends the step at Helm's none without waiting out any timer",
    { timeout: 10_000 },
    async () => {
      // No `setTimeout` with a delay fires here: a step that waited on one would never end.
      // Zero-delay ones still run, since Node's fetch (undici 8.10, Node 26.8) yields on
      // `setTimeout(fn, 0)` before it reuses an idle keep-alive socket.
      mock.timers.enable({ apis: ["setTimeout"] });
      const zeroDelay = setInterval(() => mock.timers.tick(0), 1);
      try {
        const { result } = await afterBuild([NONE]);
        assert.equal(result.status, "ok", result.reason);
        assert.deepEqual(
          result.turns.map((turn) => turn.decision),
          ["none", "none"],
        );
      } finally {
        clearInterval(zeroDelay);
        mock.timers.reset();
      }
    },
  );

  test("follows consecutive continuations until Helm decides none", async () => {
    const { result } = await afterBuild([
      ...continuation(1),
      ...continuation(2),
      ...continuation(3),
      NONE,
    ]);
    assert.equal(result.status, "ok", result.reason);
    assert.deepEqual(
      summary(result.build.continuations).map(({ count, decision }) => [count, decision]),
      [
        [1, "starting"],
        [2, "starting"],
        [3, "none"],
      ],
    );
    assert.equal(result.totals.turns, 5);
  });

  test("a continuation that does not start ends the wait as Helm reports it", async () => {
    for (const [notStarted, error] of [
      [decided("not-started", { error: "no-auth" }), "no-auth"],
      // Overtaken (a person's command, a cancel, a restart or shutdown): no error.
      [decided("not-started"), undefined],
    ]) {
      const { result } = await afterBuild([starting(1), notStarted]);
      assert.equal(result.status, "ok", result.reason);
      assert.deepEqual(summary(result.build.continuations), [
        {
          kind: "continuation",
          outcome: error === undefined ? "overtaken" : "not-started",
          error: error ?? null,
          decision: null,
          count: 1,
        },
      ]);
      assert.equal(result.build.continuations[0].wallMs, 0);
    }
  });

  test("Pi's exit during a continuation is inconclusive", async () => {
    const { result } = await afterBuild([
      starting(1),
      startFrame,
      action({ type: "ended", exitCode: 1, signal: null }),
    ]);
    assert.equal(result.status, "inconclusive");
    assert.match(result.reason, /build step's continuation turn ended as session-ended/u);
  });

  test("a Helm that publishes no decision waits out the deadline, and the receipt says so", async () => {
    const { result } = await afterBuild([], { deadlineMs: 50 });
    assert.equal(result.status, "inconclusive");
    assert.equal(result.turns[0].outcome, "finished");
    assert.equal(result.turns[0].decision, "not-seen");
    assert.match(result.reason, /ended as decision-not-seen/u);
  });

  test("a continuation running at the deadline is cancelled and fails the trial", async () => {
    const { result } = await afterBuild([starting(1), startFrame], {
      deadlineMs: 50,
    });
    assert.equal(result.status, "failed");
    assert.match(result.reason, /continuation turn ended as deadline/u);
    assert.ok(gateway.state.commands.includes("cancel"));
  });

  test("a continuation's tool calls count against the budget", async () => {
    const { result } = await afterBuild(
      [
        starting(1),
        startFrame,
        ...toolCall("source_read", {}),
        ...toolCall("source_list", {}),
        ...toolCall("source_search", {}),
      ],
      { maxToolCalls: 2 },
    );
    assert.equal(result.status, "failed");
    assert.match(result.reason, /continuation turn ended as budget-exceeded/u);
    assert.ok(gateway.state.commands.includes("cancel"));
    assert.equal(result.counters.toolCalls, 3);
  });

  // A run Helm starts after reporting its continuation not started is waited for by no turn.
  const unreported = [starting(1), decided("not-started"), startFrame];

  test("a run no turn waited for is its own turn and makes the step inconclusive", async () => {
    const { result } = await afterBuild([...unreported, assistant(), settledFrame, NONE]);
    assert.equal(result.status, "inconclusive");
    assert.match(result.reason, /Pi ran a turn in the build step that no sent message/u);
    assert.deepEqual(
      result.turns.map(({ kind, outcome }) => [kind, outcome]),
      [
        ["build", "finished"],
        ["continuation", "overtaken"],
        ["untracked", "finished"],
      ],
    );
    assert.equal(result.build.untracked[0].steps, 1);
  });

  test("a run no turn waited for is held to the tool budget", async () => {
    const { result } = await afterBuild(
      [...unreported, ...toolCall("source_read", {}), ...toolCall("source_list", {})],
      { maxToolCalls: 1 },
    );
    assert.equal(result.status, "inconclusive");
    assert.ok(gateway.state.commands.includes("cancel"));
    assert.equal(result.counters.toolCalls, 2);
  });

  test("a run no turn waited for keeps its settle from the next sent turn", async () => {
    gateway.state.turns = [
      { frames: [assistant()], after: unreported },
      // The fake's `agent_start` for this send comes while that run goes on; it settles, then
      // this turn's run starts.
      { frames: [settledFrame, NONE, startFrame, assistant()] },
    ];
    const conversation = await openConversation({
      baseUrl,
      counters: createCounters(),
      maxToolCalls: 10,
    });
    try {
      const first = await conversation.sendTurn("build", "a", AbortSignal.timeout(5_000));
      assert.equal(first.continuations[0].outcome, "overtaken");
      // Let the unreported run's `agent_start` arrive before the next send.
      await new Promise((resolve) => setTimeout(resolve, 20));
      const second = await conversation.sendTurn("follow-up", "b", AbortSignal.timeout(5_000));
      assert.deepEqual(
        [second.turn.outcome, second.turn.steps, second.turn.decision],
        ["finished", 1, "none"],
      );
      assert.deepEqual(
        conversation.takeUntracked().map(({ kind, outcome, steps }) => [kind, outcome, steps]),
        [["untracked", "finished", 0]],
      );
    } finally {
      await conversation.close();
    }
  });
});

describe("a block's trials side by side", () => {
  /** One gateway, and so one project, per trial, as each trial has its own service. */
  const gateways = [];
  before(async () => {
    for (let index = 0; index < 2; index += 1) {
      const gateway = createGateway();
      await new Promise((done) => gateway.server.listen(0, "127.0.0.1", done));
      gateway.baseUrl = `http://127.0.0.1:${gateway.server.address().port}/`;
      gateway.state.stale = false;
      gateways.push(gateway);
    }
  });
  after(async () => {
    for (const gateway of gateways) {
      gateway.server.closeAllConnections();
      await new Promise((done) => gateway.server.close(done));
      rmSync(gateway.state.project, { recursive: true, force: true });
    }
  });

  const schedule = ["default", "on"].map((id, index) => ({
    id: `${id}.todo.1`,
    arm: { id, ref: "main" },
    briefId: "todo",
    repetition: 1,
    block: 1,
    position: index + 1,
  }));
  const manifest = {
    provider: { harness: "pi", model: MODEL, reasoning: "low" },
    budget: { maxToolCalls: 50, deadlineMs: 5_000 },
  };
  const passed = (extra = {}) =>
    cleanRound({ assertions: [{ path: "/", contains: "Renew", passed: true }], ...extra });
  const rounds = [passed(), passed(foundOn())];

  /**
   * The block's dispatch at `--parallel 2`. Each trial's service starts only once every trial of the
   * block has started, so a dispatch that ran them one at a time would fail here, not wait. A trial
   * with no gateway throws as its deps are made.
   */
  const dispatchBlock = async (gatewayOf) => {
    const entered = new Set();
    let allEntered;
    const together = new Promise((done) => {
      allEntered = done;
    });
    return dispatchSchedule({
      schedule,
      parallel: 2,
      admit: async () => ({ admitted: true, reading: { load1: 1 } }),
      run: async (scheduled) => {
        entered.add(scheduled.id);
        if (entered.size === schedule.length) allEntered();
        const gateway = gatewayOf[scheduled.id];
        if (gateway === undefined) throw new Error("no project for this trial");
        gateway.state.turns = [
          { frames: ["revision", assistant()] },
          { frames: ["revision", assistant()] },
        ];
        return runTrial({
          trial: { ...scheduled, arm: { ...scheduled.arm, commit: COMMIT } },
          brief,
          manifest,
          serveWaitMs: 0,
          deps: {
            startProject: async () => {
              await Promise.race([
                together,
                new Promise((done, fail) => {
                  setTimeout(
                    () => fail(new Error("the block's trials did not start together")),
                    2_000,
                  ).unref();
                }),
              ]);
              return {
                baseUrl: gateway.baseUrl,
                project: gateway.state.project,
                sourceDigest: "sha256:abc",
                stop: async () => {},
              };
            },
            openConversation: (options) => openConversation({ ...options, cancelGraceMs: 200 }),
            audit: async ({ round }) => rounds[round - 1],
          },
        });
      },
    });
  };

  test("both trials run their conversations at once, each to its own report", async () => {
    const { records, threw } = await dispatchBlock({
      "default.todo.1": gateways[0],
      "on.todo.1": gateways[1],
    });
    assert.equal(threw, false);
    assert.deepEqual(
      records.map(({ id, status, reason }) => [id, status, reason]),
      [
        ["default.todo.1", "ok", null],
        ["on.todo.1", "ok", null],
      ],
    );
    for (const gateway of gateways) {
      assert.deepEqual(gateway.state.sends, [
        `${brief.prompt}\n\n${brief.answer}`,
        brief.followUps[0].prompt,
      ]);
    }
  });

  test("a trial that throws is inconclusive and leaves its partner's result intact", async () => {
    for (const gateway of gateways) {
      gateway.state.sends = [];
      gateway.state.commands = [];
    }
    const { records, threw } = await dispatchBlock({ "on.todo.1": gateways[1] });
    // Recorded, and the run exits non-zero for it.
    assert.equal(threw, true);
    assert.deepEqual(records[0], {
      id: "default.todo.1",
      briefId: "todo",
      repetition: 1,
      block: 1,
      position: 1,
      arm: { id: "default", ref: "main" },
      status: "inconclusive",
      reason: "no project for this trial",
    });
    const partner = records[1];
    assert.equal(partner.status, "ok", partner.reason);
    assert.equal(partner.phase, "done");
    assert.deepEqual(partner.landed, [true]);
    assert.equal(partner.totals.turns, 2);
    assert.deepEqual([partner.build.revisions, partner.followUps[0].revisions], [1, 1]);
    assert.deepEqual(gateways[0].state.sends, []);
    assert.equal(gateways[1].state.sends.length, 2);
  });
});
