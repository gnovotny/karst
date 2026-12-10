// A scripted stand-in for `pi --mode rpc` (helm-session tests). Models Karst's tested Pi RPC JSONL subset
// on stdio. Driven by PI_FAKE_SCENARIO (JSON); appends what it observed to PI_FAKE_LOG as JSONL:
// `{kind:"argv"}`, `{kind:"env"}`, and every stdin record as `{kind:"stdin", record}`.
//
// Scenario keys:
//   exitOnStart: number        exit with this code before reading stdin
//   stderr: string             written to stderr at startup
//   exitOnPrompt: number       exit with this code when a prompt arrives (after its response)
//   dialog: select|confirm|input|editor   ask one blocking dialog during a prompt
//   dialogTimeoutMs: number   auto-resolve the dialog after this many milliseconds
//   unsupportedCommands: string[]  answer selected commands with a Pi error
//   modelExtras: object       extra Model fields Pi returns (never browser-visible)
//   initialModel: {provider,id}  the model Pi starts with (its saved default)
//   malformedAvailableModels: boolean  return a recognized success with invalid model rows
//   rawLines: string[]         extra stdout lines written verbatim during a prompt
//   autoRetries: number        fail this many attempts of a prompt first, in Pi's auto-retry event order
//   text: string               assistant reply text (default "hello")
//   hang: string[]             command types never answered (Pi stuck)
//   idlessFailure: string      answer this command type with Pi's id-less parse failure instead
//   oversizeResponse: string   answer this command type with one response line over 32 MiB
//   malformedResponse: string  answer this command type with a response line that does not decode
//   initialThinkingLevel: string / availableThinkingLevels: string[]  model-supported thinking clamp
//   refusePromptNumber: number  refuse only the named prompt RPC with its exact id
//   settleDelayMs: number      delay turn settlement after accepting a prompt
//   stopReason: string         the reply's `stopReason` (default `stop`)
//   errorMessage: string       the reply's `errorMessage` (with `stopReason` `error`)
//   reportedSessionFile: string get_state reports this sessionFile instead of the real one
//   ignoreAbort: boolean       answer `abort` but keep running a PI_FAKE_TOOL_URL turn
//   toolCallChunkSize: number  argument characters per `toolcall_delta` of a scripted call (default 64)
//   classifierRecord: "no-ack" | "error" | "malformed" | "unhandled" | "exit"  `/karst-classifier-record` sends no
//              acknowledgement, an error one, two whose JSON does not parse, a non-`handled` disposition without
//              running the command, or exits Pi
//   classifierRecordAckDelayMs: number  delay before a `/karst-classifier-record` acknowledgement
//   pageRecord: "no-ack"  `/karst-page-record` sends no acknowledgement
//   modelInputs: object        `provider/id` -> the model's `input` (`["text","image"]`) its wire carries;
//                              a model left out has no `input`, which Karst reads as text only
//   automaticStart: "no-auth" | "extension-error" | "no-start" | "no-reply" | "uncorrelated-refusal"
//              | "uncorrelated-refusal-then-start"
//              a `/karst-continuation` round acknowledges that error, acknowledges and then reports
//              `extension_error` (event `send_message`) without a start, acknowledges and never starts,
//              gets no answer at all, gets an id-less failure and never starts, or gets an id-less
//              failure and then runs as usual (its acknowledgement, its reply and its start)
//   automaticStartBurst: boolean  a `/karst-continuation` round's lines, from its reply through its
//              settle, reach Helm in one stdout write, as a loaded host can read them in one chunk
//   automaticStartDelayMs: number  delay between a round's acknowledgement and its start (or its
//              `extension_error`); a round runs as a prompt turn whose user message is the custom message
//   navigationMalformed: boolean  `/karst-tree` answers with two outcomes whose JSON does not parse
//   classifierRecordOmitDisposition: boolean  successful record RPC response has no data (Pi 0.85.1)
//   newSessionEntries: boolean  a new session starts with Pi's model_change and thinking_level_change entries
//   lazySessionFile: boolean  a new session's file is written with its first entry, not at start (as Pi writes it with its first message)
//   provider: string           the reply's `provider` (default `fake`), whatever model Pi reports
//   model: string              the reply's `model` (default `fake-model`)
//   settledAborted: boolean    `agent_settled` reports `aborted: true` (a Stop during Pi's post-run steps)
//   settleOnly: boolean        a prompt emits only `agent_settled`, as Pi does when its run fails before `agent_start`
//   afterSettleLines: string[] stdout lines written in the same write as the turn's `agent_settled`
//   beforeSettleLines: string[] stdout lines written just before the turn's `agent_settled` (an abort's too), as
//                              Karst's extension appends its records in its `agent_settled` handler
//   holdTurn: "steer" | "abort"  after its reply, the turn waits for an abort, or with "steer" also for a
//                              steer or follow-up. An abort settles it `aborted`, Pi's queue kept. A steer or
//                              follow-up has it deliver Pi's queue as Pi does: per message a `queue_update`
//                              without it, then (Pi normalising its images) nothing until the next `get_tree`,
//                              which writes its user `message_start`, `message_end` and tree entry and answers
//                              with the tree from before them
//   sessionStats: boolean      answer `get_session_stats`: 1000 context tokens per held message in a
//                              200,000-token window (100,000 on other/another), and `tokens: null` after a
//                              `compact` (which then emits `compaction_start`/`compaction_end`) until the next prompt
//   sessionStatsDelayMs: number  answer `get_session_stats` this much later, with the count as it was when asked
//   sessionStatsAnswer: "malformed" | "exit"  answer `get_session_stats` with a count that does not decode, or exit
//                              without answering
//   turns: object[]            per-prompt overrides of the turn keys above (text, stopReason, errorMessage, rawLines,
//                              autoRetries, settleDelayMs, dialog, provider, settledAborted, settleOnly,
//                              afterSettleLines, beforeSettleLines, holdTurn),
//                              the first for the first prompt
//
// `karst_retry` (Karst's own RPC command) is refused unless the last message other than custom ones is
// a failed or stopped reply (or always, with `refuseKarstRetry`); else it runs the next `turns` entry as a turn
// without a user message, as Pi re-runs the failed request, a person's after its `karst-retry` record,
// and answers at the run's `agent_start`. `karstRetryDelayMs` starts that run this much later; an
// `abort` read meanwhile ends it at its `agent_start`, as Pi's run stops an abort taken before its
// loop, and drops its turn. `turnEndRecord` appends Karst's
// extension's hidden `karst-turn-end` custom message after each settle.
//
// `--session-dir <dir>` with `--session-id <id>` opens the file in `<dir>` whose header has that id,
// as Pi does, and loads its entries, or creates `<dir>/<id>.jsonl` with a Pi session header; it
// appends each completed prompt's messages and each `/karst-classifier-record` entry.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const scenario = JSON.parse(process.env.PI_FAKE_SCENARIO ?? "{}");
const logPath = process.env.PI_FAKE_LOG;
const log = (entry) => {
  if (logPath !== undefined) appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
};
log({ kind: "argv", argv: process.argv.slice(2) });
const flagValue = (name) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
};
const sessionDirectory = flagValue("--session-dir");
const exactSessionId = flagValue("--session-id");
log({ kind: "env", names: Object.keys(process.env).sort() });
if (typeof scenario.stderr === "string") process.stderr.write(`${scenario.stderr}\n`);
if (typeof scenario.exitOnStart === "number") process.exit(scenario.exitOnStart);

