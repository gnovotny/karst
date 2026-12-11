import { listedToolSpecsV1 } from "@karst/authoring-surface/diagnostic-guide";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import {
  createAssistantMessageEventStream,
  parseToolCallArguments,
  type ToolCall,
} from "@earendil-works/pi-ai";
import {
  AWAIT_PROGRAM_TOOL_SPEC,
  encodeAwaitProgramResult,
  AWAIT_PROGRAM_RESULT_CODEC_META,
} from "@karst/authoring-surface/agent-protocol-core";
import { explain } from "@karst/authoring-surface";
import { sourceTargetToolSpecsV1 } from "@karst/authoring-surface/source-target-tools";
import { FINAL_PATCH_AGENT_TOOL_SPECS } from "./final-agent-tool-fixture.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
  AGENT_PI_MCP_BRIDGE_SCHEMA,
  createAgentPiMcpExtension,
  assertPiMcpBridgeToolParity,
  piPresentationProfile,
  PI_TURN_END_CUSTOM_TYPE,
  type PiMcpBridgeCallResult,
  type PiMcpBridgeClient,
  type PiMcpBridgeToolSpec,
  type PiPresentationProfile,
  type PiExtensionApi,
} from "../src/project/pi-mcp-extension.js";
import { derivePiToolInvocationId } from "../src/project/agent-tool-invocation.js";
import { piSourceRecoverySessionRecordPath } from "@karst/project-service/agent-provider";
import { modelToolContentV1 } from "@karst/authoring-surface/model-tool-text";
import { SOURCE_MUTATION_STOPPED_V1 } from "@karst/authoring-surface/source-mutation-stopped";
import { TOOL_GROUP_META_KEY } from "@karst/authoring-surface/final-authoring-surface";
import { toolGroupOfV1 } from "@karst/authoring-surface/tool-groups";

const OWNER = "00112233445566778899aabbccddeeff";
const emptyParameters = { type: "object", properties: {}, additionalProperties: false };
const outcomeSchema = {
  type: "object",
  properties: { outcome: { enum: ["read", "refused"] }, value: { type: "integer" } },
  required: ["outcome"],
  additionalProperties: false,
};
function spec(name: string, group?: string): PiMcpBridgeToolSpec {
  return {
    name,
    description: `${name} attached project information`,
    inputSchema: emptyParameters,
    outputSchema: outcomeSchema,
    ...(group === undefined ? {} : { privateBridgeMetadata: { [TOOL_GROUP_META_KEY]: group } }),
  };
}
/** A source-target mutation roster: `recover_write` beside it selects the source-target surface. */
function targetMutationSpecs(): readonly PiMcpBridgeToolSpec[] {
  return [spec("apply_patch"), spec("recover_write")];
}
// The manifest names a grouped tool's group (`toolGroupOfV1`); the others carry none.
const tools = [
  "apply_patch",
  "cleanup_database",
  "get_guidance",
  "read_history",
  "read_programs",
  "restore_revision",
  "source_list",
  "source_read",
  "source_search",
  "unclassified",
  "view_revision",
].map((name) => spec(name, toolGroupOfV1(name)));
const modelText = (value: unknown) => modelToolContentV1(value).map((block) => ({ ...block }));
function domain(value: Record<string, unknown>): PiMcpBridgeCallResult {
  return { content: modelText(value), structuredContent: value };
}
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const run of cleanup.splice(0).reverse()) await run();
});

async function harness(
  options: {
    profile?: PiPresentationProfile;
    tools?: readonly PiMcpBridgeToolSpec[];
    call?: PiMcpBridgeClient["callTool"];
    notifySourcePreview?: PiMcpBridgeClient["notifySourcePreview"];
    restoredTools?: readonly string[];
    restore?: "resume" | "fork";
    connect?: () => Promise<PiMcpBridgeClient>;
    recoveryRecordPath?: string;
    toolNames?: readonly string[];
    persisted?: boolean;
    /** Other extensions, loaded after Karst's. */
    extensions?: readonly ((pi: {
      on(event: "agent_end", handler: () => Promise<void>): void;
    }) => void)[];
  } = {},
) {
  const cwd = await mkdtemp(join(tmpdir(), "karst-codemode-"));
  // Pi can still be writing auth.json here just after a scripted session settles.
  cleanup.push(() => rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const selected = options.tools ?? tools;
  const calls: Parameters<PiMcpBridgeClient["callTool"]>[0][] = [];
  const extension = createAgentPiMcpExtension({
    ownerEpoch: OWNER,
    timeZone: "UTC",
    presentationProfile: () => options.profile ?? "codemode-discovery",
    loadConfig: async () => ({
      schema: AGENT_PI_MCP_BRIDGE_SCHEMA,
      server: { command: "unused", args: [], env: {} },
      expectedTools: selected,
      ...(options.recoveryRecordPath === undefined
        ? {}
        : { sourceRecoveryRecordPath: options.recoveryRecordPath }),
    }),
    connect:
      options.connect ??
      (async () => ({
        listTools: async () => ({ tools: listedToolSpecsV1(selected) }),
        ...(options.notifySourcePreview
          ? { notifySourcePreview: options.notifySourcePreview }
          : {}),
        async callTool(input, signalOptions) {
          calls.push(input);
          return (
            options.call?.(input, signalOptions) ?? domain({ outcome: "read", value: calls.length })
          );
        },
        close: async () => {},
      })),
  });
  const settingsManager = SettingsManager.inMemory({});
  let api!: PiExtensionApi;
  const handlers = new Map<string, (event?: unknown, context?: unknown) => unknown>();
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: cwd,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    noPromptTemplates: true,
    noContextFiles: true,
    systemPrompt: "Exact service-owned prompt",
    extensionFactories: [
      (pi) => {
        api = {
          ...pi,
          on: ((event: string, handler: (event?: unknown, context?: unknown) => unknown) => {
            handlers.set(event, handler);
            Reflect.apply(pi.on, pi, [event, handler]);
          }) as PiExtensionApi["on"],
        } as unknown as PiExtensionApi;
        extension(api);
      },
      ...(options.extensions ?? []).map(
        (factory) => (pi: Parameters<typeof factory>[0]) => factory(pi),
      ),
    ],
  });
  await loader.reload();
  expect(loader.getExtensions().errors).toEqual([]);
  const modelRuntime = await ModelRuntime.create({
    authPath: join(cwd, "auth.json"),
    modelsPath: join(cwd, "models.json"),
    modelsStorePath: join(cwd, "models-store.json"),
    refreshOnCreate: false,
  });
  let sessionManager =
    options.restore === undefined && !options.persisted
      ? SessionManager.inMemory(cwd)
      : SessionManager.create(cwd, join(cwd, "sessions"));
  if (options.restoredTools !== undefined) {
    sessionManager.appendMessage({
      role: "system",
      content: "Saved prompt",
      timestamp: Date.now(),
      toolsAdded: options.restoredTools.map((name) => ({
        name,
        description: name,
        parameters: emptyParameters,
      })),
    });
  }
  if (options.restore !== undefined) {
    sessionManager.appendMessage({
      role: "user",
      content: "inspect the saved branch",
      timestamp: Date.now(),
    });
    sessionManager.appendCustomEntry("codemode-store", {
      set: { oldObservation: { seq: 1 } },
      delete: [],
    });
    const path = sessionManager.getSessionFile()!;
    sessionManager =
      options.restore === "resume"
        ? SessionManager.open(path)
        : SessionManager.forkFrom(path, cwd, join(cwd, "forks"));
  }
  const { session } = await createAgentSession({
    cwd,
    agentDir: cwd,
    settingsManager,
    modelRuntime,
    resourceLoader: loader,
    sessionManager,
    noTools: "builtin",
    ...(options.toolNames === undefined ? {} : { tools: [...options.toolNames] }),
  });
  cleanup.push(async () => {
    session.dispose();
  });
  const extensionErrors: unknown[] = [];
  // Helm runs Pi over RPC; unbound, Pi reports print mode, where no turn-end record is sent.
  await session.bindExtensions({
    mode: "rpc",
    onError: (error) => {
      extensionErrors.push(error);
    },
  });
  expect(extensionErrors).toEqual([]);
  // Nested calls require the actual assistant message that issued the parent.
  session.agent.state.messages = [
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "parent", name: "codemode", arguments: {} }],
      api: "openai-responses",
      provider: "scripted",
      model: "scripted",
      stopReason: "toolUse",
      timestamp: Date.now(),
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    },
  ];
  const execute = async (code: string, signal?: AbortSignal) => {
    const tool = session.agent.state.tools.find((entry) => entry.name === "codemode");
    if (tool === undefined) throw new Error("codemode missing from actual Pi loadout");
    return tool.execute("parent", { code }, signal);
  };
  const load = async (...groups: string[]) => {
    const tool = session.agent.state.tools.find((entry) => entry.name === "load_tools");
    if (tool === undefined) throw new Error("load_tools missing from actual Pi loadout");
    return JSON.parse(textOf(await tool.execute(`load-${groups.join("-")}`, { groups })));
  };
  return { session, calls, execute, load, api, handlers, modelRuntime };
}
function textOf(result: { content: readonly unknown[] }): string {
  return result.content
    .map((block) => {
      const item = block as { type: string; text?: string };
      return item.type === "text" ? item.text : "";
    })
    .join("\n");
}

