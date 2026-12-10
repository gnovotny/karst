/**
 * `karst-replay` in both hosts: on every karstbox launch (the model bridge's route) and offered
 * there while the replay slot serves a replay; natively only for a start that found the replay
 * file (its own listener, every conversation's session options and Settings' runtime); admitted by
 * karstbox's policy, never counted as a login,
 * and a conversation on it that switches to another provider's model builds that model's request
 * (D8: the offline proof `trace-pi/prove.mjs`, pinned).
 */
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";
import { KARST_REPLAY_MODEL_ID, KARST_REPLAY_PROVIDER_ID } from "@karst/chat/replay";
import { afterEach, describe, expect, it } from "vitest";

import { buildProviderCommand, PINNED_PI_PREFLIGHT } from "../src/agent-provider-command.js";
import {
  createBrowserHelmLaunch,
  karstboxProviderPolicy,
  karstboxProviderPolicyWithoutNodeEgress,
  startReplayListener,
} from "../src/browser-helm-launch.js";
import { piAgentDirectoryPaths } from "../src/classifier-stores.js";
import {
  createHelmConfiguration,
  helmConfigurationPaths,
  policyAdmitsModel,
} from "../src/helm-configuration.js";
import { registerWithoutRefresh } from "../src/karst-provider-config.js";
import { createPiModelRuntime } from "../src/pi-service-operations.js";
import { importPiLibrary } from "../src/pi-library.js";
import { providerLoginRequired } from "../src/provider-default-model.js";
import { replayToolsExtension, type ReplayCallMeta } from "../src/replay-tools.js";
import { REPLAY_API_KEY, replayProviderExtension } from "../src/replay-provider.js";
import { STOPPED_TEXT, type ReplayFile } from "../src/replay-responses.js";
import {
  REPLAY_FILE_PATH,
  createProjectReplaySlot,
  openProjectReplay,
} from "../src/replay-route.js";
import { inProcessPiService } from "./helpers/in-process-pi-service.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function directory(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

const SCENARIO = {
  source: { model: "openai/gpt-6.1-terra" },
  start: { starter: "empty" },
  turns: [
    {
      prompt: "build a tracker",
      messages: [
        {
          reasoning: "think first",
          text: "looking around",
          calls: [
            { id: "t1.s1", tool: "get_guidance", arguments: { topic: "data" } },
            { id: "t1.s2", tool: "source_read", arguments: { selections: [{ path: "src/a.ts" }] } },
          ],
        },
        { reasoning: "now write", calls: [{ id: "t1.s3", tool: "source_edit", arguments: {} }] },
        { reasoning: "wrap up", text: "done one" },
      ],
    },
  ],
};

const REPLAY = {
  scenario: SCENARIO,
  options: { onDivergence: "continue", chunkBytes: 64 },
} as unknown as ReplayFile;

/** A project with the replay file, or without one. */
async function project(withReplay: boolean): Promise<string> {
  const root = await directory("karst-replay-project-");
  if (withReplay) {
    await mkdir(join(root, ".karst/state"), { recursive: true });
    await writeFile(join(root, REPLAY_FILE_PATH), JSON.stringify(REPLAY));
  }
  return root;
}

/** An empty Pi profile: no credential, no models.json. */
async function agentDirectory() {
  return piAgentDirectoryPaths(await directory("karst-replay-agent-"));
}

const replayModel = (runtime: ModelRuntime) =>
  runtime.getModel(KARST_REPLAY_PROVIDER_ID, KARST_REPLAY_MODEL_ID);