const out = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);
const respond = (command, success = true, extra = {}) =>
  out({
    ...(command.id === undefined ? {} : { id: command.id }),
    type: "response",
    command: command.type,
    success,
    ...extra,
  });
const waiters = new Map();
const usage = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
let messages = [];
let model = scenario.initialModel ?? { provider: "fake", id: "fake-model" };
const modelWire = (selected, name) => {
  const input = scenario.modelInputs?.[`${selected.provider}/${selected.id}`];
  return { ...selected, name, ...(input === undefined ? {} : { input }), ...scenario.modelExtras };
};
let thinkingLevel = scenario.initialThinkingLevel ?? "low";
/** A `compact` ran and no prompt since: Pi does not know its context count. */
let compactedSinceReply = false;
let queue = { steering: [], followUp: [] };
/** Pi's queued messages with their images, in delivery order (steers first). */
let queued = [];
/** A `holdTurn` turn waiting, woken by a steer or a follow-up ("steer") or an abort ("abort"). */
let holdWaiter;
/** A held delivery that the next `get_tree` writes before it answers. */
let treeWaiter;
const sessionId =
  exactSessionId ??
  (typeof scenario.initialSessionId === "string" ? scenario.initialSessionId : "fake-session");
const headerId = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8").split("\n", 1)[0]).id;
  } catch {
    return undefined;
  }
};
const existingSessionPath =
  sessionDirectory === undefined || exactSessionId === undefined || !existsSync(sessionDirectory)
    ? undefined
    : readdirSync(sessionDirectory)
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => join(sessionDirectory, name))
        .find((path) => headerId(path) === exactSessionId);
const storedSessionPath =
  sessionDirectory === undefined
    ? undefined
    : (existingSessionPath ?? join(sessionDirectory, `${sessionId}.jsonl`));
const writeHeader = () => {
  if (storedSessionPath === undefined || existsSync(storedSessionPath)) return;
  mkdirSync(sessionDirectory, { recursive: true });
  writeFileSync(
    storedSessionPath,
    `${JSON.stringify({
      type: "session",
      version: 3,
      id: sessionId,
      timestamp: "2026-10-01T00:00:00.000Z",
      cwd: process.cwd(),
    })}\n`,
  );
};
if (scenario.lazySessionFile !== true) writeHeader();
/** Appends entry lines to the session file, writing its header first when it has none yet. */
const persist = (lines) => {
  if (storedSessionPath === undefined) return;
  writeHeader();
  appendFileSync(storedSessionPath, lines);
};
const sessionFile =
  typeof scenario.reportedSessionFile === "string"
    ? scenario.reportedSessionFile
    : storedSessionPath;
