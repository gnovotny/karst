// `karst_retry`, Karst's own command in its copy of Pi's RPC loop (`pi-rpc-mode.js`), over a real
// Pi session on pi-ai's own `openai-completions` and `anthropic-messages` request code against a
// local server: the first request fails with a Karst key's limit, the retried one answers. An
// inline extension stands in for Karst's: `before_agent_start` adds to the system prompt, and each
// settle appends a hidden `karst-turn-end` record. The retried request is the failed one, byte for
// byte (same system prompt, same messages, no new user turn); a stopped request re-runs the same,
// or continues after a stopped tool's result; the command refuses when the last request neither
// failed nor stopped, or a message other than a custom one follows it.

import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";

import { HELM_KARST_RETRY_CUSTOM_TYPE, HELM_RETRY_CUSTOM_TYPE } from "@karst/chat/protocol";
import {
  KARST_PERSON_RETRY_CUSTOM_TYPE,
  KARST_RETRY_CUSTOM_TYPE,
  runRpcMode,
} from "../src/pi-rpc-mode.js";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

interface Line {
  readonly type: string;
  readonly id?: string;
  readonly command?: string;
  readonly success?: boolean;
  readonly error?: string;
  readonly message?: { readonly role: string; readonly stopReason?: string };
}

type Api = "openai-completions" | "anthropic-messages";

const EXHAUSTED = JSON.stringify({
  error: {
    code: 403,
    message: "Key limit exceeded (total limit). …",
    metadata: { limit_source: "openrouter_key_limit", scope: "key_limit" },
  },
});

/** A successful streamed answer in `api`'s wire format. */
function answer(api: Api): string {
  const events: [string | undefined, unknown][] =
    api === "openai-completions"
      ? [
          [
            undefined,
            {
              id: "c",
              object: "chat.completion.chunk",
              created: 1,
              model: "m",
              choices: [
                {
                  index: 0,
                  delta: { role: "assistant", content: "answered" },
                  finish_reason: null,
                },
              ],
            },
          ],
          [
            undefined,
            {
              id: "c",
              object: "chat.completion.chunk",
              created: 1,
              model: "m",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
            },
          ],
        ]
      : [
          [
            "message_start",
            {
              type: "message_start",
              message: {
                id: "msg",
                type: "message",
                role: "assistant",
                model: "m",
                content: [],
                stop_reason: null,
                usage: { input_tokens: 1, output_tokens: 0 },
              },
            },
          ],
          [
            "content_block_start",
            { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          ],
          [
            "content_block_delta",
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: "answered" },
            },
          ],
          ["content_block_stop", { type: "content_block_stop", index: 0 }],
          [
            "message_delta",
            {
              type: "message_delta",
              delta: { stop_reason: "end_turn" },
              usage: { output_tokens: 1 },
            },
          ],
          ["message_stop", { type: "message_stop" }],
        ];
  return (
    events
      .map(
        ([event, data]) =>
          `${event === undefined ? "" : `event: ${event}\n`}data: ${JSON.stringify(data)}\n\n`,
      )
      .join("") + (api === "openai-completions" ? "data: [DONE]\n\n" : "")
  );
}

/**
 * How a local model server answers its `index`-th request (from 0); false leaves it to the default:
 * the first fails with a key limit, later ones answer.
 */
type Responder = (index: number, response: ServerResponse) => boolean;