describe("selected Pi read composition", () => {
  it.each(["direct", "codemode"] as const)(
    "keeps await_program model-only and untimed in the %s presentation",
    async (profile) => {
      let answer!: (result: PiMcpBridgeCallResult) => void;
      let started!: () => void;
      let callOptions: unknown;
      const held = new Promise<PiMcpBridgeCallResult>((resolve) => {
        answer = resolve;
      });
      const called = new Promise<void>((resolve) => {
        started = resolve;
      });
      const h = await harness({
        profile,
        tools: [AWAIT_PROGRAM_TOOL_SPEC, spec("source_read")],
        call: async (_input, options) => {
          callOptions = options;
          started();
          return held;
        },
      });
      const ask = h.session.agent.state.tools.find((tool) => tool.name === "await_program")!;
      expect(ask).toBeDefined();
      const signal = new AbortController().signal;
      const pending = ask.execute("question-tool", { programId: "form", result: "number" }, signal);
      await called;
      expect(callOptions).toEqual({ signal, timeout: -1 });
      expect(h.calls[0]!._meta).toMatchObject({ "io.karst/tool-call-id": "question-tool" });
      if (profile === "codemode") {
        const timeout = vi.spyOn(AbortSignal, "timeout");
        expect(textOf(await h.execute('text({ ask: "await_program" in tools });'))).toContain(
          '"ask":false',
        );
        expect(timeout).toHaveBeenCalledWith(300_000);
        expect(h.calls).toHaveLength(1);
      }
      const result = encodeAwaitProgramResult({ status: "answered", value: 40 });
      answer({
        ...domain(result.modelValue),
        _meta: { [AWAIT_PROGRAM_RESULT_CODEC_META]: result.encoded },
      });
      expect((await pending).details).toMatchObject({
        decodedResult: { status: "answered", value: 40 },
      });
    },
  );

  it("binds real New and Resume identity before and after the first message is persisted", async () => {
    const h = await harness({
      persisted: true,
      profile: "direct",
      tools: [...targetMutationSpecs(), spec("source_read")],
    });
    const manager = h.session.sessionManager;
    const firstKey = manager.getSessionId();
    const firstFile = manager.getSessionFile()!;
    await expect(lstat(firstFile)).rejects.toMatchObject({ code: "ENOENT" });
    const read = h.session.agent.state.tools.find((tool) => tool.name === "source_read")!;
    await read.execute("before-message", {}, undefined);
    expect(h.calls.at(-1)!._meta["io.karst/attachment"]).toMatchObject({ key: firstKey });
    manager.appendMessage({
      role: "user",
      content: "first persisted message",
      timestamp: Date.now(),
    });
    expect((await lstat(firstFile)).isFile()).toBe(true);
    expect(manager.getSessionId()).toBe(firstKey);
    manager.newSession();
    const newKey = manager.getSessionId();
    expect(newKey).not.toBe(firstKey);
    await expect(lstat(manager.getSessionFile()!)).rejects.toMatchObject({ code: "ENOENT" });
    await h.handlers.get("session_start")!({ type: "session_start" }, { sessionManager: manager });
    await read.execute("new-before-message", {}, undefined);
    expect(h.calls.at(-1)!._meta["io.karst/attachment"]).toMatchObject({ key: newKey });
    manager.setSessionFile(firstFile);
    await h.handlers.get("session_start")!({ type: "session_start" }, { sessionManager: manager });
    await read.execute("resumed", {}, undefined);
    expect(manager.getSessionId()).toBe(firstKey);
    expect(h.calls.at(-1)!._meta["io.karst/attachment"]).toMatchObject({ key: firstKey });
  });

  it("honors the real Pi launch allowlist including selected helpers", async () => {
    const h = await harness({
      toolNames: [...tools.map((tool) => tool.name), "codemode", "load_tools"],
    });
    expect(h.session.getActiveToolNames()).toContain("codemode");
    expect(h.session.getActiveToolNames()).toContain("load_tools");
    // Naming a deferred tool in the allowlist keeps it registered, not declared.
    expect(h.session.getActiveToolNames()).not.toContain("read_history");
    expect(textOf(await h.execute("text(await tools.source_read({}));"))).toContain(
      '"outcome":"read"',
    );
  });

  it("rejects two schema-valid conflicting read projections before forwarding", async () => {
    const h = await harness({
      call: async () => ({
        content: [{ type: "text", text: '{"outcome":"refused"}' }],
        structuredContent: { outcome: "read", value: 1 },
      }),
    });
    const result = await h.execute("text(await Promise.allSettled([tools.source_read({})]));");
    expect(textOf(result)).toContain('"status":"rejected"');
    expect(result.details).toMatchObject({ calls: [{ status: "error" }] });
    expect(h.calls).toHaveLength(1);
  });

  it("owns output-schema parity and refuses malformed profile selection", () => {
    expect(() =>
      assertPiMcpBridgeToolParity(
        [spec("source_read")],
        [{ ...spec("source_read"), outputSchema: emptyParameters }],
      ),
    ).toThrow(/tool-catalog-drift/);
    expect(() => piPresentationProfile("anything")).toThrow(/configuration-invalid/);
  });

  it("executes independent and dependent structured reads through actual Pi hooks", async () => {
    const h = await harness({
      call: async (input) =>
        input.name === "source_search"
          ? domain({ outcome: "refused" })
          : domain({ outcome: "read", value: 7 }),
    });
    const events: unknown[] = [];
    h.session.subscribe((event) => {
      if (event.type.startsWith("tool_execution")) events.push(event);
    });
    const result = await h.execute(`
      const reads = await Promise.allSettled([tools.source_list({}), tools.source_search({})]);
      const next = await tools.source_read({});
      text({reads: reads.map(r => r.value), dependent: next.value});
    `);
    expect(textOf(result)).toContain(
      '"reads":[{"outcome":"read","value":7},{"outcome":"refused"}]',
    );
    expect(textOf(result)).toContain('"dependent":7');
    expect(h.calls.map((call) => call.name)).toEqual([
      "source_list",
      "source_search",
      "source_read",
    ]);
    expect(
      new Set(h.calls.map((call) => JSON.stringify(call._meta["io.karst/invocation"]))),
    ).toHaveLength(3);
    const starts = events.filter(
      (event) => (event as { type: string }).type === "tool_execution_start",
    ) as { toolCallId: string; parentToolCallId: string }[];
    expect(starts).toHaveLength(3);
    for (let i = 0; i < starts.length; i++) {
      expect(starts[i]!.parentToolCallId).toBe("parent");
      expect(h.calls[i]!._meta["io.karst/invocation"]).toEqual({
        revision: 1,
        id: derivePiToolInvocationId(OWNER, starts[i]!.toolCallId),
      });
      // The model reads only the script's summary: the server adds no diagnosticGuide.
      expect(h.calls[i]!._meta["io.karst/script-call"]).toBe(true);
    }
    const direct = h.session.agent.state.tools.find((tool) => tool.name === "source_read")!;
    await direct.execute("direct", {}, undefined);
    expect(h.calls.at(-1)!._meta).not.toHaveProperty("io.karst/script-call");
    expect(h.session.systemPrompt).toContain("Exact service-owned prompt");
  });

  it("excludes writes, control, unclassified tools, shell, external MCP and models before dispatch", async () => {
    const h = await harness();
    const result = await h.execute(`text({
      tools: ALL_TOOLS.map(t => t.name),
      write: "apply_patch" in tools, cleanup: "cleanup_database" in tools,
      control: "view_revision" in tools, unclassified: "unclassified" in tools,
      shell: "bash" in tools, external: "external_mcp" in tools, models: typeof models
    });`);
    expect(textOf(result)).toContain(
      '"write":false,"cleanup":false,"control":false,"unclassified":false,"shell":false,"external":false',
    );
    expect(textOf(result)).toContain('"models":"undefined"');
    expect(textOf(result)).not.toContain('"apply_patch"');
    expect(h.calls).toHaveLength(0);
    const failed = await h.execute("await tools.apply_patch({});");
    expect(textOf(failed)).toContain("Script failed");
    expect(h.calls).toHaveLength(0);
  });

  it.each(["direct", "codemode", "codemode-discovery"] as const)(
    "declares a grouped tool only once load_tools loads its group in %s",
    async (profile) => {
      const h = await harness({ profile });
      const initially = h.session.getActiveToolNames();
      for (const name of ["read_history", "view_revision", "restore_revision", "cleanup_database"])
        expect(initially).not.toContain(name);
      expect(initially).toContain("read_programs");
      expect(initially).toContain("load_tools");
      expect(await h.load("history")).toEqual({
        revision: 1,
        outcome: "loaded",
        loaded: ["read_history", "view_revision", "restore_revision"],
        alreadyLoaded: [],
      });
      const loaded = h.session.getActiveToolNames();
      expect(loaded).toEqual(expect.arrayContaining(["read_history", "view_revision"]));
      expect(loaded).not.toContain("cleanup_database");
      expect(await h.load("history")).toEqual({
        revision: 1,
        outcome: "unchanged",
        loaded: [],
        alreadyLoaded: ["read_history", "view_revision", "restore_revision"],
      });
      expect(h.session.getActiveToolNames()).toEqual(loaded);
      expect(h.calls).toHaveLength(0);
    },
  );

  it("a grouped tool's not-found answer names its group and keeps the cached request prefix", async () => {
    const h = await harness({ profile: "direct" });
    h.modelRuntime.registerProvider("prefix-scripted", {
      api: "openai-responses",
      apiKey: "local-test-only",
      baseUrl: "http://127.0.0.1:1/",
      models: [
        {
          id: "prefix",
          name: "Local prefix test",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 128000,
          maxTokens: 1024,
        },
      ],
    });
    const model = h.modelRuntime.getModels("prefix-scripted")[0]!;
    await h.session.setModel(model);
    type Sent = {
      readonly role: string;
      readonly toolsAdded?: readonly { readonly name: string }[];
      readonly content?: unknown;
    };
    const requests: (readonly Sent[])[] = [];
    const call = (id: string, name: string, args: Readonly<Record<string, string[]>>) => ({
      type: "toolCall" as const,
      id,
      name,
      arguments: args,
    });
    const replies = [
      call("missed", "read_history", {}),
      call("load", "load_tools", { groups: ["history"] }),
      { type: "text" as const, text: "Done" },
    ];
    h.session.agent.streamFunction = (_model, context) => {
      requests.push(structuredClone(context.messages) as readonly Sent[]);
      const stream = createAssistantMessageEventStream();
      const content = replies[requests.length - 1]!;
      const message = {
        role: "assistant" as const,
        content: [content],
        api: model.api,
        provider: model.provider,
        model: model.id,
        stopReason: content.type === "text" ? ("stop" as const) : ("toolUse" as const),
        timestamp: Date.now(),
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      };
      stream.push({ type: "done", reason: content.type === "text" ? "stop" : "toolUse", message });
      stream.end(message);
      return stream;
    };

    await h.session.prompt("Read the history");

    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[1])).toContain(
      "Tool read_history not found: it is in group history",
    );
    // The leading tool list is the request's cached prefix: it stays what the first request sent.
    const leading = (sent: readonly Sent[]) => sent[0]!.toolsAdded?.map((tool) => tool.name);
    expect(leading(requests[0]!)).not.toContain("read_history");
    expect(leading(requests[1]!)).toEqual(leading(requests[0]!));
    expect(leading(requests[2]!)).toEqual(leading(requests[0]!));
    // A loaded tool is declared later in the transcript instead.
    const later = requests[2]!.slice(1).flatMap((row) => row.toolsAdded ?? []);
    expect(later.map((tool) => tool.name)).toContain("read_history");
  });

  /** A scripted model that answers each request "Done <n>" and keeps a copy of every request. */
  async function scriptedReplies(
    h: Awaited<ReturnType<typeof harness>>,
    onRequest: (count: number) => void = () => {},
    batches: readonly (readonly (
      | string
      | { name: string; args: ToolCall["arguments"] }
      | { name: string; deltas: string[] }
    )[])[] = [],
  ) {
    h.modelRuntime.registerProvider("end-scripted", {
      api: "openai-responses",
      apiKey: "local-test-only",
      baseUrl: "http://127.0.0.1:1/",
      models: [
        {
          id: "end",
          name: "Local turn end test",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 128000,
          maxTokens: 1024,
        },
      ],
    });
    const model = h.modelRuntime.getModels("end-scripted")[0]!;
    await h.session.setModel(model);
    const requests: (readonly { readonly role: string; readonly content?: unknown }[])[] = [];
    h.session.agent.streamFunction = (_model, context) => {
      requests.push(structuredClone(context.messages));
      onRequest(requests.length);
      const stream = createAssistantMessageEventStream();
      const batch = batches[requests.length - 1];
      const reason: "stop" | "toolUse" = batch === undefined ? "stop" : "toolUse";
      const message = {
        role: "assistant" as const,
        content:
          batch === undefined
            ? [{ type: "text" as const, text: `Done ${String(requests.length)}` }]
            : batch.map((call, index) => ({
                type: "toolCall" as const,
                name: typeof call === "string" ? call : call.name,
                ...(typeof call !== "string" && "deltas" in call
                  ? parseToolCallArguments(call.deltas.join(""))
                  : { arguments: typeof call === "string" ? {} : call.args }),
                id: `call-${requests.length}-${index}`,
              })),
        api: model.api,
        provider: model.provider,
        model: model.id,
        stopReason: reason,
        timestamp: Date.now(),
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      };
      if (batch !== undefined) {
        stream.push({ type: "start", partial: message });
        for (const [contentIndex, toolCall] of message.content.entries()) {
          if (toolCall.type !== "toolCall") continue;
          stream.push({ type: "toolcall_start", contentIndex, partial: message });
          const call = batch[contentIndex]!;
          if (typeof call !== "string" && "deltas" in call) {
            for (const delta of call.deltas)
              stream.push({ type: "toolcall_delta", contentIndex, delta, partial: message });
          }
          stream.push({ type: "toolcall_end", contentIndex, toolCall, partial: message });
        }
      }
      stream.push({ type: "done", reason, message });
      stream.end(message);
      return stream;
    };
    return requests;
  }

  it.each(["saved", "unchanged", "drafted", "refused", "confirmation-required", "uncertain"])(
    "orders writes and observation in a Pi reply after %s",
    async (status) => {
      let pageSaved = false;
      const batch = ["application_write", "source_edit", "app_observe"];
      const h = await harness({
        profile: "direct",
        tools: ["app_observe", "application_write", "recover_write", "source_edit"].map((name) =>
          spec(name),
        ),
        call: async ({ name }) => {
          if (name === "application_write") return domain({ status });
          if (name === "source_edit") {
            await Promise.resolve();
            pageSaved = true;
            return domain({ status: "saved" });
          }
          return domain({ outcome: "ok", pageSaved });
        },
      });
      // A fresh reply can inspect the app even after an earlier batch stopped.
      await scriptedReplies(h, undefined, [batch, ["app_observe"]]);
      await h.session.prompt("Edit the application and check the page");
      const success = status === "saved" || status === "unchanged";
      expect(h.calls.map((call) => call.name)).toEqual(
        success ? [...batch, "app_observe"] : ["application_write", "app_observe"],
      );
      const results = h.session.messages.filter((message) => message.role === "toolResult");
      expect(results.map((result) => result.isError)).toEqual([false, !success, !success, false]);
      if (success)
        expect(results[2]?.content).toEqual(modelText({ outcome: "ok", pageSaved: true }));
      else expect(JSON.stringify(results[2]?.content)).toContain("This call was not sent");
    },
  );

  it("keeps an executed app action's result when its reply also loads and calls an inactive writer", async () => {
    const h = await harness({
      profile: "direct",
      tools: ["app_act", "recover_write", "set_program_profile", "source_edit"].map((name) =>
        spec(name, toolGroupOfV1(name)),
      ),
      call: async ({ name }) =>
        name === "app_act" ? domain({ outcome: "ok" }) : domain({ status: "refused" }),
    });
    expect(h.session.getActiveToolNames()).not.toContain("set_program_profile");
    await scriptedReplies(h, undefined, [
      [
        { name: "load_tools", args: { groups: ["programs-admin"] } },
        "set_program_profile",
        "app_act",
      ],
      ["set_program_profile", "app_act"],
    ]);
    await h.session.prompt("Load the profile tool and use the app");
    expect(h.calls.map((call) => call.name)).toEqual(["app_act", "set_program_profile"]);
    const results = h.session.messages.filter((message) => message.role === "toolResult");
    expect(results[1]?.isError).toBe(true);
    expect(results[2]).toMatchObject({ isError: false, content: modelText({ outcome: "ok" }) });
    expect(results[4]).toMatchObject({
      isError: true,
      content: [{ type: "text", text: expect.stringContaining("This call was not sent") }],
    });
  });

  it("settles a streamed preview and reports malformed final JSON without dispatching the edit", async () => {
    const source = sourceTargetToolSpecsV1({ protocols: ["source-edit"] }).find(
      (tool) => tool.name === "source_edit",
    )!;
    const events: unknown[] = [];
    const h = await harness({
      profile: "direct",
      tools: [spec("recover_write"), source],
      notifySourcePreview: async ({ event }) => {
        events.push(event);
      },
    });
    const deltas = [
      '{"files":[{"kind":"write","path":"src/a.ts",',
      '"source":"export const a = 1;"}]}}',
    ];
    const requests = await scriptedReplies(h, undefined, [[{ name: "source_edit", deltas }]]);
    await h.session.prompt("Edit the file");
    expect(h.calls).toHaveLength(0);
    expect(events).toEqual([
      { phase: "start", toolName: "source_edit" },
      ...deltas.map((delta) => ({ phase: "delta", delta })),
      { phase: "arguments-end" },
      { phase: "settled" },
    ]);
    const result = h.session.messages.find((message) => message.role === "toolResult");
    expect(result).toMatchObject({
      isError: true,
      content: [
        { type: "text", text: expect.stringContaining('Invalid arguments for tool "source_edit"') },
      ],
    });
    expect(requests[1]).toContainEqual(
      expect.objectContaining({ role: "toolResult", content: result?.content }),
    );
  });

  it("continues after Pi coerces a source edit's dryRun argument", async () => {
    const source = sourceTargetToolSpecsV1({ protocols: ["source-edit"] }).find(
      (tool) => tool.name === "source_edit",
    )!;
    const h = await harness({
      profile: "direct",
      tools: [spec("app_observe"), spec("recover_write"), source],
    });
    await scriptedReplies(h, undefined, [
      [
        {
          name: "source_edit",
          args: { dryRun: "true", files: [{ kind: "write", path: "src/a.ts", source: "" }] },
        },
        "app_observe",
      ],
    ]);
    await h.session.prompt("Assess the edit and inspect the app");
    expect(h.calls.map((call) => call.name)).toEqual(["source_edit", "app_observe"]);
    expect(h.calls[0]?.arguments.dryRun).toBe(true);
  });

  it("settles an invalid trailing edit's preview and recovers the second write", async () => {
    const previews: string[] = [];
    const source = sourceTargetToolSpecsV1({ protocols: ["source-edit"] }).find(
      (tool) => tool.name === "source_edit",
    )!;
    const h = await harness({
      profile: "direct",
      tools: [spec("application_write"), spec("recover_write"), source],
      notifySourcePreview: async ({ event, _meta }) => {
        if (_meta["io.karst/tool-call-id"] === "call-1-2") previews.push(String(event.phase));
      },
      call: async ({ name }) => {
        if (name === "application_write") return domain({ status: "saved" });
        if (name === "source_edit") return domain({ status: "uncertain" });
        expect(previews).toEqual(["start", "arguments-end", "settled"]);
        return domain({ outcome: "recovered", result: { status: "saved" } });
      },
    });
    const trailingResults: unknown[] = [];
    h.session.subscribe((event) => {
      if (event.type === "tool_execution_end" && event.toolCallId === "call-1-2")
        trailingResults.push(event.result.content);
    });
    await scriptedReplies(h, undefined, [
      [
        "application_write",
        { name: "source_edit", args: { files: [{ kind: "write", path: "src/a.ts", source: "" }] } },
        { name: "source_edit", args: { files: "invalid" } },
      ],
      ["recover_write"],
    ]);
    await h.session.prompt("Edit the application");
    expect(h.calls.map((call) => call.name)).toEqual([
      "application_write",
      "source_edit",
      "recover_write",
    ]);
    expect(h.calls[2]?._meta["io.karst/invocation"]).toEqual(
      h.calls[1]?._meta["io.karst/invocation"],
    );
    const results = h.session.messages.filter((message) => message.role === "toolResult");
    expect(results[2]).toMatchObject({
      isError: true,
      content: [{ type: "text", text: expect.stringContaining("This call was not sent") }],
    });
    expect(trailingResults).toEqual([results[2]?.content]);
    expect(results[3]?.isError).toBe(false);
  });

  const shapeOf = (h: Awaited<ReturnType<typeof harness>>) =>
    h.session.messages.map((message) =>
      message.role === "custom" ? (message as { customType: string }).customType : message.role,
    );

  it("keeps a run's end record out of the next request, which extends the last byte for byte", async () => {
    const h = await harness({ profile: "direct" });
    const requests = await scriptedReplies(h);

    await h.session.prompt("First");
    // Appended as Pi settled the first run, before the second prompt.
    expect(h.session.messages.at(-1)).toMatchObject({
      role: "custom",
      customType: PI_TURN_END_CUSTOM_TYPE,
      display: false,
      details: { v: 2 },
    });
    await h.session.prompt("Second");

    // Removed on `context_with_system` only: a `context` handler that changes a message would
    // fold Pi's system messages into a new leading one and miss the prompt cache.
    expect(h.handlers.has("context")).toBe(false);
    expect(requests).toHaveLength(2);
    const [first, second] = requests as [(typeof requests)[0], (typeof requests)[0]];
    // The leading system message, its tools and the first transcript are unchanged; only the
    // reply and the new prompt follow, and nothing of the record.
    expect(JSON.stringify(second.slice(0, first.length))).toBe(JSON.stringify(first));
    expect(second.slice(first.length).map((message) => message.role)).toEqual([
      "assistant",
      "user",
    ]);
  });

  it("sends each person's message and continuation with its time, outside the stored transcript", async () => {
    const h = await harness({ profile: "direct" });
    const requests = await scriptedReplies(h);
    const timeOf = (timestamp: number) =>
      `Now: ${new Date(timestamp).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })} ${new Date(timestamp).toISOString().slice(0, 16).replace("T", " ")} (UTC+00:00).`;

    await h.session.prompt("First");
    const details = { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 };
    await h.session.prompt(
      `/karst-continuation ${JSON.stringify({ token: "t1", content: "Go on.", details })}`,
    );
    await vi.waitFor(() => expect(h.session.isStreaming).toBe(false), { timeout: 5_000 });
    await vi.waitFor(() => expect(requests).toHaveLength(2), { timeout: 5_000 });

    // The stored messages are Pi's own: no time in them.
    const stored = h.session.messages.filter(
      (message) =>
        message.role === "user" ||
        (message.role === "custom" &&
          (message as { customType: string }).customType === "karst-continuation"),
    ) as unknown as { content: unknown; timestamp: number }[];
    expect(stored.map((message) => message.content)).toEqual([
      [{ type: "text", text: "First" }],
      "Go on.",
    ]);
    // The model reads each one with its own time last, and the second request extends the first.
    const [first, second] = requests as [(typeof requests)[0], (typeof requests)[0]];
    const turnStarts = second.filter((message) => message.role === "user");
    expect(turnStarts.map((message) => message.content)).toEqual([
      [
        { type: "text", text: "First" },
        { type: "text", text: timeOf(stored[0]!.timestamp) },
      ],
      [
        { type: "text", text: "Go on." },
        { type: "text", text: timeOf(stored[1]!.timestamp) },
      ],
    ]);
    expect(JSON.stringify(second.slice(0, first.length))).toBe(JSON.stringify(first));
  });

  it("records both turns of a run that took a follow-up in the one settle record", async () => {
    const h = await harness({ profile: "direct" });
    // Queued while the first reply streams: Pi takes it after that reply, in the same run.
    const requests = await scriptedReplies(h, (count) => {
      if (count === 1) void h.session.followUp("Second");
    });

    await h.session.prompt("First");

    const end = PI_TURN_END_CUSTOM_TYPE;
    expect(shapeOf(h).slice(-5)).toEqual(["user", "assistant", "user", "assistant", end]);
    const replies = h.session.messages.filter((message) => message.role === "assistant");
    const record = h.session.messages.at(-1) as {
      details: { runStartedAt: number; ends: unknown };
    };
    expect(record.details.ends).toEqual(
      replies.slice(-2).map((reply) => ({ reply: reply.timestamp, endedAt: expect.any(Number) })),
    );
    expect(record.details.runStartedAt).toBeLessThanOrEqual(replies.at(-2)!.timestamp);
    expect(requests).toHaveLength(2);
    const [first, second] = requests as [(typeof requests)[0], (typeof requests)[0]];
    // The follow-up's request extends the first byte for byte.
    expect(JSON.stringify(second.slice(0, first.length))).toBe(JSON.stringify(first));
    expect(second.slice(first.length).map((message) => message.role)).toEqual([
      "assistant",
      "user",
    ]);
  });

  it("sends a follow-up queued while Pi ends its loop as the next request's last message", async () => {
    // Queued after the loop's last poll (here by an `agent_end` handler; threshold compaction
    // after the reply opens the same gap), so Pi's `continue()` takes it once the loop ended,
    // which it does only while the transcript ends with the reply.
    let queue: (() => Promise<unknown>) | undefined;
    const h = await harness({
      profile: "direct",
      extensions: [
        (pi) =>
          pi.on("agent_end", async () => {
            const next = queue;
            queue = undefined;
            await next?.();
          }),
      ],
    });
    const requests = await scriptedReplies(h, (count) => {
      // A continuation from a stale reply would loop until Stop; end it after one extra request.
      if (count === 3) h.session.clearQueue();
    });
    queue = () => h.session.followUp("Second");

    await h.session.prompt("First");

    expect(requests).toHaveLength(2);
    expect(requests[1]!.at(-1)).toMatchObject({
      role: "user",
      content: [{ type: "text", text: "Second" }, { type: "text" }],
    });
    expect(shapeOf(h).slice(-5)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      PI_TURN_END_CUSTOM_TYPE,
    ]);
  });

  it("lets a script call a grouped read, loaded or not, but no grouped write", async () => {
    const h = await harness();
    const probe = `text({
      read: "read_history" in tools, view: "view_revision" in tools,
      restore: "restore_revision" in tools, cleanup: "cleanup_database" in tools,
      listed: ALL_TOOLS.map(t => t.name).filter(n => /revision|cleanup/.test(n)),
    });`;
    const expected = '"view":false,"restore":false,"cleanup":false,"listed":[]';
    // Pi lets a script call every deferred tool; the script table keeps only the script reads.
    expect(textOf(await h.execute(probe))).toContain(`"read":true,${expected}`);
    await h.load("history", "cleanup-database");
    expect(textOf(await h.execute(probe))).toContain(`"read":true,${expected}`);
    const read = await h.execute("text(await tools.read_history({}));");
    expect(textOf(read)).toContain('"outcome":"read"');
    expect(h.calls.map((call) => call.name)).toEqual(["read_history"]);
    // Only the loaded read's declaration says how a script calls it.
    const declared = (name: string) =>
      h.session.agent.state.tools.find((tool) => tool.name === name)!.description;
    expect(declared("read_history")).toContain("Codemode: `tools.read_history(args)`");
    expect(declared("restore_revision")).toBe(spec("restore_revision").description);
    expect(declared("cleanup_database")).toBe(spec("cleanup_database").description);
  });

  it("preserves transport rejection separately from domain refusal", async () => {
    const h = await harness({
      call: async (input) => {
        if (input.name === "source_search") throw new Error("transport failure");
        return domain({ outcome: "refused" });
      },
    });
    const result = await h.execute(`const results = await Promise.allSettled([
      tools.source_list({}), tools.source_search({})]);
      text(results.map(r => r.status === "fulfilled" ? r.value.outcome : r.status));`);
    expect(textOf(result)).toContain('["refused","rejected"]');
    expect(result.details).toMatchObject({ calls: [{ status: "ok" }, { status: "error" }] });
  });

  it("refuses oversized output options before any child and retains upstream truncation", async () => {
    const h = await harness();
    await expect(
      h.execute('// @options: {"max_output_tokens":10001}\nawait tools.source_list({});'),
    ).rejects.toMatchObject({ reason: "tool-call-failed" });
    expect(h.calls).toHaveLength(0);
    const result = await h.execute('// @options: {"max_output_tokens":8}\ntext("x".repeat(1000));');
    expect(textOf(result)).toContain("truncated output");
    expect(result.details).toHaveProperty("fullOutputPath");
  });

  it.each(["", '// @options: {"timeout_ms":999999999}\n'])(
    "applies the host deadline with omitted or oversized script timeout %s",
    async (optionsLine) => {
      const controller = new AbortController();
      const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
      const h = await harness();
      const pending = h.execute(`${optionsLine}while (true) {}`);
      setTimeout(() => controller.abort(), 40);
      const result = await pending;
      expect(timeout).toHaveBeenCalledWith(300_000);
      expect(textOf(result)).toContain("Script failed");
      expect(textOf(result)).toContain("aborted");
    },
  );

  it("forwards Stop to pending nested I/O", async () => {
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    let cancelled = false;
    const h = await harness({
      call: async (_input, options) => {
        start();
        return new Promise((_resolve, reject) => {
          options!.signal!.addEventListener("abort", () => {
            cancelled = true;
            reject(new Error("cancelled"));
          });
        });
      },
    });
    const controller = new AbortController();
    const pending = h.execute("await tools.source_read({});", controller.signal);
    await started;
    controller.abort();
    const result = await pending;
    expect(cancelled).toBe(true);
    expect(textOf(result)).toContain("Script failed");
    expect(result.details).toMatchObject({ calls: [{ status: "cancelled" }] });
  });

  it.each([
    ["resume", "codemode-discovery"],
    ["fork", "codemode"],
    ["resume", "direct"],
  ] as const)(
    "restores loaded tools on %s in %s within the verified roster",
    async (restore, profile) => {
      const h = await harness({
        restore,
        profile,
        restoredTools: ["read_history", "not_selected", "bash"],
      });
      const active = h.session.getActiveToolNames();
      expect(active).toContain("read_history");
      expect(active).toContain("read_programs");
      expect(active).not.toContain("view_revision");
      expect(active).not.toContain("not_selected");
      expect(active).not.toContain("bash");
      if (profile !== "direct") {
        const scratch = await h.execute('text(load("oldObservation"));');
        expect(textOf(scratch)).toContain('{"seq":1}');
      }
      expect(h.calls).toHaveLength(0);
    },
  );

  it("restores branch-local scratch and discovery through actual Pi tree navigation", async () => {
    const h = await harness({ persisted: true });
    const manager = h.session.sessionManager;
    const conversation = manager.getSessionId();
    h.modelRuntime.registerProvider("tree-scripted", {
      api: "openai-responses",
      apiKey: "local-test-only",
      baseUrl: "http://127.0.0.1:1/",
      models: [
        {
          id: "tree",
          name: "Local tree test",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 128000,
          maxTokens: 1024,
        },
      ],
    });
    const model = h.modelRuntime.getModels("tree-scripted")[0]!;
    await h.session.setModel(model);
    h.session.agent.streamFunction = () => {
      const stream = createAssistantMessageEventStream();
      const message = {
        role: "assistant" as const,
        content: [{ type: "text" as const, text: "Branch saved" }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        stopReason: "stop" as const,
        timestamp: Date.now(),
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      };
      stream.push({ type: "done", reason: "stop", message });
      stream.end(message);
      return stream;
    };
    // Pi persists tool discovery on the next turn's system update, rather than at setActiveTools.
    await h.session.prompt("Inspect two branches");
    const root = manager.appendCustomEntry("branch-point", {});
    await h.execute('store("observation", { branch: "A", acceptedRevision: "old-A" });');
    await h.load("history");
    await h.session.prompt("Save branch A");
    const branchA = manager.getLeafId()!;
    expect(h.session.getActiveToolNames()).toContain("read_history");
    expect(await h.session.navigateTree(root)).toMatchObject({ cancelled: false });
    expect(
      textOf(await h.execute('text({ absent: load("observation") === undefined });')),
    ).toContain('"absent":true');
    expect(h.session.getActiveToolNames()).not.toContain("read_history");
    await h.execute('store("observation", { branch: "B", acceptedRevision: "old-B" });');
    await h.load("cleanup-database");
    await h.session.prompt("Save branch B");
    const branchB = manager.getLeafId()!;
    expect(h.session.getActiveToolNames()).toContain("cleanup_database");

    for (const [leaf, branch, loaded, absent] of [
      [branchA, "A", "read_history", "cleanup_database"],
      [branchB, "B", "cleanup_database", "read_history"],
    ] as const) {
      expect(await h.session.navigateTree(leaf)).toMatchObject({ cancelled: false });
      expect(textOf(await h.execute('text(load("observation"));'))).toContain(
        JSON.stringify({ branch, acceptedRevision: `old-${branch}` }),
      );
      expect(h.session.getActiveToolNames()).toContain(loaded);
      expect(h.session.getActiveToolNames()).not.toContain(absent);
      expect(h.session.getActiveToolNames()).not.toContain("bash");
      expect(manager.getSessionId()).toBe(conversation);
    }
    // Navigation restored observations without dispatching reads or treating their revisions as current.
    expect(h.calls).toHaveLength(0);
  });

  it("withdraws both direct and deferred callability on shutdown", async () => {
    const h = await harness();
    const oldScript = h.session.agent.state.tools.find((tool) => tool.name === "codemode")!;
    await h.handlers.get("session_shutdown")!({ type: "session_shutdown", reason: "quit" });
    expect(h.session.getActiveToolNames()).toEqual([]);
    for (const tool of h.session
      .getAllTools()
      .filter(
        (tool) =>
          tools.some((spec) => spec.name === tool.name) ||
          tool.name === "codemode" ||
          tool.name === "load_tools",
      )) {
      expect(tool.exposure).toBe("hidden");
    }
    h.session.setActiveToolsByName(["read_history", "source_read", "codemode"]);
    expect(h.session.getActiveToolNames()).toEqual([]);
    await expect(
      oldScript.execute("old", { code: "await tools.source_read({});" }, undefined),
    ).rejects.toMatchObject({ reason: "tool-call-failed" });
    h.api.registerTool({
      name: "withdrawal_probe",
      label: "probe",
      description: "probe",
      parameters: emptyParameters,
      exposure: "model-only",
      async execute(_id, _params, _signal, _update, context) {
        const ctx = context as {
          executeTool(
            name: string,
            args: unknown,
          ): Promise<{
            result: { content: readonly Readonly<Record<string, unknown>>[]; details: unknown };
            isError: boolean;
          }>;
        };
        const outcome = await ctx.executeTool("read_history", {});
        expect(outcome.isError).toBe(true);
        return outcome.result;
      },
    });
    const probe = h.session.agent.state.tools.find((tool) => tool.name === "withdrawal_probe")!;
    await probe.execute("probe", {}, undefined);
    expect(h.calls).toHaveLength(0);
  });

  it("forwards Stop to a busy script", async () => {
    const h = await harness();
    const controller = new AbortController();
    const pending = h.execute("while (true) {}", controller.signal);
    setTimeout(() => controller.abort(), 40);
    const result = await pending;
    expect(textOf(result)).toContain("Script failed");
    expect(textOf(result)).toContain("aborted");
  });

  it.each(["direct", "codemode", "codemode-discovery"] as const)(
    "captures Pi-rendered declarations for %s",
    async (profile) => {
      const h = await harness({ profile });
      const declarations = h.session.agent.state.tools.map(({ name, description, parameters }) => ({
        name,
        description,
        parameters,
      }));
      expect(declarations).toMatchSnapshot();
    },
  );

  it("keeps a diagnostic fence established by a nested read on the next direct mutation", async () => {
    const selected = [
      spec("apply_patch"),
      FINAL_PATCH_AGENT_TOOL_SPECS.find((spec) => spec.name === "explain_diagnostic")!,
      spec("recover_write"),
      spec("source_read"),
    ];
    const row = explain("KST_AUTHORING_COORDINATION_FAILED");
    if ("diagnostic" in row) throw new Error("diagnostic fixture is unavailable");
    const h = await harness({
      tools: selected,
      call: async () =>
        domain({
          revision: 1,
          outcome: "served",
          value: { ...row, agentAction: "stop-for-review" },
        }),
    });
    const result = await h.execute(
      'text(await tools.explain_diagnostic({code:"KST_AUTHORING_COORDINATION_FAILED"}));',
    );
    expect(textOf(result)).toContain("stop-for-review");
    expect(h.calls[0]!._meta["io.karst/attachment"]).toEqual({
      revision: 1,
      client: "pi",
      key: h.session.sessionManager.getSessionId(),
    });
    const mutation = h.session.agent.state.tools.find((tool) => tool.name === "apply_patch")!;
    // A fenced mutation is answered unsent: an error result marked `notSent`, never a host call.
    expect(await mutation.execute("mutation", {}, undefined)).toMatchObject({
      isError: true,
      content: [
        { type: "text", text: expect.stringContaining("stopped for authoritative review") },
      ],
      details: { notSent: SOURCE_MUTATION_STOPPED_V1 },
    });
    expect(h.calls).toHaveLength(1);
  });

  it("fences mutation when schema-valid diagnostic projections conflict", async () => {
    const row = explain("KST_AUTHORING_COORDINATION_FAILED");
    if ("diagnostic" in row) throw new Error("diagnostic fixture is unavailable");
    const [patch, recover] = targetMutationSpecs();
    const selected = [
      patch!,
      FINAL_PATCH_AGENT_TOOL_SPECS.find((tool) => tool.name === "explain_diagnostic")!,
      recover!,
    ];
    const textDomain = {
      revision: 1,
      outcome: "served",
      value: { ...row, agentAction: "stop-for-review" },
    };
    const h = await harness({
      tools: selected,
      call: async () => ({
        content: [{ type: "text", text: JSON.stringify(textDomain) }],
        structuredContent: {
          ...textDomain,
          value: { ...textDomain.value, meaning: `${row.meaning} (different projection)` },
        },
      }),
    });
    const result = await h.execute(
      'await tools.explain_diagnostic({code:"KST_AUTHORING_COORDINATION_FAILED"});',
    );
    expect(result.details).toMatchObject({ calls: [{ status: "error" }] });
    const mutation = h.session.agent.state.tools.find((tool) => tool.name === "apply_patch")!;
    // A fenced mutation is answered unsent: an error result marked `notSent`, never a host call.
    expect(await mutation.execute("mutation", {}, undefined)).toMatchObject({
      isError: true,
      content: [
        { type: "text", text: expect.stringContaining("stopped for authoritative review") },
      ],
      details: { notSent: SOURCE_MUTATION_STOPPED_V1 },
    });
    expect(h.calls).toHaveLength(1);
  });

  it("captures the complete selected catalog's actual Pi declarations and their tool names", async () => {
    const captures: Record<string, unknown> = {};
    const toolNames: Record<string, unknown> = {};
    for (const profile of ["direct", "codemode", "codemode-discovery"] as const) {
      const h = await harness({ profile, tools: FINAL_PATCH_AGENT_TOOL_SPECS });
      const declarations = h.session.agent.state.tools.map(({ name, description, parameters }) => ({
        name,
        description,
        parameters,
      }));
      captures[profile] = declarations;
      toolNames[profile] = declarations.map((tool) => tool.name);
      const directRead = declarations.find((tool) => tool.name === "source_read")!;
      if (profile !== "direct")
        expect(directRead.description).toContain(
          "Codemode: `tools.source_read(args)` resolves to `{",
        );
      expect(declarations.find((tool) => tool.name === "apply_patch")!.description).toBe(
        FINAL_PATCH_AGENT_TOOL_SPECS.find((tool) => tool.name === "apply_patch")!.description,
      );
    }
    expect(toolNames).toMatchSnapshot();
    // Optional review artifact contains actual released descriptions, never a local renderer.
    const capturePath = process.env.KARST_PI_CAPTURE_DECLARATIONS_PATH;
    if (capturePath !== undefined)
      await writeFile(capturePath, JSON.stringify({ declarations: captures }, null, 2));
  });

  it("retains a standard target write identity until matching structured recovery settles it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "karst-standard-write-"));
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
    const recoveryRecordPath = join(directory, "recovery.json");
    const target = { kind: "program", programId: "structured-write" } as const;
    const basis = { kind: "program", intent: "create", head: null } as const;
    const saved = {
      revision: 1,
      target,
      basis,
      status: "saved",
      draft: { generation: 1, dirty: false, invalidated: false },
      savedBasis: { kind: "program", intent: "update", head: `mpr1_b3:${"a".repeat(32)}` },
      diagnostics: [],
    };
    const selected = [...sourceTargetToolSpecsV1({ protocols: ["source-edit"] })].sort(
      (left, right) => left.name.localeCompare(right.name),
    );
    const h = await harness({
      tools: selected,
      recoveryRecordPath,
      call: async (input) =>
        input.name === "source_edit"
          ? {
              content: modelText(saved),
              structuredContent: { ...saved, status: "unchanged" },
            }
          : domain({ revision: 1, target, outcome: "recovered", result: saved }),
    });
    const mutation = h.session.agent.state.tools.find((tool) => tool.name === "source_edit")!;
    const recover = h.session.agent.state.tools.find((tool) => tool.name === "recover_write")!;
    await expect(mutation.execute("write", { files: [] }, undefined)).rejects.toMatchObject({
      reason: "tool-call-failed",
    });
    const invocationId = derivePiToolInvocationId(OWNER, "write");
    const recordPath = `${piSourceRecoverySessionRecordPath(recoveryRecordPath, h.session.sessionManager.getSessionId())}.source-target`;
    expect(JSON.parse(await readFile(recordPath, "utf8"))).toEqual({ revision: 1, invocationId });
    await expect(mutation.execute("retry", { files: [] }, undefined)).rejects.toThrow(
      "An earlier write is unsettled",
    );
    expect(h.calls).toHaveLength(1);
    await recover.execute("recover", {}, undefined);
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]!._meta["io.karst/invocation"]).toEqual(
      h.calls[0]!._meta["io.karst/invocation"],
    );
    await expect(readFile(recordPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