// `sessionName: null` starts unnamed, as a new chat does.
let sessionName = scenario.sessionName === null ? undefined : "Fake";
let entries = [];
let leafId = null;
// Resuming a stored session loads its entries, as Pi does: the leaf is the last entry, and the
// messages are the message entries on the path to it.
if (existingSessionPath !== undefined) {
  entries = readFileSync(existingSessionPath, "utf8")
    .split("\n")
    .slice(1)
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line))
    .filter((entry) => typeof entry.id === "string");
  leafId = entries.at(-1)?.id ?? null;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const path = [];
  for (
    let entry = leafId === null ? undefined : byId.get(leafId);
    entry !== undefined;
    entry = entry.parentId === null ? undefined : byId.get(entry.parentId)
  )
    path.unshift(entry);
  // A custom message entry (a classifier record) is a custom message, as Pi's session context builds it.
  messages = path.flatMap((entry) =>
    entry.type === "message"
      ? [entry.message]
      : entry.type === "custom_message"
        ? [
            {
              role: "custom",
              customType: entry.customType,
              content: entry.content,
              display: entry.display,
              details: entry.details,
              timestamp: Date.parse(entry.timestamp),
            },
          ]
        : [],
  );
}
// Entry ids continue after a resumed session's own.
let nextEntry = entries.reduce(
  (next, entry) => Math.max(next, Number(/^e(\d+)$/.exec(entry.id)?.[1] ?? 0) + 1),
  1,
);
// Pi starting a new session records its model and thinking level before any message.
if (scenario.newSessionEntries === true && existingSessionPath === undefined) {
  const modelEntry = {
    type: "model_change",
    id: `e${String(nextEntry++)}`,
    parentId: null,
    timestamp: "2026-10-01T00:00:00.001Z",
    provider: model.provider,
    modelId: model.id,
  };
  const thinkingEntry = {
    type: "thinking_level_change",
    id: `e${String(nextEntry++)}`,
    parentId: modelEntry.id,
    timestamp: "2026-10-01T00:00:00.001Z",
    thinkingLevel,
  };
  entries = [modelEntry, thinkingEntry];
  leafId = thinkingEntry.id;
  persist(`${JSON.stringify(modelEntry)}\n${JSON.stringify(thinkingEntry)}\n`);
}
let promptCount = 0;
const tree = () => {
  const nodes = new Map(entries.map((entry) => [entry.id, { entry, children: [] }]));
  const roots = [];
  for (const node of nodes.values()) {
    const parent = node.entry.parentId === null ? undefined : nodes.get(node.entry.parentId);
    if (parent === undefined) roots.push(node);
    else parent.children.push(node);
  }
  return roots;
};

// PI_FAKE_TOOL_URL (generation runs): a test-owned HTTP bridge scripts the turn and stands in for
// Pi's MCP extension and the agent server. Each step POSTs {phase:"next", sessionDirectory,
// message, step} and receives {call:{name, arguments, streamedText?}}, {calls:[...]} (several
// calls in one assistant message) or {end:{error?}}. Calls are first written as Pi streams them:
// one assistant message whose `message_update` events are each call's `toolcall_start` (content
// index = position), the serialized arguments (or `streamedText`) in `toolcall_delta` chunks of
// `toolCallChunkSize` characters, round-robin across the message's calls, and each
// `toolcall_end`. Then, call by call, Pi's tool execution events surround POST
// {phase:"call", sessionDirectory, name, arguments}, whose JSON answer is the tool result,
// followed by its `toolResult` message. An `abort` RPC drops the call in flight, as Pi cancels its
// tool call, and ends the turn before its next step, as `aborted`.
let aborted = false;
/** The bridge POST of the call in flight; `abort` drops it. */
let inflight;
const bridge = async (payload, signal) => {
  const response = await fetch(process.env.PI_FAKE_TOOL_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...payload, sessionDirectory }),
    signal,
  });
  return response.json();
};
/** One assistant message of tool calls, their arguments streamed in chunks as Pi relays them. */
function streamToolCalls(calls) {
  const chunkSize =
    typeof scenario.toolCallChunkSize === "number" && scenario.toolCallChunkSize > 0
      ? scenario.toolCallChunkSize
      : 64;
  const blocks = calls.map((call) => ({
    type: "toolCall",
    id: call.id,
    name: call.name,
    arguments: call.arguments,
  }));
  const message = {
    role: "assistant",
    content: [],
    api: "openai-responses",
    provider: "fake",
    model: "fake-model",
    usage,
    stopReason: "toolUse",
    timestamp: 2,
  };
  const update = (assistantMessageEvent) =>
    out({ type: "message_update", usage, assistantMessageEvent });
  out({ type: "message_start", message });
  calls.forEach((call, contentIndex) =>
    update({ type: "toolcall_start", contentIndex, id: call.id, toolName: call.name }),
  );
  const texts = calls.map((call) => call.streamedText ?? JSON.stringify(call.arguments));
  for (let at = 0; texts.some((text) => at < text.length); at += chunkSize) {
    texts.forEach((text, contentIndex) => {
      if (at < text.length)
        update({ type: "toolcall_delta", contentIndex, delta: text.slice(at, at + chunkSize) });
    });
  }
  blocks.forEach((toolCall, contentIndex) =>
    update({ type: "toolcall_end", contentIndex, toolCall }),
  );
  out({ type: "message_end", message: { ...message, content: blocks } });
}