describe("karst-replay's registration", () => {
  it("is on every karstbox launch, and offered while its slot serves a replay", async () => {
    for (const withReplay of [false, true]) {
      const root = await project(withReplay);
      const slot = createProjectReplaySlot(root, await openProjectReplay(root));
      cleanups.push(() => slot.close());
      const launched = await createBrowserHelmLaunch({} as BrowserRuntimeProfile, {
        port: 0,
        agentDirectory: await directory("karst-replay-profile-"),
        replay: slot,
      });
      cleanups.push(() => launched.close());
      expect(launched.launch.replayBaseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/p\/replay$/u);
      expect(launched.launch.replayServed?.()).toBe(withReplay);
      if (!withReplay) {
        await slot.load(REPLAY);
        expect(launched.launch.replayServed?.()).toBe(true);
      }
    }
  });

  it("is in Settings' model list while the slot serves a replay, from the next read on", async () => {
    const root = await directory("karst-replay-slot-settings-");
    const slot = createProjectReplaySlot(root, undefined);
    cleanups.push(() => slot.close());
    const configuration = createHelmConfiguration({
      projectRoot: root,
      env: { HOME: join(root, "home") },
      policy: karstboxProviderPolicy,
      replayBaseUrl: "http://127.0.0.1:47821/p/replay",
      replayServed: () => slot.current() !== undefined,
      piService: inProcessPiService,
    });
    const listed = async () =>
      (await configuration.observe()).models.some(
        (model) =>
          model.provider === KARST_REPLAY_PROVIDER_ID && model.id === KARST_REPLAY_MODEL_ID,
      );
    expect(await listed()).toBe(false);
    await slot.load(REPLAY);
    expect(await listed()).toBe(true);
  });

  it("is in a native start's listener, its sessions and Settings exactly while the file exists", async () => {
    // A native start opens a listener only for a replay file (`compose-serving.ts`).
    expect(await openProjectReplay(await project(false))).toBeUndefined();
    const root = await project(true);
    const replay = await openProjectReplay(root);
    const listener = await startReplayListener(createProjectReplaySlot(root, replay), {
      log: () => undefined,
    });
    cleanups.push(() => listener.close());

    // A conversation's session options carry the route only when the launch has one.
    const command = (piReplayBaseUrl?: string) =>
      buildProviderCommand({
        selection: { harness: "pi", model: "karst-replay/replay", reasoning: "low" },
        preflight: PINNED_PI_PREFLIGHT,
        rpc: true,
        workspace: "/project",
        systemPromptPath: "/project/.karst/prompt.md",
        mcpConfigPath: "/project/.karst/mcp.json",
        tools: [
          { name: "source_read", description: "Reads source.", inputSchema: { type: "object" } },
        ],
        piExtensionPath: "/karst/extension.js",
        ...(piReplayBaseUrl === undefined ? {} : { piReplayBaseUrl }),
      }).piRpcSession;
    expect(command()).not.toHaveProperty("replayBaseUrl");
    expect(command(listener.baseUrl)?.replayBaseUrl).toBe(listener.baseUrl);

    // The Pi Worker's session runtime takes the provider from the extension factory.
    const pi = await importPiLibrary();
    const paths = await agentDirectory();
    const session = await pi.ModelRuntime.create({
      authPath: paths.authPath,
      modelsPath: null,
      refreshOnCreate: false,
      allowModelNetwork: false,
    });
    expect(replayModel(session)).toBeUndefined();
    await replayProviderExtension(listener.baseUrl)({
      registerProvider: (id: string, config: Parameters<ModelRuntime["registerProvider"]>[1]) =>
        registerWithoutRefresh(session, id, config),
    } as never);
    expect(replayModel(session)).toMatchObject({
      api: "openai-responses",
      baseUrl: listener.baseUrl,
    });
    expect(await session.checkAuth(KARST_REPLAY_PROVIDER_ID)).toBeDefined();

    // Settings' runtime, with and without the route.
    expect(replayModel(await createPiModelRuntime(paths))).toBeUndefined();
    expect(replayModel(await createPiModelRuntime(paths, false, listener.baseUrl))).toMatchObject({
      baseUrl: listener.baseUrl,
    });
  });

  it("is admitted by karstbox's policy, and alone leaves the login required", async () => {
    const model = {
      provider: KARST_REPLAY_PROVIDER_ID,
      id: KARST_REPLAY_MODEL_ID,
      api: "openai-responses",
    };
    expect(policyAdmitsModel(karstboxProviderPolicy, model)).toBe(true);
    expect(policyAdmitsModel(karstboxProviderPolicyWithoutNodeEgress, model)).toBe(true);
    const root = await directory("karst-replay-settings-");
    const env = { HOME: join(root, "home") };
    for (const policy of [undefined, karstboxProviderPolicy]) {
      const observed = await createHelmConfiguration({
        projectRoot: root,
        env,
        replayBaseUrl: "http://127.0.0.1:47821/p/replay",
        piService: inProcessPiService,
        ...(policy === undefined ? {} : { policy }),
      }).observe();
      expect(observed.models).toContainEqual(
        expect.objectContaining({ provider: KARST_REPLAY_PROVIDER_ID, id: KARST_REPLAY_MODEL_ID }),
      );
      // No provider row: the connect tabs still show, and no default is taken from it.
      expect(observed.providers.map(({ id }) => id)).not.toContain(KARST_REPLAY_PROVIDER_ID);
      expect(providerLoginRequired(observed)).toBe(true);
    }
  });

  it("is never saved as Settings' default model", async () => {
    const root = await directory("karst-replay-defaults-");
    const env = { HOME: join(root, "home") };
    const paths = helmConfigurationPaths(root, env);
    for (const policy of [undefined, karstboxProviderPolicy]) {
      const config = createHelmConfiguration({
        projectRoot: root,
        env,
        replayBaseUrl: "http://127.0.0.1:47821/p/replay",
        piService: inProcessPiService,
        ...(policy === undefined ? {} : { policy }),
      });
      await expect(
        config.saveDefaults({ provider: KARST_REPLAY_PROVIDER_ID, modelId: KARST_REPLAY_MODEL_ID }),
      ).rejects.toMatchObject({ code: "invalid-input" });
      // Nothing was written: Pi's settings keep no default.
      await expect(readFile(join(paths.agentDir, "settings.json"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    }
  });
});

// pi-ai is Pi's own dependency, not the service's.
const PI_AI = join(
  dirname(
    realpathSync(
      join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), ".."),
    ),
  ),
  "pi-ai/dist",
);

type PiModel = NonNullable<ReturnType<ModelRuntime["getModel"]>>;
interface PiMessage {
  readonly role: string;
  readonly stopReason?: string;
  readonly content: unknown;
  readonly [key: string]: unknown;
}
interface PiStream extends AsyncIterable<{ readonly type: string }> {
  result(): Promise<PiMessage & { readonly errorMessage?: string }>;
}
type PiApi = {
  stream(model: PiModel, context: unknown, options: Record<string, unknown>): PiStream;
};
const api = async (name: string) =>
  (await import(pathToFileURL(join(PI_AI, "api", `${name}.js`)).href)) as PiApi;

class Captured extends Error {}

describe("a conversation on karst-replay", () => {
  it("switches to another provider's model and builds its request", async () => {
    const root = await project(true);
    const replay = await openProjectReplay(root);
    const listener = await startReplayListener(createProjectReplaySlot(root, replay), {
      log: () => undefined,
    });
    cleanups.push(() => listener.close());
    const runtime = await createPiModelRuntime(await agentDirectory(), false, listener.baseUrl);
    const model = replayModel(runtime)!;

    // The recorded turn through pi-ai's own Responses client, results fed back as Pi does.
    const tools = ["get_guidance", "source_read", "source_edit"].map((name) => ({
      name,
      description: name,
      parameters: { type: "object", properties: {}, additionalProperties: true },
    }));
    const messages: PiMessage[] = [{ role: "user", content: "build a tracker", timestamp: 1 }];
    const responses = await api("openai-responses");
    for (let request = 0; request < 5; request++) {
      const stream = responses.stream(
        model,
        { systemPrompt: "sys", messages, tools },
        { apiKey: REPLAY_API_KEY, sessionId: "conversation-a" },
      );
      for await (const _event of stream);
      const message = await stream.result();
      expect(message.errorMessage).toBeUndefined();
      messages.push(message);
      if (message.stopReason !== "toolUse") break;
      for (const block of message.content as { type: string; id: string; name: string }[])
        if (block.type === "toolCall")
          messages.push({
            role: "toolResult",
            toolCallId: block.id,
            toolName: block.name,
            content: [{ type: "text", text: "ok" }],
            isError: false,
            timestamp: 2,
          });
    }
    const assistant = messages.filter((message) => message.role === "assistant");
    expect(assistant.map((message) => message.stopReason)).toEqual(["toolUse", "toolUse", "stop"]);
    expect(assistant.every((message) => message.provider === KARST_REPLAY_PROVIDER_ID)).toBe(true);
    messages.push({ role: "user", content: "now add a due date", timestamp: 3 });

    // Each target's request, captured before it is sent.
    const pick = (label: string, test: (candidate: PiModel) => boolean): [string, PiModel] => {
      const found = runtime.getModels().find(test);
      if (found === undefined) throw new Error(`no ${label} model`);
      return [label, found];
    };
    const targets = [
      pick(
        "anthropic",
        (m) => m.provider === "anthropic" && m.api === "anthropic-messages" && m.reasoning,
      ),
      pick("openai", (m) => m.provider === "openai" && m.api === "openai-responses" && m.reasoning),
      pick("openai-codex", (m) => m.provider === "openai-codex" && m.reasoning),
      pick(
        "openrouter completions",
        (m) => m.provider === "openrouter" && m.api === "openai-completions",
      ),
      pick(
        "openrouter anthropic",
        (m) => m.provider === "openrouter" && m.api === "anthropic-messages",
      ),
      pick("karst completions", (m) => m.provider === "karst" && m.api === "openai-completions"),
      pick("karst anthropic", (m) => m.provider === "karst" && m.api === "anthropic-messages"),
    ];
    // A Sign in with ChatGPT token's shape: Codex reads its account id from it.
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const codexToken = `${part({ alg: "none" })}.${part({
      "https://api.openai.com/auth": { chatgpt_account_id: "account" },
    })}.x`;
    for (const [label, target] of targets) {
      let payload: unknown;
      const stream = (await api(target.api)).stream(
        // Never leaves the machine: the request is captured before it is sent.
        { ...target, baseUrl: "http://127.0.0.1:9" },
        { systemPrompt: "sys", messages, tools },
        {
          apiKey: target.provider === "openai-codex" ? codexToken : "sk-none",
          onPayload: (built: unknown) => {
            payload = built;
            throw new Captured("captured");
          },
        },
      );
      await stream.result();
      expect(payload, label).toBeDefined();
      const sent = JSON.stringify(payload);
      // The replayed history is there: the turn's text and its calls.
      expect(sent, label).toContain("done one");
      expect(sent, label).toContain("now add a due date");
      expect(sent, label).toMatch(/get_guidance/u);
      // The other model's reasoning is dropped.
      for (const reasoning of ["think first", "now write", "wrap up"])
        expect(sent, `${label}: ${reasoning}`).not.toContain(reasoning);
      // Every call id the target receives is in its charset.
      const ids = [...sent.matchAll(/"(?:id|tool_use_id|tool_call_id|call_id)":"([^"]*)"/gu)]
        .map((match) => match[1]!)
        .filter((id) => /call_t|fc_/u.test(id));
      expect(ids.length, label).toBeGreaterThan(0);
      for (const id of ids) expect(id, label).toMatch(/^[a-zA-Z0-9_-]{1,64}$/u);
    }
  });

  it("names its conversation on each request: Pi's session id binds the replay to it", async () => {
    const root = await project(true);
    const replay = await openProjectReplay(root);
    const listener = await startReplayListener(createProjectReplaySlot(root, replay), {
      log: () => undefined,
    });
    cleanups.push(() => listener.close());
    const runtime = await createPiModelRuntime(await agentDirectory(), false, listener.baseUrl);
    const model = replayModel(runtime)!;
    const responses = await api("openai-responses");
    // Pi passes its session id (the conversation's, `--session-id`) on every request.
    const answer = async (sessionId: string) => {
      const stream = responses.stream(
        model,
        {
          systemPrompt: "sys",
          messages: [{ role: "user", content: "build a tracker", timestamp: 1 }],
        },
        { apiKey: REPLAY_API_KEY, sessionId },
      );
      for await (const _event of stream);
      return stream.result();
    };
    expect((await answer("conversation-a")).stopReason).toBe("toolUse");
    expect("replay" in replay! && replay.replay.view().state.conversation).toBe("conversation-a");
    expect(JSON.stringify((await answer("conversation-b")).content)).toContain(STOPPED_TEXT);
  });
});

describe("a replay's photo and row calls", () => {
  const found = { revision: 1, outcome: "ok", photos: [{ id: "p1" }], diagnostics: [] };
  const IDS = ["713c0d3d-7516-8f92-9839-4f02682160e5"];
  const STEPS = [{ kind: "click", outcome: "target-covered", detail: "covered by html.dark" }];
  const PHOTOS = {
    start: { starter: "empty" },
    turns: [
      {
        prompt: "a bakery",
        messages: [
          { calls: [{ id: "t1.s1", tool: "photo_search", arguments: {}, result: found }] },
          {
            calls: [
              {
                id: "t1.s2",
                tool: "data_create",
                arguments: { collection: "cakes", data: [{ name: "a" }] },
                result: { ids: IDS },
              },
              { id: "t1.s3", tool: "data_create", arguments: { collection: "cakes", data: [] } },
              {
                id: "t1.s4",
                tool: "app_act",
                arguments: { intent: "Open", steps: [{ kind: "click", t: 1 }] },
                result: { steps: STEPS },
              },
            ],
          },
          { text: "done" },
        ],
      },
    ],
  };
  type Tool = {
    readonly name: string;
    readonly exposure?: string;
    execute(...args: unknown[]): Promise<unknown>;
  };
  type Handler = (event: unknown, context?: unknown) => unknown;

  /**
   * Karst's extension as `replayToolsExtension` wraps it, on a fake Pi: `live` registers live
   * `photo_search` and `photo_use` (a host with photo search) beside `source_read` and
   * `data_create`, else only those two. A live `data_create` answers the `_meta` it would send.
   */
  async function bridge(live: boolean) {
    const root = await directory("karst-replay-photos-");
    const slot = createProjectReplaySlot(root, undefined);
    cleanups.push(() => slot.close());
    await slot.load({ scenario: PHOTOS, options: { onDivergence: "continue" } } as never);
    const listener = await startReplayListener(slot, { log: () => undefined });
    cleanups.push(() => listener.close());
    // Binds the replay to conversation c1, as Pi's first request does.
    await (
      await slot.current()!.respond(
        new Request("http://127.0.0.1/p/replay/responses", {
          method: "POST",
          headers: { "x-client-request-id": "c1" },
          body: JSON.stringify({ input: [{ role: "user", content: "a bakery" }] }),
        }),
      )
    ).text();
    const tools = new Map<string, Tool>();
    const handlers = new Map<string, Handler[]>();
    let active: string[] = [];
    const liveCalls: string[] = [];
    const api = {
      registerTool: (tool: Tool) => void tools.set(tool.name, tool),
      on: (event: string, handler: Handler) =>
        void handlers.set(event, [...(handlers.get(event) ?? []), handler]),
      getActiveTools: () => active,
      setActiveTools: (names: string[]) => void (active = names),
    };
    const meta: ReplayCallMeta = new Map();
    const own = live
      ? ["source_read", "data_create", "app_act", "photo_search", "photo_use"]
      : ["source_read", "data_create", "app_act"];
    const karst = ((pi: typeof api) => {
      pi.on("session_start", () => {
        for (const name of own)
          pi.registerTool({
            name,
            async execute(callId) {
              liveCalls.push(String(callId));
              // What Karst's extension sends as the call's `_meta` (its `callMeta` port).
              const sent = meta.get(String(callId));
              return { content: [], details: "live", ...(sent === undefined ? {} : { sent }) };
            },
          });
        active = own;
      });
    }) as never;
    await replayToolsExtension(karst, listener.baseUrl, meta)(api as never);
    const emit = async (event: string, value: unknown, context?: unknown) => {
      for (const handler of handlers.get(event) ?? []) await handler(value, context);
    };
    const context = { sessionManager: { getSessionId: () => "c1" } };
    const call = (name: string, callId: string) =>
      tools.get(name)!.execute(callId, {}, undefined, undefined, context);
    const reply = (provider: string, id: string, name = "photo_search") =>
      emit("message_end", {
        message: {
          role: "assistant",
          provider,
          content: [{ type: "toolCall", id, name, arguments: {} }],
        },
      });
    /** Pi's request for the second message, so the replay serves its two `data_create` calls. */
    const serveRows = async () =>
      (
        await slot.current()!.respond(
          new Request("http://127.0.0.1/p/replay/responses", {
            method: "POST",
            headers: { "x-client-request-id": "c1" },
            body: JSON.stringify({
              input: [
                { role: "user", content: "a bakery" },
                { type: "function_call", call_id: "call_t1_m1_c1", name: "photo_search" },
                { type: "function_call_output", call_id: "call_t1_m1_c1", output: "{}" },
              ],
            }),
          }),
        )
      ).text();
    return { tools, active: () => active, liveCalls, emit, call, reply, meta, serveRows };
  }
  const replayModel = { provider: KARST_REPLAY_PROVIDER_ID, id: KARST_REPLAY_MODEL_ID };
  const recordedAnswer = expect.objectContaining({
    structuredContent: found,
    details: {
      mcpTool: "photo_search",
      result: expect.objectContaining({ structuredContent: found }),
    },
  });

  it("answers karst-replay's scripted call from the recording and any other model's live", async () => {
    const pi = await bridge(true);
    await pi.emit("session_start", {}, { model: replayModel });
    // The host's own tool stays, so no stand-in is offered.
    expect(pi.active()).toEqual([
      "source_read",
      "data_create",
      "app_act",
      "photo_search",
      "photo_use",
    ]);
    await pi.reply(KARST_REPLAY_PROVIDER_ID, "call_t1_m1_c1|fc_t1_m1_c1");
    expect(await pi.call("photo_search", "call_t1_m1_c1|fc_t1_m1_c1")).toEqual(recordedAnswer);
    // The person's later chat on a real model, even with an id that looks scripted: live.
    await pi.reply("openai", "call_t1_m1_c1|fc_later");
    expect(await pi.call("photo_search", "call_t1_m1_c1|fc_later")).toMatchObject({
      details: "live",
    });
    expect(pi.liveCalls).toEqual(["call_t1_m1_c1|fc_later"]);
  });

  it("offers a host without photo search both tools only while the model is karst-replay", async () => {
    const pi = await bridge(false);
    await pi.emit("session_start", {}, { model: { provider: "openai", id: "gpt" } });
    expect(pi.active()).toEqual(["source_read", "data_create", "app_act"]);
    expect(pi.tools.has("photo_search")).toBe(false);
    await pi.emit("model_select", { model: replayModel });
    expect(pi.active()).toEqual([
      "source_read",
      "data_create",
      "app_act",
      "photo_search",
      "photo_use",
    ]);
    expect(pi.tools.get("photo_use")?.exposure).toBe("model-only");
    await pi.reply(KARST_REPLAY_PROVIDER_ID, "call_t1_m1_c1|fc_t1_m1_c1");
    expect(await pi.call("photo_search", "call_t1_m1_c1|fc_t1_m1_c1")).toEqual(recordedAnswer);
    // A call the replay recorded no result for fails, coded; it never searches.
    await expect(pi.call("photo_use", "call_t9_m9_c9")).rejects.toThrow(
      /photo_use was not answered by the replay: .*KST_MODEL_ROUTE_NOT_FOUND/u,
    );
    await pi.emit("model_select", { model: { provider: "openai", id: "gpt" } });
    expect(pi.active()).toEqual(["source_read", "data_create", "app_act"]);
    expect(pi.tools.get("photo_search")?.exposure).toBe("hidden");
    expect(pi.liveCalls).toEqual([]);
  });

  it("runs karst-replay's data_create on the host with its recorded ids in the call's _meta", async () => {
    const pi = await bridge(false);
    await pi.emit("session_start", {}, { model: replayModel });
    await pi.serveRows();
    const rows = "call_t1_m2_c1|fc_t1_m2_c1";
    await pi.reply(KARST_REPLAY_PROVIDER_ID, rows, "data_create");
    expect(await pi.call("data_create", rows)).toEqual({
      content: [],
      details: "live",
      sent: { "io.karst/replay-row-ids": IDS },
    });
    // Sent with that call only: nothing is left for a later one.
    expect(pi.meta.size).toBe(0);
    // A scripted call that recorded no ids runs as the tool runs.
    const none = "call_t1_m2_c2|fc_t1_m2_c2";
    await pi.reply(KARST_REPLAY_PROVIDER_ID, none, "data_create");
    expect(await pi.call("data_create", none)).toEqual({ content: [], details: "live" });
    // Another model's call never asks the replay.
    await pi.reply("openai", "call_x|fc_x", "data_create");
    expect(await pi.call("data_create", "call_x|fc_x")).toEqual({ content: [], details: "live" });
    expect(pi.liveCalls).toEqual([rows, none, "call_x|fc_x"]);
  });

  it("runs karst-replay's app_act on the host with its recorded step results in the call's _meta", async () => {
    const pi = await bridge(false);
    await pi.emit("session_start", {}, { model: replayModel });
    await pi.serveRows();
    const act = "call_t1_m2_c3|fc_t1_m2_c3";
    await pi.reply(KARST_REPLAY_PROVIDER_ID, act, "app_act");
    expect(await pi.call("app_act", act)).toEqual({
      content: [],
      details: "live",
      sent: { "io.karst/replay-step-outcomes": STEPS },
    });
    expect(pi.meta.size).toBe(0);
    // Another model's call never asks the replay.
    await pi.reply("openai", "call_y|fc_y", "app_act");
    expect(await pi.call("app_act", "call_y|fc_y")).toEqual({ content: [], details: "live" });
  });
});
