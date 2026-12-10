// The Pi Worker's entry: a `worker_threads` thread of the service process that loads Pi once and
// runs every native Helm conversation as one Pi SDK session with its own RPC loop
// (`pi-rpc-mode.js`), and the service's own Pi calls (`pi-service-operations.ts`).
// `pi-worker-host.ts` starts it and carries each conversation's JSONL and each call over the
// thread's port. Its `process.env` is the provider environment the host started it with.
//
// A conversation's end is the moment its session can no longer write: `end` aborts the agent run
// and closes the session file to new entries before it reports the exit, so the service may release
// the conversation's claim on it. Disposal (extension shutdown hooks, the MCP client) may continue
// after that. An unhandled error in any session ends the thread and every conversation in it.

import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { parentPort } from "node:worker_threads";

import type {
  AgentSessionRuntime,
  CreateAgentSessionRuntimeFactory,
  ExtensionFactory,
} from "@earendil-works/pi-coding-agent";

import { KARST_PROVIDER_ID } from "@karst/chat/karst-provider";

import type { PiRpcSessionOptions } from "./agent-provider-command.js";
import { staticKarstProviderConfig } from "./karst-provider-config.js";
import {
  importPiHttpDispatcher,
  importPiLibrary,
  type PiHttpDispatcher,
  type PiLibrary,
} from "./pi-library.js";
import { runRpcMode } from "./pi-rpc-mode.js";
import { runPiServiceOperation } from "./pi-service-operations.js";
import { REPLAY_PHOTO_TOOLS, replayToolsExtension, type ReplayCallMeta } from "./replay-tools.js";
import { replayProviderExtension } from "./replay-provider.js";
import {
  decodePiWorkerError,
  encodePiWorkerError,
  type PiWorkerReply,
  type PiWorkerRequest,
} from "./pi-worker-host.js";

/** Pi's `--thinking` levels (`cli/args.js`); another value is ignored, as Pi warns and ignores it. */
const THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

/** The part of Karst's extension module (`pi-mcp-extension.ts`) the Worker calls. */
interface KarstPiExtensionModule {
  createAgentPiMcpExtension(ports: {
    readonly configPath: () => string;
    readonly presentationProfile?: () => never;
    readonly cwd: () => string;
    readonly callMeta?: (toolCallId: string) => Readonly<Record<string, unknown>> | undefined;
  }): ExtensionFactory;
}

interface Conversation {
  readonly input: PassThrough;
  readonly terminate: AbortController;
  /** Set once the session exists; until then a kill waits for it. */
  runtime?: AgentSessionRuntime;
  killed: boolean;
  end(code: number): void;
}

/** A service call in progress: its signal and the caller's functions it is waiting on. */
interface Call {
  readonly controller: AbortController;
  readonly waiting: Map<number, { resolve(value: unknown): void; reject(error: Error): void }>;
}

const port = parentPort!;
// Pi writes nothing to the service's stdio. The host does not pipe this thread's stdout and stderr
// (a piped stream would hold the service process open), so their writes are dropped here.
for (const stream of [process.stdout, process.stderr]) {
  stream.write = ((...args: unknown[]) => {
    const done = args.find((arg) => typeof arg === "function") as (() => void) | undefined;
    done?.();
    return true;
  }) as typeof stream.write;
}
const conversations = new Map<number, Conversation>();
const calls = new Map<number, Call>();
let nextCallback = 1;
let library: Promise<PiLibrary> | undefined;
let httpDispatcher: Promise<PiHttpDispatcher | undefined> | undefined;
/** The proxy and idle timeout the Worker's global dispatcher was configured with. */
let httpSettings: string | undefined;

/** Pi's library, imported once; a failed import is retried by the next conversation. */
function piLibrary(): Promise<PiLibrary> {
  library ??= importPiLibrary().catch((error: unknown) => {
    library = undefined;
    throw error;
  });
  return library;
}

/**
 * Pi's CLI process setup for this thread (`cli/setup.js`, `main.js`): the global undici dispatcher
 * honours `HTTP(S)_PROXY` and the global settings' `httpProxy`, uses the settings' idle timeout and
 * a 2 s address-family attempt timeout, and ignores undici's internal stream-abort `error` so it
 * cannot end the thread. Every session and service call shares the thread's dispatcher, configured
 * from Pi's global settings (a session reads no project settings) before each session opens and
 * each call runs, and reconfigured only when those differ from the applied ones; so a call sees
 * the same setup whether or not a conversation opened first. The browser runtime has no dispatcher
 * to configure (`browser-pi-library.ts`).
 */