async function runToolTurn(command) {
  aborted = false;
  const user = { role: "user", content: [{ type: "text", text: command.message }], timestamp: 1 };
  out({ type: "agent_start" });
  command.started?.();
  out({ type: "turn_start" });
  out({ type: "message_start", message: user });
  out({ type: "message_end", message: user });
  let error;
  for (let step = 0; !aborted; step += 1) {
    const next = await bridge({ phase: "next", message: command.message, step });
    if (next.end !== undefined) {
      error = next.end.error;
      break;
    }
    const calls = (next.calls ?? [next.call]).map((call, index) => ({
      ...call,
      id: `call-${String(step)}-${String(index)}`,
    }));
    streamToolCalls(calls);
    for (const call of calls) {
      out({
        type: "tool_execution_start",
        toolCallId: call.id,
        toolName: call.name,
        args: call.arguments,
      });
      inflight = new AbortController();
      let result;
      try {
        result = await bridge(
          { phase: "call", name: call.name, arguments: call.arguments },
          inflight.signal,
        );
      } catch (failure) {
        if (!aborted) throw failure;
        result = { aborted: true };
      } finally {
        inflight = undefined;
      }
      out({
        type: "tool_execution_end",
        toolCallId: call.id,
        toolName: call.name,
        result,
        isError: false,
      });
      const toolResult = {
        role: "toolResult",
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: "text", text: JSON.stringify(result) }],
        isError: false,
        timestamp: 2,
      };
      out({ type: "message_start", message: toolResult });
      out({ type: "message_end", message: toolResult });
    }
  }
  const helm = {
    role: "assistant",
    content: [{ type: "text", text: aborted ? "" : "done" }],
    api: "openai-responses",
    provider: "fake",
    model: "fake-model",
    usage,
    stopReason: aborted ? "aborted" : error === undefined ? "stop" : "error",
    ...(error === undefined || aborted ? {} : { errorMessage: error }),
    timestamp: 2,
  };
  out({ type: "message_start", message: { ...helm, content: [] } });
  out({ type: "message_end", message: helm });
  messages = [...messages, user, helm];
  out({ type: "turn_end" });
  out({ type: "agent_end", willRetry: false });
  out({ type: "agent_settled" });
}

/** `/karst-continuation`: ack first, as the extension does; then the round. */
async function runContinuation(command) {
  const name = "karst-continuation";
  const { token, content, details } = JSON.parse(command.message.slice(`/${name} `.length));
  const ack = (outcome) =>
    out({
      type: "extension_ui_request",
      id: `continuation-ack-${token}`,
      method: "notify",
      notifyType: outcome.status === "ok" ? "info" : "error",
      message: `${name}/1:${JSON.stringify({ token, ...outcome })}`,
    });
  const custom = {
    role: "custom",
    customType: name,
    content,
    display: true,
    details,
    timestamp: 3,
  };
  if (scenario.automaticStart === "no-auth") {
    ack({ status: "error", error: "no-auth" });
    respond(command, true, { data: { disposition: "handled" } });
    return;
  }
  ack({ status: "ok" });
  respond(command, true, { data: { disposition: "handled" } });
  if (typeof scenario.automaticStartDelayMs === "number")
    await new Promise((resolve) => setTimeout(resolve, scenario.automaticStartDelayMs));
  if (scenario.automaticStart === "no-start") return;
  if (scenario.automaticStart === "extension-error") {
    out({
      type: "extension_error",
      extensionPath: "<runtime>",
      event: "send_message",
      error: "injected start failure",
    });
    return;
  }
  await runPrompt({ ...command, custom });
}

