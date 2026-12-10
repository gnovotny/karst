/**
 * `startScriptedPiResponsesServer(plan)`: a loopback OpenAI Responses `/v1/responses` server that a
 * real Pi uses as its only provider, for the tests' journey of one prompt, one call per request,
 * each checked and emitted as an ordinary `function_call` item; any deviation, and custom/grammar
 * tools, fail the trial. With `chatTitle` it also answers a new chat's title request, beside the
 * plan. The `helm` replay driver's provider is the product's replay route (README.md in this
 * folder, "The helm driver").
 */
import { createServer } from "node:http";
import { once } from "node:events";

import { TOOL_GROUPS } from "../../packages/authoring-surface/src/prompt-fragments.gen.ts";
import {
  functionCallItem,
  messageItem,
  reasoningItem,
  terminalResponse,
} from "../../packages/project-service/src/replay-responses.ts";

// Equals `LOAD_TOOLS_TOOL_NAME` of `packages/authoring-surface/src/tool-groups.ts`; the importing
// tests compare the declared tool list with what the real Pi declares.
const LOAD_TOOLS_TOOL_NAME = "load_tools";

// The tool -> group table `tool-groups.ts` builds (`GROUP_OF`).
const GROUP_OF = new Map(
  TOOL_GROUPS.flatMap((group) => group.tools.map((tool) => [tool, group.id])),
);

class ScriptedPiResponsesError extends Error {
  constructor(message, options) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ScriptedPiResponsesError";
  }
}

function asRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value;
}

function fail(detail) {
  throw new ScriptedPiResponsesError(detail);
}

function pathnameOf(url) {
  if (url === undefined || url.length === 0) return "";
  const parsed = new URL(url, "http://127.0.0.1");
  return parsed.pathname;
}

function inputItems(payload) {
  const input = payload.input;
  if (!Array.isArray(input)) fail("Responses input must be an array");
  return input.map((entry, index) => {
    const record = asRecord(entry);
    if (record === undefined) fail(`Responses input[${index}] is not an object`);
    return record;
  });
}

function userPromptText(items) {
  const texts = [];
  for (const item of items) {
    if (item.role !== "user") continue;
    const content = item.content;
    if (typeof content === "string") {
      texts.push(content);
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      const record = asRecord(part);
      if (record === undefined) continue;
      if (typeof record.text === "string") texts.push(record.text);
    }
  }
  return texts.join("\n");
}

function functionCalls(items) {
  return items.filter((item) => item.type === "function_call");
}

function functionCallOutputs(items) {
  return items.filter((item) => item.type === "function_call_output");
}

function customItems(items) {
  return items.filter(
    (item) =>
      item.type === "custom_tool_call" ||
      item.type === "custom_tool_call_output" ||
      item.type === "custom",
  );
}

function outputText(item) {
  const output = item.output;
  if (typeof output === "string") return output;
  if (!Array.isArray(output)) fail("function_call_output.output is not text");
  return output
    .map((part) => {
      const record = asRecord(part);
      if (record === undefined) return "";
      return typeof record.text === "string" ? record.text : "";
    })
    .join("");
}

/**
 * A tool result as the model reads it: Pi joins the MCP text blocks with newlines, the first being
 * the result as one line of JSON and the rest the read rows and module patches it leaves out.
 */
function parseToolResult(item) {
  const output = outputText(item);
  const end = output.indexOf("\n");
  const json = end === -1 ? output : output.slice(0, end);
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    throw new ScriptedPiResponsesError(
      `function_call_output does not lead with JSON: ${output.slice(0, 240)}`,
      { cause: error },
    );
  }
  const body = asRecord(parsed);
  if (body === undefined) fail("function_call_output JSON is not an object");
  return { body, text: end === -1 ? "" : output.slice(end + 1) };
}

/**
 * The advertised function tools. The provider's hosted web search, which Pi's `openai` route adds
 * under `agent.network: "full"` (`pi-web-search.ts`), runs on the provider and is never called as a
 * function, so it is left out of the roster.
 */