async function configureHttp(pi: PiLibrary, cwd: string): Promise<void> {
  httpDispatcher ??= importPiHttpDispatcher().catch((error: unknown) => {
    httpDispatcher = undefined;
    throw error;
  });
  const http = await httpDispatcher;
  if (http === undefined) return;
  const manager = pi.SettingsManager.create(cwd, pi.getAgentDir(), { projectTrusted: false });
  const settings = {
    httpProxy: manager.getGlobalSettings().httpProxy,
    idleTimeoutMs: manager.getHttpIdleTimeoutMs(),
  };
  const key = JSON.stringify(settings);
  if (httpSettings === key) return;
  http.applyHttpProxySettings(settings.httpProxy);
  http.configureHttpDispatcher(settings.idleTimeoutMs);
  httpSettings = key;
}

/**
 * Ends the session's writes now: aborts its agent run and closes its session file to new entries.
 * Pi has no public switch for the second, so this sets its `SessionManager`'s private `persist`
 * flag, which every session-file write of the pinned Pi checks; a Pi without it throws here, which
 * ends the thread rather than report an exit while the session can still write.
 */
function stopWriting(runtime: AgentSessionRuntime): void {
  const session = runtime.session;
  session.agent.abort();
  const manager = session.sessionManager as unknown as { persist?: unknown };
  if (typeof manager.persist !== "boolean") {
    throw new Error("Pi's SessionManager has no persist flag to close its session file");
  }
  manager.persist = false;
}

/** `runtime.dispose` at most once: the RPC loop's shutdown and a kill may both ask for it. */
function disposeOnce(runtime: AgentSessionRuntime): void {
  const dispose = runtime.dispose.bind(runtime);
  let disposal: Promise<void> | undefined;
  runtime.dispose = () => (disposal ??= dispose());
}

function post(reply: PiWorkerReply): void {
  port.postMessage(reply);
}

function isTruthyEnvFlag(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true" || value?.toLowerCase() === "yes";
}

/**
 * Pi's `main` for `--mode rpc` with Karst's flags (`PI_PRODUCT_CAPABILITY_SPELLINGS`): one
 * runtime whose sessions load only Karst's extension, no built-in tool, skill, prompt template or
 * context file, and no project-local settings (`--no-approve`).
 */
/** Karst's Pi extension module at `extensionPath`; the warm step and every session load it here. */
async function importExtension(extensionPath: string): Promise<KarstPiExtensionModule> {
  const extensionUrl = pathToFileURL(extensionPath).href;
  return (await import(extensionUrl)) as KarstPiExtensionModule;
}