async function runPrompt(command) {
  if (command.message.startsWith("/karst-page-record ")) {
    // The extension's page record: a custom entry outside model context, written to the file, and an ack.
    const { token, page, failedMessage, attachments, revision } = JSON.parse(
      command.message.slice("/karst-page-record ".length),
    );
    const entry = {
      id: `e${String(nextEntry++)}`,
      parentId: leafId,
      type: "custom",
      timestamp: "2026-09-26T00:00:01Z",
      customType:
        failedMessage !== undefined
          ? "karst-failed-message"
          : attachments !== undefined
            ? "karst-attachments"
            : revision !== undefined
              ? "karst-revision"
              : "karst-page-context",
      data: failedMessage ?? attachments ?? revision ?? page,
    };
    entries = [...entries, entry];
    leafId = entry.id;
    persist(`${JSON.stringify(entry)}\n`);
    out({
      type: "extension_ui_request",
      id: "page-ack",
      method: "notify",
      notifyType: "info",
      message: `karst-page-record/1:${JSON.stringify({ token, status: "ok" })}`,
    });
    return;
  }
  if (command.message.startsWith("/karst-classifier-record ")) {
    // The Pi extension's reserved record command: no model turn, a displayed custom message, and an ack.
    const { token, details } = JSON.parse(
      command.message.slice("/karst-classifier-record ".length),
    );
    if (scenario.classifierRecord === "no-ack" || scenario.classifierRecord === "unhandled") return;
    if (typeof scenario.classifierRecordAckDelayMs === "number")
      await new Promise((resolve) => setTimeout(resolve, scenario.classifierRecordAckDelayMs));
    if (scenario.classifierRecord === "malformed") {
      for (const id of ["classifier-ack", "classifier-ack-again"])
        out({
          type: "extension_ui_request",
          id,
          method: "notify",
          notifyType: "info",
          message: "karst-classifier-record/1:{not json",
        });
      return;
    }
    if (scenario.classifierRecord === "error") {
      out({
        type: "extension_ui_request",
        id: "classifier-ack",
        method: "notify",
        notifyType: "error",
        message: `karst-classifier-record/1:${JSON.stringify({ token, status: "error", error: "send-failed" })}`,
      });
      return;
    }
    const custom = {
      role: "custom",
      customType: "karst-classifier",
      content: `Classifier request: ${details.request}\nClassifier outcome: ${details.outcome.summary}`,
      display: true,
      details,
      timestamp: 3,
    };
    out({ type: "message_start", message: custom });
    out({ type: "message_end", message: custom });
    messages = [...messages, custom];
    const entry = {
      id: `e${String(nextEntry++)}`,
      parentId: leafId,
      type: "custom_message",
      timestamp: "2026-09-26T00:00:02Z",
      customType: "karst-classifier",
      content: custom.content,
      display: true,
      details,
    };
    entries = [...entries, entry];
    leafId = entry.id;
    // Karst's extension makes the record durable even before the session has a conversation.
    persist(`${JSON.stringify(entry)}\n`);
    out({
      type: "extension_ui_request",
      id: "classifier-ack",
      method: "notify",
      notifyType: "info",
      message: `karst-classifier-record/1:${JSON.stringify({ token, status: "ok" })}`,
    });
    return;
  }
  if (command.message.startsWith("/karst-tree ")) {
    const payload = JSON.parse(command.message.slice("/karst-tree ".length));
    if (scenario.navigationMalformed) {
      for (const id of ["nav-outcome", "nav-outcome-again"])
        out({
          type: "extension_ui_request",
          id,
          method: "notify",
          notifyType: "info",
          message: "karst-tree/1:{not json",
        });
      return;
    }
    const selected = entries.find((entry) => entry.id === payload.entryId);
    const expected =
      (selected?.type === "message" && selected.message?.role === "user") ||
      selected?.type === "custom_message"
        ? selected.parentId
        : selected?.id;
    if (selected !== undefined && !scenario.navigationError) leafId = expected;
    out({
      type: "extension_ui_request",
      id: "nav-outcome",
      method: "notify",
      notifyType: scenario.navigationError ? "error" : "info",
      message: `karst-tree/1:${JSON.stringify({
        token: payload.token,
        entryId: payload.entryId,
        status: selected === undefined || scenario.navigationError ? "error" : "ok",
        ...(selected === undefined
          ? { error: "entry-not-found" }
          : scenario.navigationError
            ? { error: "navigation-failed" }
            : {
                leafId,
                ...((selected.type === "message" && selected.message?.role === "user") ||
                selected.type === "custom_message"
                  ? {
                      editorText:
                        typeof selected.message?.content === "string"
                          ? selected.message.content
                          : (selected.message?.content?.[0]?.text ?? selected.content ?? ""),
                    }
                  : {}),
              }),
      })}`,
    });
    return;
  }
  if (process.env.PI_FAKE_TOOL_URL !== undefined) return runToolTurn(command);
  const turn = { ...scenario, ...scenario.turns?.[promptCount - 1] };
  if (turn.settleOnly === true) {
    out({ type: "agent_settled", aborted: false });
    return;
  }
  const text = turn.text ?? "hello";
  const user = command.custom ?? {
    role: "user",
    content: [{ type: "text", text: command.message }, ...(command.images ?? [])],
    timestamp: 1,
  };
  const helm = {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-responses",
    provider: turn.provider ?? "fake",
    model: turn.model ?? "fake-model",
    usage,
    stopReason: turn.stopReason ?? "stop",
    ...(typeof turn.errorMessage === "string" ? { errorMessage: turn.errorMessage } : {}),
    timestamp: 2,
  };
  out({ type: "agent_start" });
  command.started?.();
  out({ type: "turn_start" });
  // A `karst_retry` run re-runs the failed request: no user message. A person's (`by: "person"`)
  // starts with its hidden record, as Pi's run of the custom message does.
  if (command.retry !== true) {
    out({ type: "message_start", message: user });
    out({ type: "message_end", message: user });
  } else if (command.by === "person") {
    const record = {
      role: "custom",
      customType: "karst-retry",
      content: [],
      display: false,
      timestamp: 3,
    };
    out({ type: "message_start", message: record });
    out({ type: "message_end", message: record });
    messages.push(record);
  }
  if (["select", "confirm", "input", "editor"].includes(turn.dialog)) {
    const answered = new Promise((resolve) => {
      waiters.set("dlg-1", resolve);
      if (typeof turn.dialogTimeoutMs === "number") {
        setTimeout(() => {
          waiters.delete("dlg-1");
          resolve({ cancelled: true });
        }, turn.dialogTimeoutMs);
      }
    });
    const base = {
      type: "extension_ui_request",
      id: "dlg-1",
      method: turn.dialog,
      title: "Proceed?",
    };
    const detail =
      turn.dialog === "select"
        ? { options: ["alpha", "beta"] }
        : turn.dialog === "confirm"
          ? { message: "Really?" }
          : turn.dialog === "input"
            ? { placeholder: "Name" }
            : { prefill: "Existing" };
    out({
      ...base,
      ...detail,
      ...(typeof turn.dialogTimeoutMs === "number" && turn.dialog !== "editor"
        ? { timeout: turn.dialogTimeoutMs }
        : {}),
    });
    await answered;
  }
  if (turn.editorText)
    out({
      type: "extension_ui_request",
      id: "editor-1",
      method: "set_editor_text",
      text: turn.editorText,
    });
  out({
    type: "extension_ui_request",
    id: "n-1",
    method: "notify",
    message: "tool ready",
    notifyType: "info",
  });
  for (const line of turn.rawLines ?? []) process.stdout.write(`${line}\n`);
  const retries = turn.autoRetries ?? 0;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const failed = {
      ...helm,
      content: [],
      stopReason: "error",
      errorMessage: "fake overloaded",
    };
    out({ type: "message_start", message: failed });
    out({ type: "message_end", message: failed });
    out({ type: "turn_end" });
    out({ type: "agent_end", willRetry: true });
    out({
      type: "auto_retry_start",
      attempt,
      maxAttempts: retries,
      delayMs: 0,
      errorMessage: failed.errorMessage,
    });
    out({ type: "agent_start" });
    out({ type: "turn_start" });
  }
  out({ type: "message_start", message: { ...helm, content: [] } });
  out({
    type: "message_update",
    usage,
    assistantMessageEvent: { type: "text_start", contentIndex: 0 },
  });
  out({
    type: "message_update",
    usage,
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text },
  });
  out({
    type: "message_update",
    usage,
    assistantMessageEvent: { type: "text_end", contentIndex: 0, content: text },
  });
  out({ type: "message_end", message: helm });
  if (retries > 0) out({ type: "auto_retry_end", success: true, attempt: retries });
  // Real Pi saves a system message before a turn's user message when the system prompt changed,
  // as on a session's first prompt (`_prepareRun`).
  const systemEntry =
    turn.systemEntry === true && command.retry !== true
      ? {
          id: `e${String(nextEntry++)}`,
          parentId: leafId,
          type: "message",
          timestamp: "2026-09-26T00:00:00Z",
          message: { role: "system", content: [{ type: "text", text: "sections" }], timestamp: 1 },
        }
      : undefined;
  const userEntry =
    command.retry === true
      ? undefined
      : {
          id: `e${String(nextEntry++)}`,
          parentId: systemEntry?.id ?? leafId,
          type: "message",
          timestamp: "2026-09-26T00:00:00Z",
          message: user,
        };
  const helmEntry = {
    id: `e${String(nextEntry++)}`,
    parentId: userEntry?.id ?? leafId,
    type: "message",
    timestamp: "2026-09-26T00:00:01Z",
    message: helm,
  };
  messages = userEntry === undefined ? [...messages, helm] : [...messages, user, helm];
  const saved = [systemEntry, userEntry, helmEntry].filter((entry) => entry !== undefined);
  entries = [...entries, ...saved];
  leafId = helmEntry.id;
  persist(saved.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  if (turn.holdTurn === "steer" || turn.holdTurn === "abort") {
    const wake = await new Promise((resolve) => {
      holdWaiter = (kind) => {
        if (kind === "abort" || kind === turn.holdTurn) resolve(kind);
      };
    });
    holdWaiter = undefined;
    if (wake === "abort") {
      out({ type: "turn_end" });
      out({ type: "agent_end", willRetry: false });
      for (const line of turn.beforeSettleLines ?? []) process.stdout.write(`${line}\n`);
      out({ type: "agent_settled", aborted: true });
      return;
    }
    for (const item of queued.splice(0)) {
      const without = (list) => {
        const at = list.indexOf(item.message);
        return at < 0 ? list : [...list.slice(0, at), ...list.slice(at + 1)];
      };
      queue = { steering: without(queue.steering), followUp: without(queue.followUp) };
      out({ type: "queue_update", ...queue });
      const delivered = {
        role: "user",
        content: [{ type: "text", text: item.message }, ...(item.images ?? [])],
        timestamp: 3,
      };
      await new Promise((resolve) => {
        treeWaiter = () => {
          out({ type: "message_start", message: delivered });
          out({ type: "message_end", message: delivered });
          messages = [...messages, delivered];
          const entry = {
            id: `e${String(nextEntry++)}`,
            parentId: leafId,
            type: "message",
            timestamp: "2026-09-26T00:00:02Z",
            message: delivered,
          };
          entries = [...entries, entry];
          leafId = entry.id;
          persist(`${JSON.stringify(entry)}\n`);
          resolve();
        };
      });
    }
  }
  if (typeof turn.settleDelayMs === "number")
    await new Promise((resolve) => setTimeout(resolve, turn.settleDelayMs));
  out({ type: "turn_end" });
  out({ type: "agent_end", willRetry: false });
  const settled = {
    type: "agent_settled",
    ...(turn.settledAborted === true ? { aborted: true } : {}),
  };
  // One write: the lines after the settle reach Helm in the same stdout chunk.
  process.stdout.write(
    [...(turn.beforeSettleLines ?? []), JSON.stringify(settled), ...(turn.afterSettleLines ?? [])]
      .map((line) => `${line}\n`)
      .join(""),
  );
  if (scenario.turnEndRecord === true) {
    // Karst's extension appends a hidden record at each settle (`pi.sendMessage`, no turn).
    const record = {
      role: "custom",
      customType: "karst-turn-end",
      content: [],
      display: false,
      details: {},
      timestamp: 4,
    };
    messages = [...messages, record];
    out({ type: "message_start", message: record });
    out({ type: "message_end", message: record });
  }
}