function advertisedTools(payload) {
  const tools = payload.tools;
  if (!Array.isArray(tools) || tools.length === 0)
    fail("Responses tools must be a non-empty array");
  return tools.flatMap((tool, index) => {
    const record = asRecord(tool);
    if (record === undefined) fail(`tools[${index}] is not an object`);
    if (record.type === "web_search") return [];
    if (record.type !== "function") {
      fail(`tools[${index}] type ${JSON.stringify(record.type)} is not an ordinary function tool`);
    }
    const format = asRecord(record.format);
    if (format !== undefined) {
      fail(`tools[${index}] advertised a custom format ${JSON.stringify(format)}`);
    }
    if (typeof record.name !== "string" || record.name.length === 0) {
      fail(`tools[${index}] is missing a function name`);
    }
    return [Object.freeze({ type: "function", name: record.name })];
  });
}

/** What Pi declares at the start for `granted`: a grouped tool waits for `load_tools`. */
function declaredToolNames(granted) {
  const declared = granted.filter((name) => GROUP_OF.get(name) === undefined);
  return declared.length === granted.length ? declared : [...declared, LOAD_TOOLS_TOOL_NAME];
}

/** The tools the replayed conversation's `load_tools` calls activated. */
function loadedToolNames(items) {
  const loads = new Set(
    functionCalls(items)
      .filter((item) => item.name === LOAD_TOOLS_TOOL_NAME)
      .map((item) => item.call_id),
  );
  return functionCallOutputs(items).flatMap((item) => {
    if (!loads.has(item.call_id)) return [];
    try {
      const loaded = asRecord(JSON.parse(outputText(item)))?.loaded;
      return Array.isArray(loaded) ? loaded.filter((name) => typeof name === "string") : [];
    } catch {
      return [];
    }
  });
}

function assertToolRoster(tools, granted, loaded) {
  // Membership only: Pi orders the tools, keeping those already active before newly activated ones.
  const names = tools.map((tool) => tool.name).sort();
  const wanted = [...new Set([...declaredToolNames(granted), ...loaded])].sort();
  if (names.length !== wanted.length || names.some((name, index) => name !== wanted[index])) {
    fail(`advertised function tools ${JSON.stringify(names)} !== ${JSON.stringify(wanted)}`);
  }
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function writeJsonError(response, error) {
  if (response.headersSent) {
    if (!response.writableEnded) {
      response.write(
        `data: ${JSON.stringify({
          type: "error",
          code: "invalid_request",
          message: error.message,
        })}\n\n`,
      );
      response.end();
    }
    return;
  }
  response.writeHead(400, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      error: { message: error.message, type: "invalid_request_error", code: "invalid_request" },
    }),
  );
}

function writeSseHeaders(response) {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
}

function send(response, event) {
  if (response.destroyed || response.writableEnded) return;
  response.write(`data: ${JSON.stringify(event)}\n\n`);
}

/** Streams one output item of `text` kind: a reasoning summary or an assistant message. */
function emitTextItem(response, outputIndex, item, kind, text) {
  send(response, {
    type: "response.output_item.added",
    output_index: outputIndex,
    item: kind === "reasoning" ? { ...item, summary: [] } : { ...item, content: [] },
  });
  send(response, {
    type:
      kind === "reasoning" ? "response.reasoning_summary_text.delta" : "response.output_text.delta",
    output_index: outputIndex,
    ...(kind === "reasoning" ? { summary_index: 0 } : { content_index: 0 }),
    delta: text,
  });
  send(response, { type: "response.output_item.done", output_index: outputIndex, item });
}

/** The response's leading items: thinking, then commentary text, each when the turn has one. */
function emitPreamble(response, requestNumber, thinking, text) {
  const items = [];
  if (thinking !== undefined) {
    const item = reasoningItem(requestNumber, thinking);
    emitTextItem(response, items.length, item, "reasoning", thinking);
    items.push(item);
  }
  if (text !== undefined) {
    const item = messageItem(`msg_commentary_${requestNumber}`, "commentary", text);
    emitTextItem(response, items.length, item, "message", text);
    items.push(item);
  }
  return items;
}