/** A local model server: the first request fails with a key limit, later ones answer. */
async function modelServer(api: Api, responder?: Responder) {
  const bodies: Record<string, unknown>[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      bodies.push(JSON.parse(body) as Record<string, unknown>);
      if (responder?.(bodies.length - 1, response) === true) return;
      if (bodies.length === 1) {
        response.writeHead(403, { "content-type": "application/json" });
        response.end(EXHAUSTED);
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(answer(api));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { bodies, port: (server.address() as AddressInfo).port };
}

/** A tool for a model's tool call: it runs until the run is aborted. */
const waitTool = {
  name: "wait",
  label: "Wait",
  description: "Waits.",
  parameters: { type: "object", properties: {} },
  execute: (_id: string, _params: unknown, signal: AbortSignal | undefined) =>
    new Promise((_resolve, reject) =>
      signal?.addEventListener("abort", () => reject(new Error("stopped while waiting"))),
    ),
};

async function rpcLoop(
  api: Api,
  options: { readonly responder?: Responder; readonly waitTool?: true } = {},
) {
  const cwd = await mkdtemp(join(tmpdir(), "karst-rpc-retry-"));
  cleanup.push(() => rm(cwd, { recursive: true, force: true }));
  const { bodies, port } = await modelServer(api, options.responder);
  const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: cwd,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    noPromptTemplates: true,
    noContextFiles: true,
    systemPrompt: "Base prompt",
    extensionFactories: [
      (pi) => {
        // As Karst's extension: a system prompt addition per run and a hidden record per settle.
        pi.on("before_agent_start", (event) => ({
          systemPrompt: `${event.systemPrompt}\nADDED BY THE EXTENSION`,
        }));
        if (options.waitTool === true) pi.registerTool(waitTool as never);
        pi.on("agent_settled", () => {
          pi.sendMessage(
            { customType: "karst-turn-end", content: [], display: false, details: {} },
            { triggerTurn: false },
          );
        });
      },
    ],
  });
  await loader.reload();
  const modelRuntime = await ModelRuntime.create({
    authPath: join(cwd, "auth.json"),
    modelsPath: join(cwd, "models.json"),
    modelsStorePath: join(cwd, "models-store.json"),
    refreshOnCreate: false,
  });
  modelRuntime.registerProvider("karst", {
    baseUrl: `http://127.0.0.1:${String(port)}/api/v1`,
    apiKey: "sk-or-v1-fixture",
    api,
    models: [
      {
        id: "m",
        name: "m",
        api,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        reasoning: false,
        contextWindow: 100_000,
        maxTokens: 1_000,
      },
    ],
  });
  const { session } = await createAgentSession({
    cwd,
    agentDir: cwd,
    settingsManager,
    modelRuntime,
    resourceLoader: loader,
    sessionManager: SessionManager.inMemory(cwd),
    model: modelRuntime.getModel("karst", "m")!,
    noTools: options.waitTool === true ? "builtin" : "all",
  });
  const input = new PassThrough();
  const lines: Line[] = [];
  const terminate = new AbortController();
  cleanup.push(() => {
    terminate.abort();
    session.dispose();
  });
  void runRpcMode(
    { session, setRebindSession: () => undefined, dispose: async () => undefined } as never,
    {
      input,
      output: (line: string) => lines.push(JSON.parse(line) as Line),
      end: () => undefined,
      terminate: terminate.signal,
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  const settles = () => lines.filter((line) => line.type === "agent_settled").length;
  return {
    session,
    lines,
    bodies,
    /** Sends `command`; resolves with its reply once `runs` more runs settled. */
    async send(command: Record<string, unknown>, runs: number): Promise<Line> {
      const before = settles();
      input.write(`${JSON.stringify(command)}\n`);
      for (let wait = 0; wait < 500; wait += 1) {
        const reply = lines.find((line) => line.type === "response" && line.id === command.id);
        // The settle's hidden record lands after the settle event.
        if (reply !== undefined && settles() >= before + runs) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return reply;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`no reply to ${String(command.id)}`);
    },
  };
}

describe.each(["openai-completions", "anthropic-messages"] as const)("karst_retry on %s", (api) => {
  it("re-runs the failed request as it was, with the run's system prompt and no new user turn", async () => {
    const loop = await rpcLoop(api);
    await loop.send({ id: "p", type: "prompt", message: "hello" }, 1);
    const roles = () => loop.session.state.messages.map((message) => message.role);
    // The failed reply, then the extension's hidden record.
    expect(roles().slice(-2)).toEqual(["assistant", "custom"]);

    const reply = await loop.send({ id: "r", type: "karst_retry" }, 1);
    expect(reply).toMatchObject({ command: "karst_retry", success: true });
    expect(loop.bodies).toHaveLength(2);
    // Byte for byte the same request: the system prompt keeps the extension's addition.
    expect(loop.bodies[1]).toEqual(loop.bodies[0]);
    expect(JSON.stringify(loop.bodies[1])).toContain("ADDED BY THE EXTENSION");
    const retried = loop.lines.slice(
      loop.lines.findIndex((line) => line.type === "agent_settled") + 1,
    );
    expect(retried.filter((line) => line.type === "agent_start")).toHaveLength(1);
    expect(
      retried.filter((line) => line.type === "message_start" && line.message?.role === "user"),
    ).toEqual([]);
    // The answer replaces the failure in model context; raw history keeps both.
    expect(roles().filter((role) => role !== "custom" && role !== "system")).toEqual([
      "user",
      "assistant",
    ]);
    expect(loop.session.state.messages.filter((m) => m.role === "assistant").at(-1)).toMatchObject({
      stopReason: "stop",
    });
    const entries = loop.session.sessionManager.getEntries();
    expect(
      entries.filter((entry) => entry.type === "message" && entry.message.role === "user"),
    ).toHaveLength(1);
    expect(
      entries.filter((entry) => entry.type === "message" && entry.message.role === "assistant"),
    ).toHaveLength(2);
    expect(
      entries.filter(
        (entry) => entry.type === "custom_message" && entry.customType === KARST_RETRY_CUSTOM_TYPE,
      ),
    ).toEqual([expect.objectContaining({ display: false, content: [] })]);
    // The transcript reads the record by this name (it renders nothing and marks the re-run).
    expect(KARST_RETRY_CUSTOM_TYPE).toBe(HELM_KARST_RETRY_CUSTOM_TYPE);
  });
});

describe("karst_retry by a person", () => {
  it("re-runs the failed request under the person's record, not the key retry's", async () => {
    const loop = await rpcLoop("openai-completions");
    await loop.send({ id: "p", type: "prompt", message: "hello" }, 1);
    const reply = await loop.send({ id: "r", type: "karst_retry", by: "person" }, 1);
    expect(reply).toMatchObject({ command: "karst_retry", success: true });
    expect(loop.bodies[1]).toEqual(loop.bodies[0]);
    const records = loop.session.sessionManager
      .getEntries()
      .flatMap((entry) => (entry.type === "custom_message" ? [entry.customType] : []));
    expect(records.filter((type) => type !== "karst-turn-end")).toEqual([
      KARST_PERSON_RETRY_CUSTOM_TYPE,
    ]);
    expect(KARST_PERSON_RETRY_CUSTOM_TYPE).toBe(HELM_RETRY_CUSTOM_TYPE);
  });
  it("get_messages keeps the failed reply a retry dropped from context, where it was", async () => {
    const loop = await rpcLoop("openai-completions");
    await loop.send({ id: "p", type: "prompt", message: "hello" }, 1);
    await loop.send({ id: "r", type: "karst_retry", by: "person" }, 1);
    const reply = (await loop.send({ id: "m", type: "get_messages" }, 0)) as Line & {
      readonly data: {
        readonly messages: readonly {
          readonly role: string;
          readonly stopReason?: string;
          readonly customType?: string;
        }[];
      };
    };
    // As the live page saw them: the transcript's notes need the failure before its record.
    expect(
      reply.data.messages
        .filter((message) => message.role !== "system" && message.customType !== "karst-turn-end")
        .map((message) => message.stopReason ?? message.customType ?? message.role),
    ).toEqual(["user", "error", KARST_PERSON_RETRY_CUSTOM_TYPE, "stop"]);
    // The model's context leaves it out.
    expect(loop.session.state.messages.filter((message) => message.role === "assistant")).toEqual([
      expect.objectContaining({ stopReason: "stop" }),
    ]);
  });
  it("get_messages leaves out an attempt Pi's own retry dropped before the failure a person retried", async () => {
    const loop = await rpcLoop("openai-completions", {
      // Two failures (Pi's attempt, then its retry), then the person's re-run answers.
      responder: (index, response) => {
        if (index > 0) return false;
        response.writeHead(403, { "content-type": "application/json" });
        response.end(EXHAUSTED);
        return true;
      },
    });
    await loop.send({ id: "p", type: "prompt", message: "hello" }, 1);
    // As Pi's own retry leaves it: the first attempt out of context, a second failed reply after it.
    const branch = loop.session.sessionManager.getBranch();
    const first = branch.filter((entry) => entry.type === "message").at(-1)!;
    loop.session.sessionManager.appendContextEdit(first.id, null);
    loop.session.sessionManager.appendMessage({
      ...(first as { message: object }).message,
      timestamp: 2,
    } as never);
    loop.session.refreshContext();
    await loop.send({ id: "r", type: "karst_retry", by: "person" }, 1);
    const reply = (await loop.send({ id: "m", type: "get_messages" }, 0)) as Line & {
      readonly data: {
        readonly messages: readonly {
          readonly role: string;
          readonly stopReason?: string;
          readonly customType?: string;
          readonly timestamp?: number;
        }[];
      };
    };
    const shown = reply.data.messages.filter(
      (message) => message.role !== "system" && message.customType !== "karst-turn-end",
    );
    expect(
      shown.map((message) => message.stopReason ?? message.customType ?? message.role),
    ).toEqual(["user", "error", KARST_PERSON_RETRY_CUSTOM_TYPE, "stop"]);
    expect(shown[1]).toMatchObject({ timestamp: 2 });
  });
  it("re-runs a failure already out of model context, as a re-run that never replied leaves it", async () => {
    const loop = await rpcLoop("openai-completions");
    await loop.send({ id: "p", type: "prompt", message: "hello" }, 1);
    // A retry dropped the failed reply from context and wrote its record, then Pi exited.
    const failed = loop.session.sessionManager
      .getBranch()
      .filter((entry) => entry.type === "message")
      .at(-1)!;
    loop.session.sessionManager.appendContextEdit(failed.id, null);
    loop.session.sessionManager.appendCustomMessageEntry(KARST_PERSON_RETRY_CUSTOM_TYPE, [], false);
    loop.session.refreshContext();
    const reply = await loop.send({ id: "r", type: "karst_retry", by: "person" }, 1);
    expect(reply).toMatchObject({ command: "karst_retry", success: true });
    expect(loop.bodies[1]).toEqual(loop.bodies[0]);
  });
});

/** An `openai-completions` stream chunk. */
const chunk = (delta: Record<string, unknown>, finish: string | null = null): string =>
  `data: ${JSON.stringify({
    id: "c",
    object: "chat.completion.chunk",
    created: 1,
    model: "m",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;

describe("karst_retry after a Stop", () => {
  const until = async (what: string, check: () => boolean): Promise<void> => {
    for (let wait = 0; wait < 500; wait += 1) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`no ${what}`);
  };
  const lastAssistant = (loop: Awaited<ReturnType<typeof rpcLoop>>) =>
    loop.session.state.messages.filter((message) => message.role === "assistant").at(-1);

  it("re-runs a request stopped while the model wrote, without its partial reply", async () => {
    const loop = await rpcLoop("openai-completions", {
      // The first answer starts and never ends; later ones answer.
      responder: (index, response) => {
        if (index !== 0) return false;
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(chunk({ role: "assistant", content: "partial" }));
        return true;
      },
    });
    const prompted = loop.send({ id: "p", type: "prompt", message: "hello" }, 1);
    await until("partial text", () => JSON.stringify(loop.lines).includes("partial"));
    await loop.send({ id: "a", type: "abort" }, 0);
    await prompted;
    expect(lastAssistant(loop)).toMatchObject({ stopReason: "aborted" });
    const reply = await loop.send({ id: "r", type: "karst_retry", by: "person" }, 1);
    expect(reply).toMatchObject({ command: "karst_retry", success: true });
    expect(loop.bodies[1]).toEqual(loop.bodies[0]);
    expect(lastAssistant(loop)).toMatchObject({ stopReason: "stop" });
    // A reload still shows the stopped reply before the Continue's record.
    const shown = (await loop.send({ id: "m", type: "get_messages" }, 0)) as Line & {
      readonly data: { readonly messages: readonly { readonly stopReason?: string }[] };
    };
    expect(
      shown.data.messages.flatMap((message) =>
        message.stopReason === undefined ? [] : [message.stopReason],
      ),
    ).toEqual(["aborted", "stop"]);
  });

  it("continues a turn stopped while a tool ran, the tool's aborted result kept", async () => {
    const loop = await rpcLoop("openai-completions", {
      waitTool: true,
      // The first answer calls the waiting tool; later ones answer.
      responder: (index, response) => {
        if (index !== 0) return false;
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(
          chunk({
            role: "assistant",
            tool_calls: [
              { index: 0, id: "t1", type: "function", function: { name: "wait", arguments: "{}" } },
            ],
          }) +
            chunk({}, "tool_calls") +
            "data: [DONE]\n\n",
        );
        return true;
      },
    });
    const prompted = loop.send({ id: "p", type: "prompt", message: "hello" }, 1);
    await until("the tool's start", () =>
      loop.lines.some((line) => line.type === "tool_execution_start"),
    );
    await loop.send({ id: "a", type: "abort" }, 0);
    await prompted;
    // Pi ends the stopped run with an aborted reply after the tool's result.
    expect(lastAssistant(loop)).toMatchObject({ stopReason: "aborted" });
    const reply = await loop.send({ id: "r", type: "karst_retry", by: "person" }, 1);
    expect(reply).toMatchObject({ command: "karst_retry", success: true });
    // The continued request carries the tool call and its result, and no new user turn.
    const messages = (loop.bodies.at(-1) as { messages: { role: string }[] }).messages;
    expect(messages.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
    ]);
    expect(lastAssistant(loop)).toMatchObject({ stopReason: "stop" });
  });
});

describe("karst_retry refusals", () => {
  it("refuses when the last request did not fail, and sends nothing", async () => {
    const loop = await rpcLoop("openai-completions");
    await loop.send({ id: "p", type: "prompt", message: "hello" }, 1);
    await loop.send({ id: "r1", type: "karst_retry" }, 1);
    // Now the last request answered.
    const reply = await loop.send({ id: "r2", type: "karst_retry" }, 0);
    expect(reply).toMatchObject({
      command: "karst_retry",
      success: false,
      error: "No failed request to retry",
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(loop.bodies).toHaveLength(2);
  });

  it("refuses when a message other than a custom one follows the failure", async () => {
    const loop = await rpcLoop("openai-completions");
    await loop.send({ id: "p", type: "prompt", message: "hello" }, 1);
    // A user message after the failure, as a steer delivered later would leave it.
    loop.session.sessionManager.appendMessage({
      role: "user",
      content: [{ type: "text", text: "later" }],
      timestamp: Date.now(),
    });
    loop.session.refreshContext();
    const reply = await loop.send({ id: "r", type: "karst_retry" }, 0);
    expect(reply).toMatchObject({ command: "karst_retry", success: false });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(loop.bodies).toHaveLength(1);
  });
});