function handle(command) {
  log({ kind: "stdin", record: command });
  if ((scenario.hang ?? []).includes(command.type)) return;
  if ((scenario.unsupportedCommands ?? []).includes(command.type)) {
    respond(command, false, { error: `unsupported command: ${command.type}` });
    return;
  }
  if (scenario.idlessFailure === command.type) {
    out({
      type: "response",
      command: "parse",
      success: false,
      error: "Failed to parse command: injected",
    });
    return;
  }
  if (scenario.oversizeResponse === command.type) {
    // Pi writes `id` and `type` first; the blob pushes the line past the service's line bound.
    process.stdout.write(
      `{"id":${JSON.stringify(command.id)},"type":"response","command":${JSON.stringify(command.type)},` +
        `"success":true,"data":{"blob":"${"x".repeat(32 * 1024 * 1024 + 16)}"}}\n`,
    );
    return;
  }
  if (scenario.malformedResponse === command.type) {
    out({ id: command.id, type: "response", command: command.type, success: "yes" });
    return;
  }
  switch (command.type) {
    case "get_state":
      respond(command, true, {
        data: {
          model: modelWire(model, model.id),
          thinkingLevel,
          isStreaming: false,
          isCompacting: false,
          sessionId,
          sessionName,
          ...(sessionFile === undefined ? {} : { sessionFile }),
        },
      });
      return;
    case "get_messages":
      respond(command, true, { data: { messages } });
      return;
    case "get_tree": {
      const data = { tree: tree(), leafId };
      const deliver = treeWaiter;
      treeWaiter = undefined;
      deliver?.();
      respond(command, true, { data });
      return;
    }
    case "get_entries":
      respond(command, true, { data: { entries, leafId } });
      return;
    case "set_session_name": {
      sessionName = command.name;
      // Pi appends a session_info entry and moves the leaf to it, as for any entry; a session
      // listing reads it as the name. A lazy file writes nothing before the first message.
      const info = {
        type: "session_info",
        id: `e${String(nextEntry++)}`,
        parentId: leafId,
        timestamp: new Date().toISOString(),
        name: sessionName,
      };
      entries = [...entries, info];
      leafId = info.id;
      if (scenario.lazySessionFile !== true || messages.length > 0)
        persist(`${JSON.stringify(info)}\n`);
      out({ type: "session_info_changed", name: sessionName });
      respond(command);
      return;
    }
    case "prompt":
      promptCount += 1;
      compactedSinceReply = false;
      if (scenario.refusePromptNumber === promptCount) {
        respond(command, false, { error: "injected prompt refusal" });
        return;
      }
      if (command.message.startsWith("/karst-continuation ")) {
        const burst = scenario.automaticStartBurst === true;
        if (burst) process.stdout.cork();
        if (
          scenario.automaticStart === "uncorrelated-refusal" ||
          scenario.automaticStart === "uncorrelated-refusal-then-start"
        )
          respond({ type: "prompt" }, false, { error: "injected id-less refusal" });
        if (
          scenario.automaticStart !== "no-reply" &&
          scenario.automaticStart !== "uncorrelated-refusal"
        )
          void runContinuation(command).finally(() => {
            if (burst) process.stdout.uncork();
          });
        else if (burst) process.stdout.uncork();
        return;
      }
      if (command.message.startsWith("/karst-page-record ")) {
        respond(command, true, { data: { disposition: "handled" } });
        if (scenario.pageRecord !== "no-ack") void runPrompt(command);
        return;
      }
      if (command.message.startsWith("/karst-classifier-record ")) {
        if (scenario.classifierRecord === "exit") {
          process.stdout.write("", () => process.exit(1));
          return;
        }
        // Some Pi releases omit disposition even when the extension command ran successfully.
        respond(
          command,
          true,
          scenario.classifierRecordOmitDisposition
            ? {}
            : {
                data: {
                  disposition: scenario.classifierRecord === "unhandled" ? "accepted" : "handled",
                },
              },
        );
        void runPrompt(command);
        return;
      }
      respond(command);
      if (typeof scenario.exitOnPrompt === "number") {
        process.stdout.write("", () => process.exit(scenario.exitOnPrompt));
        return;
      }
      void runPrompt(command);
      return;
    case "karst_retry": {
      // Karst's own command: refused unless the last request failed or was stopped, else the next
      // turn re-runs it.
      if (
        scenario.refuseKarstRetry === true ||
        !["error", "aborted"].includes(
          messages.findLast((message) => message.role !== "custom")?.stopReason,
        )
      ) {
        respond(command, false, { error: "No failed request to retry" });
        return;
      }
      promptCount += 1;
      // Answered at the re-run's `agent_start`, as Pi does.
      const rerun = () =>
        void runPrompt({ ...command, message: "", retry: true, started: () => respond(command) });
      if (typeof scenario.karstRetryDelayMs !== "number") {
        rerun();
        return;
      }
      aborted = false;
      setTimeout(() => {
        if (!aborted) {
          rerun();
          return;
        }
        out({ type: "agent_start" });
        respond(command);
        out({ type: "agent_end", willRetry: false });
        out({ type: "agent_settled", aborted: true });
      }, scenario.karstRetryDelayMs);
      return;
    }
    case "abort":
      if (!scenario.ignoreAbort) {
        aborted = true;
        inflight?.abort();
      }
      respond(command);
      holdWaiter?.("abort");
      return;
    case "get_available_models":
      respond(command, true, {
        data: {
          models: Array.isArray(scenario.availableModels)
            ? scenario.availableModels
            : scenario.malformedAvailableModels
              ? [{ provider: "fake", name: "Missing id" }]
              : [
                  modelWire({ provider: "fake", id: "fake-model" }, "Fake"),
                  modelWire({ provider: "other", id: "another" }, "Another"),
                ],
        },
      });
      return;
    case "set_model":
      if (
        !(
          Array.isArray(scenario.availableModels)
            ? scenario.availableModels.map((item) => `${item.provider}/${item.id}`)
            : ["fake/fake-model", "other/another"]
        ).includes(`${command.provider}/${command.modelId}`)
      ) {
        respond(command, false, { error: "model unavailable" });
        return;
      }
      model = { provider: command.provider, id: command.modelId };
      respond(command, true, { data: modelWire(model, model.id) });
      return;
    case "get_available_thinking_levels":
      respond(command, true, {
        data: { levels: scenario.availableThinkingLevels ?? ["off", "low", "high"] },
      });
      return;
    case "set_thinking_level":
      thinkingLevel = (scenario.availableThinkingLevels ?? ["off", "low", "high"]).includes(
        command.level,
      )
        ? command.level
        : (scenario.availableThinkingLevels ?? ["off"])[0];
      out({ type: "thinking_level_changed", level: thinkingLevel });
      respond(command);
      return;
    case "steer":
      queue.steering.push(command.message);
      queued.splice(queued.filter((item) => item.steer).length, 0, {
        steer: true,
        message: command.message,
        images: command.images,
      });
      out({ type: "queue_update", ...queue });
      respond(command);
      holdWaiter?.("steer");
      return;
    case "follow_up":
      queue.followUp.push(command.message);
      queued.push({ steer: false, message: command.message, images: command.images });
      out({ type: "queue_update", ...queue });
      respond(command);
      holdWaiter?.("steer");
      return;
    case "compact":
      log({ kind: "compacted" });
      if (scenario.sessionStats) {
        compactedSinceReply = true;
        out({ type: "compaction_start", reason: "manual" });
        out({
          type: "compaction_end",
          reason: "manual",
          result: { summary: "compacted", tokensBefore: 2 },
          aborted: false,
          willRetry: false,
        });
      }
      respond(command, true, {
        data: { summary: "compacted", firstKeptEntryId: leafId, tokensBefore: 2 },
      });
      return;
    case "get_session_stats": {
      if (!scenario.sessionStats) {
        respond(command, false, { error: `unsupported command: ${command.type}` });
        return;
      }
      if (scenario.sessionStatsAnswer === "exit") {
        process.stdout.write("", () => process.exit(1));
        return;
      }
      const contextWindow = model.provider === "other" ? 100_000 : 200_000;
      const tokens = compactedSinceReply ? null : 1000 * messages.length;
      const data = {
        sessionFile,
        sessionId,
        totalMessages: messages.length,
        contextUsage:
          scenario.sessionStatsAnswer === "malformed"
            ? { tokens: -1, contextWindow: "wide", percent: null }
            : {
                tokens,
                contextWindow,
                percent: tokens === null ? null : (tokens / contextWindow) * 100,
              },
      };
      if (typeof scenario.sessionStatsDelayMs === "number")
        setTimeout(() => respond(command, true, { data }), scenario.sessionStatsDelayMs);
      else respond(command, true, { data });
      return;
    }
    case "clear_queue": {
      const previous = queue;
      queue = { steering: [], followUp: [] };
      queued = [];
      out({ type: "queue_update", ...queue });
      respond(command, true, { data: previous });
      return;
    }
    case "get_commands":
      respond(command, true, {
        data: {
          // Karst's extension registers its reserved commands beside a project's own.
          commands: [
            { name: "project-help", description: "Project help", source: "extension" },
            { name: "karst-tree", description: "Navigate", source: "extension" },
            ...["karst-classifier-record", "karst-page-record", "karst-continuation"].map(
              (name) => ({ name, description: "Karst", source: "extension" }),
            ),
          ],
        },
      });
      return;
    case "extension_ui_response":
      waiters.get(command.id)?.(command);
      waiters.delete(command.id);
      return;
    default:
      respond(command, false, { error: `unsupported command: ${command.type}` });
  }
}

let buffered = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffered += chunk;
  for (let lf = buffered.indexOf("\n"); lf !== -1; lf = buffered.indexOf("\n")) {
    const line = buffered.slice(0, lf);
    buffered = buffered.slice(lf + 1);
    if (line.length > 0) handle(JSON.parse(line));
  }
});
// Pi's orderly shutdown: stdin closed.
process.stdin.on("end", () => process.exit(0));