/**
 * Streams one `function_call` item at `outputIndex`: added with empty arguments, each of `deltas`
 * as a `function_call_arguments.delta` after `beforeDelta(index, delta)` settles, then
 * `beforeEnd()`, `function_call_arguments.done` and the item's `done`. Stops sending deltas once the
 * client has gone.
 */
async function emitFunctionCallItem(response, outputIndex, item, deltas, beforeDelta, beforeEnd) {
  send(response, {
    type: "response.output_item.added",
    output_index: outputIndex,
    item: { ...item, arguments: "" },
  });
  for (const [index, delta] of deltas.entries()) {
    if (response.destroyed) break;
    await beforeDelta(index, delta);
    send(response, {
      type: "response.function_call_arguments.delta",
      output_index: outputIndex,
      item_id: item.id,
      delta,
    });
  }
  await beforeEnd();
  send(response, {
    type: "response.function_call_arguments.done",
    output_index: outputIndex,
    item_id: item.id,
    arguments: item.arguments,
  });
  send(response, { type: "response.output_item.done", output_index: outputIndex, item });
}

/** `response.completed` with the response's `output` items, then the stream's end. */
function finishResponse(response, id, output) {
  send(response, { type: "response.completed", response: terminalResponse(id, output) });
  response.end("data: [DONE]\n\n");
}

/** The final answer: `text` as a `final_answer` message after `preamble`'s items. */
function emitFinalAnswer(response, requestNumber, preamble, text) {
  const item = messageItem(`msg_${requestNumber}`, "final_answer", text);
  emitTextItem(response, preamble.length, item, "message", text);
  return [...preamble, item];
}

async function emitFunctionCall(
  response,
  requestNumber,
  turn,
  chunkSize,
  chunkDelayMs,
  beforeArgumentsEnd,
) {
  const { call } = turn;
  const id = `resp_fn_${requestNumber}`;
  const argumentsJson = JSON.stringify(call.arguments);
  const size =
    chunkSize === undefined || chunkSize <= 0 ? Math.max(argumentsJson.length, 1) : chunkSize;
  const deltas = [];
  for (let at = 0; at < argumentsJson.length; at += size)
    deltas.push(argumentsJson.slice(at, at + size));
  const item = functionCallItem(call.id, call.callId, call.name, argumentsJson);
  send(response, { type: "response.created", response: { id } });
  const preamble = emitPreamble(response, requestNumber, turn.thinking, turn.text);
  await emitFunctionCallItem(
    response,
    preamble.length,
    item,
    deltas,
    async (index) => {
      if (index > 0 && chunkDelayMs !== undefined && chunkDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, chunkDelayMs));
      }
    },
    async () => {
      await beforeArgumentsEnd?.(call);
    },
  );
  finishResponse(response, id, [...preamble, item]);
}

function emitAssistantText(response, requestNumber, text, thinking) {
  const id = `resp_text_${requestNumber}`;
  send(response, { type: "response.created", response: { id } });
  const preamble = emitPreamble(response, requestNumber, thinking, undefined);
  finishResponse(response, id, emitFinalAnswer(response, requestNumber, preamble, text));
}

/**
 * Whether `body` is the chat-title request `chatTitle` describes: its model, and its first input
 * item the system or developer message holding exactly `systemPrompt`.
 */
function isChatTitleRequest(body, chatTitle) {
  let payload;
  try {
    payload = asRecord(JSON.parse(body));
  } catch {
    return false;
  }
  if (payload?.model !== chatTitle.model || !Array.isArray(payload.input)) return false;
  const first = asRecord(payload.input[0]);
  if (first === undefined || (first.role !== "system" && first.role !== "developer")) return false;
  const content = first.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((part) => asRecord(part)?.text ?? "").join("")
        : undefined;
  return text === chatTitle.systemPrompt;
}