async function createRuntime(pi: PiLibrary, cwd: string, options: PiRpcSessionOptions) {
  const extensionModule = await importExtension(options.extensionPath);
  const profile = options.presentationProfile;
  /** A replayed call's private `_meta` (`replay-tools.ts`), which Karst's extension sends. */
  const replayMeta: ReplayCallMeta = new Map();
  const karstExtension = extensionModule.createAgentPiMcpExtension({
    configPath: () => options.mcpConfigPath,
    ...(profile === undefined ? {} : { presentationProfile: () => profile as never }),
    cwd: () => cwd,
    ...(options.replayBaseUrl === undefined
      ? {}
      : { callMeta: (toolCallId: string) => replayMeta.get(toolCallId) }),
  });
  // `karst` (Karst keys on OpenRouter) as an extension's provider: Pi applies it with its pending
  // registrations, before its one awaited refresh and before any model lookup.
  const karstConfig = await staticKarstProviderConfig(pi.ModelRuntime);
  const karstProvider: ExtensionFactory = (api) => {
    api.registerProvider(KARST_PROVIDER_ID, karstConfig);
  };
  const agentDir = pi.getAgentDir();
  await configureHttp(pi, cwd);
  const sessionDirectory = options.sessionDirectory;
  const existing =
    options.sessionId === undefined
      ? undefined
      : pi.SessionManager.findById(cwd, options.sessionId, sessionDirectory);
  const sessionManager =
    existing === undefined
      ? pi.SessionManager.create(cwd, sessionDirectory, { id: options.sessionId })
      : pi.SessionManager.open(existing, sessionDirectory);
  const thinkingLevel = THINKING_LEVELS.has(options.thinking)
    ? (options.thinking as Parameters<
        PiLibrary["createAgentSessionFromServices"]
      >[0]["thinkingLevel"])
    : undefined;
  const create: CreateAgentSessionRuntimeFactory = async ({
    cwd,
    agentDir,
    sessionManager,
    sessionStartEvent,
  }) => {
    const services = await pi.createAgentSessionServices({
      cwd,
      agentDir,
      settingsManager: pi.SettingsManager.create(cwd, agentDir, { projectTrusted: false }),
      modelRuntimeSignal: AbortSignal.timeout(15_000),
      resourceLoaderOptions: {
        additionalExtensionPaths: [...(options.extensionPaths ?? [])],
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noContextFiles: true,
        systemPrompt: options.systemPromptPath,
        // `karst-replay` at the host's replay route, when the launch carries one
        // (`replay-provider.ts`), and its photo and row calls' recorded results (`replay-tools.ts`).
        extensionFactories: [
          karstProvider,
          ...(options.replayBaseUrl === undefined
            ? [karstExtension]
            : [
                replayProviderExtension(options.replayBaseUrl),
                replayToolsExtension(karstExtension, options.replayBaseUrl, replayMeta),
              ]),
        ],
      },
    });
    const { modelRuntime, resourceLoader } = services;
    const diagnostics = [
      ...services.diagnostics,
      ...resourceLoader.getExtensions().errors.map(({ path, error }) => ({
        type: "error" as const,
        message: `Failed to load extension "${path}": ${error}`,
      })),
    ];
    // A reopened conversation keeps the model and level its file records when Pi can still run
    // that model: Pi restores both only when no model is passed. Otherwise the launch selection.
    const stored = sessionManager.buildSessionContext();
    const restores =
      stored.messages.length > 0 &&
      stored.model !== null &&
      modelRuntime.getModel(stored.model.provider, stored.model.modelId) !== undefined &&
      modelRuntime.hasConfiguredAuth(stored.model.provider);
    let model: ReturnType<PiLibrary["resolveCliModel"]>["model"];
    let level: typeof thinkingLevel;
    if (!restores) {
      const resolved = pi.resolveCliModel({
        cliModel: options.model,
        ...(thinkingLevel === undefined ? {} : { cliThinking: thinkingLevel }),
        modelRuntime,
      });
      if (resolved.error !== undefined)
        diagnostics.push({ type: "error", message: resolved.error });
      model = resolved.model;
      level = thinkingLevel ?? resolved.thinkingLevel;
    }
    const created = await pi.createAgentSessionFromServices({
      services,
      sessionManager,
      sessionStartEvent,
      model,
      thinkingLevel: level,
      tools: [
        ...new Set([
          ...options.tools,
          ...(options.replayBaseUrl === undefined ? [] : REPLAY_PHOTO_TOOLS),
        ]),
      ],
      noTools: "builtin",
    });
    // Pi's `main` applies a requested level once the model is known, so it is clamped to it.
    if (created.session.model !== undefined && level !== undefined) {
      created.session.setThinkingLevel(created.session.thinkingLevel);
    }
    return { ...created, services, diagnostics };
  };
  const runtime = await pi.createAgentSessionRuntime(create, {
    cwd: sessionManager.getCwd(),
    agentDir,
    sessionManager,
  });
  const errors = runtime.diagnostics.filter(({ type }) => type === "error");
  if (errors.length > 0 || runtime.session.model === undefined) {
    await runtime.dispose();
    throw new Error(
      errors.length > 0
        ? errors.map(({ message }) => message).join("\n")
        : "no model is available for this session",
    );
  }
  pi.initTheme(runtime.services.settingsManager.getTheme(), false);
  // Pi's RPC mode refreshes model catalogs in the background unless offline.
  if (!isTruthyEnvFlag(process.env.PI_OFFLINE)) {
    void runtime.services.modelRuntime
      .refresh({ signal: AbortSignal.timeout(15_000) })
      .catch(() => undefined);
  }
  return runtime;
}