export async function startScriptedPiResponsesServer(plan, options = {}) {
  if (plan.turns.length === 0)
    throw new ScriptedPiResponsesError("scripted Responses plan has no turns");
  const advertised = [];
  const calls = [];
  let requestIndex = 0;
  let failure;
  let finalTextSent = false;
  let handling = false;
  let titleRequests = 0;

  const recordFailure = (error) => {
    const next = error instanceof Error ? error : new ScriptedPiResponsesError(String(error));
    failure ??= next;
    return next;
  };

  const handle = async (request, response) => {
    if (options.corsOrigin !== undefined) {
      response.setHeader("access-control-allow-origin", options.corsOrigin);
      response.setHeader("access-control-allow-headers", "authorization, content-type");
      response.setHeader("access-control-allow-methods", "POST, OPTIONS");
      response.setHeader("vary", "origin");
      if (request.method === "OPTIONS" && pathnameOf(request.url) === "/v1/responses") {
        response.writeHead(204).end();
        return;
      }
    }
    // A chat-title request runs beside the turn on another model: it is answered outside the plan,
    // its checks and the single-flight rule.
    let body;
    if (
      options.chatTitle !== undefined &&
      request.method === "POST" &&
      pathnameOf(request.url) === "/v1/responses" &&
      (options.bearerToken === undefined ||
        request.headers.authorization === `Bearer ${options.bearerToken}`)
    ) {
      try {
        body = await readBody(request);
      } catch (error) {
        writeJsonError(response, recordFailure(error));
        return;
      }
      if (isChatTitleRequest(body, options.chatTitle)) {
        titleRequests += 1;
        writeSseHeaders(response);
        emitAssistantText(response, `title_${titleRequests}`, options.chatTitle.title);
        return;
      }
    }
    if (handling) {
      writeJsonError(
        response,
        recordFailure(
          new ScriptedPiResponsesError(
            "overlapping /v1/responses request; the scripted provider is single-flight",
          ),
        ),
      );
      return;
    }
    handling = true;
    const requestNumber = requestIndex;
    try {
      if (
        options.bearerToken !== undefined &&
        request.headers.authorization !== `Bearer ${options.bearerToken}`
      ) {
        fail("Responses request carried the wrong bearer token");
      }
      if (request.method !== "POST") {
        fail(
          `expected POST /v1/responses, got ${request.method ?? "missing"} ${request.url ?? ""}`,
        );
      }
      if (pathnameOf(request.url) !== "/v1/responses") {
        fail(`expected path /v1/responses, got ${JSON.stringify(request.url)}`);
      }
      body ??= await readBody(request);
      let payload;
      try {
        const parsed = JSON.parse(body);
        const record = asRecord(parsed);
        if (record === undefined) fail("Responses body is not an object");
        payload = record;
      } catch (error) {
        if (error instanceof ScriptedPiResponsesError) throw error;
        throw new ScriptedPiResponsesError("Responses body is not JSON", { cause: error });
      }
      if (payload.stream !== true) fail("Responses request must set stream: true");
      if (payload.store === true) fail("Responses request enabled store");
      if (payload.model !== plan.model) {
        fail(`Responses model ${JSON.stringify(payload.model)} !== ${JSON.stringify(plan.model)}`);
      }
      if (payload.parallel_tool_calls === true)
        fail("Responses request enabled parallel_tool_calls");
      const items = inputItems(payload);
      plan.onInput?.(items, requestNumber);
      const tools = advertisedTools(payload);
      assertToolRoster(tools, plan.expectedToolNames, loadedToolNames(items));
      // A later request keeps the earlier tools in order; a load only appends.
      if (requestNumber === 0) advertised.push(...tools);
      else if (
        advertised.length === 0 ||
        advertised.some((tool, index) => tool.name !== tools[index]?.name)
      ) {
        fail("later Responses request changed the advertised function-tool roster");
      } else advertised.push(...tools.slice(advertised.length));

      if (customItems(items).length > 0) {
        fail("Responses input contained custom grammar call items");
      }
      const prior = plan.priorCalls ?? 0;
      if (functionCallOutputs(items).length < prior || functionCalls(items).length < prior) {
        fail(`Responses request ${requestNumber} replayed fewer than ${prior} earlier calls`);
      }
      const outputs = functionCallOutputs(items).slice(prior);
      const replayedCalls = functionCalls(items).slice(prior);

      if (requestNumber === 0) {
        if (outputs.length > 0)
          fail("first Responses request already contained function_call_output");
        if (replayedCalls.length > 0)
          fail("first Responses request already contained function_call items");
        if (!userPromptText(items).includes(plan.userPrompt)) {
          fail("first Responses request did not include the scripted user prompt");
        }
        if (finalTextSent || calls.length !== 0)
          fail("scripted provider restarted after completion");
        writeSseHeaders(response);
        await emitFunctionCall(
          response,
          requestNumber,
          plan.turns[0],
          plan.argumentsChunkSize,
          plan.argumentsChunkDelayMs,
          plan.beforeArgumentsEnd,
        );
        requestIndex += 1;
        return;
      }

      const expectedCompleted = Math.min(requestNumber, plan.turns.length);
      if (outputs.length !== expectedCompleted || replayedCalls.length !== expectedCompleted) {
        fail(
          `Responses request ${requestNumber} had ${outputs.length} outputs and ${replayedCalls.length} replayed calls; expected ${expectedCompleted}`,
        );
      }
      for (let index = 0; index < expectedCompleted; index += 1) {
        const turn = plan.turns[index];
        const replayed = replayedCalls[index];
        const output = outputs[index];
        if (replayed.name !== turn.call.name || replayed.call_id !== turn.call.callId) {
          fail(
            `replayed function_call[${index}] was ${JSON.stringify({
              name: replayed.name,
              call_id: replayed.call_id,
            })}`,
          );
        }
        if (output.call_id !== turn.call.callId) {
          fail(
            `function_call_output[${index}] call_id ${JSON.stringify(output.call_id)} !== ${turn.call.callId}`,
          );
        }
      }

      const delivered = userPromptText(items);
      for (const [index, turn] of plan.turns.slice(0, expectedCompleted).entries()) {
        if (turn.steer !== undefined && !delivered.includes(turn.steer)) {
          fail(`Responses request ${requestNumber} lacks the steer after call ${index}`);
        }
      }
      const completedTurn = plan.turns[requestNumber - 1];
      if (completedTurn === undefined) {
        fail(`unexpected extra /v1/responses request after the scripted journey`);
      }
      const output = outputs[requestNumber - 1];
      const { body: result, text } =
        completedTurn.textResult === true
          ? { body: { text: outputText(output) }, text: "" }
          : parseToolResult(output);
      completedTurn.expectResult(result, text);
      calls.push(
        Object.freeze({
          id: completedTurn.call.id,
          callId: completedTurn.call.callId,
          name: completedTurn.call.name,
          arguments: completedTurn.call.arguments,
          result: Object.freeze({ ...result }),
          text,
        }),
      );
      writeSseHeaders(response);
      if (completedTurn.afterResult !== undefined) await completedTurn.afterResult();
      if (requestNumber < plan.turns.length) {
        await emitFunctionCall(
          response,
          requestNumber,
          plan.turns[requestNumber],
          plan.argumentsChunkSize,
          plan.argumentsChunkDelayMs,
          plan.beforeArgumentsEnd,
        );
      } else {
        await plan.beforeFinal?.();
        emitAssistantText(response, requestNumber, plan.finalAssistantText, plan.finalThinking);
        finalTextSent = true;
      }
      requestIndex += 1;
    } catch (error) {
      writeJsonError(response, recordFailure(error));
    } finally {
      handling = false;
    }
  };
  // The handler records its own failures; nothing awaits the request.
  const server = createServer((request, response) => void handle(request, response));

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new ScriptedPiResponsesError("scripted Responses server did not bind TCP");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    get advertisedTools() {
      return advertised;
    },
    get calls() {
      return calls;
    },
    get failure() {
      return failure;
    },
    get titleRequests() {
      return titleRequests;
    },
    assertComplete() {
      if (failure !== undefined) throw failure;
      if (calls.length !== plan.turns.length) {
        throw new ScriptedPiResponsesError(
          `scripted journey completed ${calls.length} of ${plan.turns.length} tool results`,
        );
      }
      if (!finalTextSent) {
        throw new ScriptedPiResponsesError(
          "scripted journey never emitted the final assistant text",
        );
      }
    },
    async close() {
      server.close();
      await once(server, "close");
    },
  };
}