async function open(id: number, cwd: string, options: PiRpcSessionOptions): Promise<void> {
  let ended = false;
  const conversation: Conversation = {
    input: new PassThrough(),
    terminate: new AbortController(),
    killed: false,
    // The session stops writing before its exit is reported (see the header).
    end(code) {
      if (ended) return;
      if (conversation.runtime !== undefined) stopWriting(conversation.runtime);
      ended = true;
      conversations.delete(id);
      conversation.input.destroy();
      post({ type: "exit", id, code });
    },
  };
  conversations.set(id, conversation);
  let runtime: AgentSessionRuntime | undefined;
  try {
    runtime = await createRuntime(await piLibrary(), cwd, options);
    disposeOnce(runtime);
    conversation.runtime = runtime;
    // Killed or terminated while its session was created: end it, then dispose.
    if (conversation.killed || conversation.terminate.signal.aborted) {
      conversation.end(conversation.killed ? 137 : 143);
      await runtime.dispose();
      return;
    }
    await runRpcMode(runtime, {
      input: conversation.input,
      output: (line) => {
        if (!ended) post({ type: "output", id, line });
      },
      end: (code) => conversation.end(code),
      terminate: conversation.terminate.signal,
    });
  } catch {
    // Pi's CLI reports a failed start on stderr, which the service discards, and exits 1; a failed
    // loop disposes its session first, as the process's exit would have ended it.
    if (runtime !== undefined) {
      stopWriting(runtime);
      await runtime.dispose().catch(() => undefined);
    }
    conversation.end(1);
  }
}

/** Runs one service call; its value, or its error, goes back to the host. */
async function call(request: Extract<PiWorkerRequest, { type: "call" }>): Promise<void> {
  const { id } = request;
  const state: Call = { controller: new AbortController(), waiting: new Map() };
  calls.set(id, state);
  if (request.aborted) state.controller.abort();
  const context = {
    signal: state.controller.signal,
    has: (name: string) => request.callbacks.includes(name),
    callback: (name: string, argument: unknown, signal?: AbortSignal) =>
      new Promise<unknown>((resolve, reject) => {
        const callback = nextCallback++;
        state.waiting.set(callback, { resolve, reject });
        post({ type: "callback", id, callback, name, argument });
        signal?.addEventListener(
          "abort",
          () => {
            if (state.waiting.has(callback)) post({ type: "callback-abort", id, callback });
          },
          { once: true },
        );
      }),
  };
  try {
    await configureHttp(await piLibrary(), process.cwd());
    const value = await runPiServiceOperation(request.operation, request.input, context);
    try {
      post({ type: "result", id, value });
    } catch (error) {
      // A value the port cannot clone fails the call instead of leaving it unanswered.
      post({ type: "fail", id, error: encodePiWorkerError(error) });
    }
  } catch (error) {
    post({ type: "fail", id, error: encodePiWorkerError(error) });
  } finally {
    calls.delete(id);
    for (const waiting of state.waiting.values()) waiting.reject(new Error("the call ended"));
  }
}

port.on("message", (request: PiWorkerRequest) => {
  switch (request.type) {
    case "call":
      void call(request);
      return;
    case "abort":
      calls.get(request.id)?.controller.abort();
      return;
    case "callback-result": {
      const waiting = calls.get(request.id)?.waiting;
      const pending = waiting?.get(request.callback);
      if (pending === undefined) return;
      waiting!.delete(request.callback);
      if (request.error === undefined) pending.resolve(request.value);
      else pending.reject(decodePiWorkerError(request.error));
      return;
    }
    case "open":
      void open(request.id, request.cwd, request.options);
      return;
    case "warm":
      // What a first session imports; one that failed here is imported again by that session.
      void piLibrary()
        .then(() => importExtension(request.extensionPath))
        .catch(() => undefined);
      return;
    case "input":
      conversations.get(request.id)?.input.write(request.chunk);
      return;
    case "end-input":
      conversations.get(request.id)?.input.end();
      return;
    case "terminate":
      conversations.get(request.id)?.terminate.abort();
      return;
    case "kill": {
      // SIGKILL: end at once, then dispose in the background. A session still being created ends
      // once it exists; the host terminates the thread if that takes too long.
      const conversation = conversations.get(request.id);
      if (conversation === undefined) return;
      conversation.killed = true;
      const runtime = conversation.runtime;
      if (runtime === undefined) return;
      conversation.end(137);
      void runtime.dispose().catch(() => undefined);
      return;
    }
  }
});
